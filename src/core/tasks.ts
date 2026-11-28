import fs from 'node:fs';
import path from 'node:path';
import { id as neueId, wendeBlockAn } from './assistant';
import * as g from './git';
import type { ModelRouter } from './llm/router';
import type { LlmMessage, LlmTool, LlmToolCall } from './llm/types';
import { testsAusfuehren } from './lang/tests';
import { sqlTesten } from './lang/sql';
import { runCommand } from './proc';
import { Projekt, ProjektDaten, stilText } from './project';
import { kritischerBefehl } from './safety';
import type { Aufgabe, AufgabenLog, DiffDatei, Gedaechtnis, Settings, UebernahmeErgebnis } from './shared';

export interface BoardUmgebung {
  router: ModelRouter;
  settings: () => Settings;
  gedaechtnis: () => Gedaechtnis;
  melden: (typ: 'aufgabe' | 'aufgabe-log', daten: unknown) => void;
  benachrichtigen: (titel: string, text: string) => void;
}

const WERKZEUGE: LlmTool[] = [
  { name: 'dateien_auflisten', description: 'Listet alle Dateien des Projekts (Arbeitskopie).', parameters: { type: 'object', properties: {} } },
  { name: 'datei_lesen', description: 'Liest eine Datei.', parameters: { type: 'object', properties: { pfad: { type: 'string' } }, required: ['pfad'] } },
  { name: 'suchen', description: 'Sucht Text (Regex) in allen Dateien.', parameters: { type: 'object', properties: { begriff: { type: 'string' } }, required: ['begriff'] } },
  { name: 'datei_schreiben', description: 'Schreibt eine Datei komplett (neu anlegen oder ersetzen).', parameters: { type: 'object', properties: { pfad: { type: 'string' }, inhalt: { type: 'string' } }, required: ['pfad', 'inhalt'] } },
  {
    name: 'datei_aendern',
    description: 'Ersetzt in einer Datei einen exakten Textausschnitt (alt) durch neuen Text (neu). alt muss eindeutig in der Datei vorkommen.',
    parameters: { type: 'object', properties: { pfad: { type: 'string' }, alt: { type: 'string' }, neu: { type: 'string' } }, required: ['pfad', 'alt', 'neu'] },
  },
  { name: 'befehl_ausfuehren', description: 'Führt einen Befehl im Projektordner aus (z. B. Build). Kritische Befehle (Löschen, Installieren, Datenbank) fragen den Nutzer.', parameters: { type: 'object', properties: { befehl: { type: 'string' } }, required: ['befehl'] } },
  { name: 'tests_ausfuehren', description: 'Führt alle passenden Tests/Prüfungen aus (pytest, JUnit, Busted, luacheck, SQL-Testlauf).', parameters: { type: 'object', properties: {} } },
  { name: 'sql_testen', description: 'Führt SQL auf einer Test-Kopie der Datenbank aus (nie auf echten Daten) und zeigt Ergebnis und Abfrageplan.', parameters: { type: 'object', properties: { sql: { type: 'string' } }, required: ['sql'] } },
  {
    name: 'rueckfrage',
    description: 'Stellt dem Nutzer eine Frage, wenn eine Entscheidung nötig ist, statt zu raten. Optional mit Antwortmöglichkeiten.',
    parameters: { type: 'object', properties: { frage: { type: 'string' }, optionen: { type: 'array', items: { type: 'string' } } }, required: ['frage'] },
  },
  { name: 'fertig', description: 'Meldet, dass die Aufgabe erledigt ist, mit kurzer Zusammenfassung der Änderungen.', parameters: { type: 'object', properties: { zusammenfassung: { type: 'string' } }, required: ['zusammenfassung'] } },
];

interface Lauf {
  abbruch: AbortController;
  messages: LlmMessage[];
  warteAufAntwort?: (antwort: string) => void;
}

const MAX_SCHRITTE = 40;

/** Aufgaben-Board: jede Aufgabe läuft in einer eigenen Arbeitskopie (Git-Worktree + Branch). */
export class AufgabenBoard {
  aufgaben: Aufgabe[];
  private laeufe = new Map<string, Lauf>();
  private verlaeufe = new Map<string, LlmMessage[]>();

  constructor(readonly root: string, private daten: ProjektDaten, private env: BoardUmgebung) {
    this.aufgaben = daten.lade<Aufgabe[]>('aufgaben', []);
    for (const a of this.aufgaben) {
      if (a.status === 'laeuft' || (a.status === 'rueckfrage' && a.rueckfrage?.art === 'bestaetigung')) {
        a.status = 'wartet';
        a.rueckfrage = undefined;
        a.log.push({ zeit: Date.now(), art: 'info', text: 'Unterbrochen (Programm wurde beendet). Mit „Starten“ geht es in derselben Arbeitskopie weiter.' });
      }
    }
  }

  private speichern(): void {
    this.daten.speichere('aufgaben', this.aufgaben);
  }

  private aktualisieren(a: Aufgabe): void {
    a.aktualisiert = Date.now();
    if (a.log.length > 400) a.log = a.log.slice(-400);
    this.speichern();
    this.env.melden('aufgabe', a);
  }

  private log(a: Aufgabe, art: AufgabenLog['art'], text: string): void {
    const eintrag = { zeit: Date.now(), art, text: text.length > 4000 ? `${text.slice(0, 4000)}…` : text };
    a.log.push(eintrag);
    this.env.melden('aufgabe-log', { id: a.id, eintrag });
  }

  get(id: string): Aufgabe {
    const a = this.aufgaben.find((x) => x.id === id);
    if (!a) throw new Error('Aufgabe nicht gefunden');
    return a;
  }

  anlegen(titel: string, beschreibung: string): Aufgabe {
    const id = neueId();
    const slug = titel.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'aufgabe';
    const a: Aufgabe = {
      id,
      titel,
      beschreibung,
      status: 'wartet',
      branch: `codepartner/${slug}-${id.slice(0, 4)}`,
      basis: '',
      ordner: path.join(path.dirname(this.root), '.codepartner', path.basename(this.root), id),
      erstellt: Date.now(),
      aktualisiert: Date.now(),
      log: [{ zeit: Date.now(), art: 'info', text: 'Aufgabe angelegt.' }],
    };
    this.aufgaben.push(a);
    this.aktualisieren(a);
    if (this.env.settings().autoStart) this.weiter();
    return a;
  }

  laufend(): number {
    return this.aufgaben.filter((a) => a.status === 'laeuft').length;
  }

  /** Startet wartende Aufgaben, solange Plätze frei sind. */
  weiter(): void {
    for (const a of this.aufgaben) {
      if (this.laufend() >= Math.max(1, this.env.settings().maxParallel)) return;
      if (a.status === 'wartet' && !(a as any).angehalten && (this.env.settings().autoStart || (a as any).eingereiht)) void this.starten(a.id);
    }
  }

  async starten(id: string): Promise<void> {
    const a = this.get(id);
    if (a.status !== 'wartet') return;
    if (this.laufend() >= Math.max(1, this.env.settings().maxParallel)) {
      (a as any).eingereiht = true;
      this.log(a, 'info', `Alle ${this.env.settings().maxParallel} Plätze belegt – startet automatisch, sobald einer frei wird.`);
      this.aktualisieren(a);
      return;
    }
    delete (a as any).eingereiht;
    delete (a as any).angehalten;
    a.status = 'laeuft';
    a.fehler = undefined;
    this.aktualisieren(a);
    try {
      if (!g.istRepo(this.root)) await g.repoAnlegen(this.root);
      if (!fs.existsSync(a.ordner)) {
        a.basis = await g.head(this.root);
        await g.worktreeAnlegen(this.root, a.ordner, a.branch, a.basis);
        this.log(a, 'info', `Eigene Arbeitskopie angelegt (Branch ${a.branch}). Deine Dateien bleiben unberührt.`);
      }
      const start = this.verlaeufe.get(id) ?? this.startNachrichten(a);
      await this.schleife(a, start);
    } catch (e) {
      a.status = 'wartet';
      (a as any).angehalten = true;
      a.fehler = (e as Error).message;
      this.log(a, 'fehler', a.fehler);
      this.aktualisieren(a);
    } finally {
      this.laeufe.delete(id);
      this.weiter();
    }
  }

  private startNachrichten(a: Aufgabe): LlmMessage[] {
    const stil = stilText(this.env.gedaechtnis());
    const lern = this.env.settings().lernmodus ? '\nErkläre in der Zusammenfassung kurz das Warum deiner Entscheidungen (Lernmodus).' : '';
    return [
      {
        role: 'system',
        content: `Du bist CodePartner und erledigst eigenständig eine Programmieraufgabe in einer eigenen Arbeitskopie des Projekts (separater Git-Branch). Sprachen: Java, Python, Lua, SQL.
Vorgehen: 1) Dateien ansehen (dateien_auflisten, datei_lesen). 2) Änderungen mit datei_aendern oder datei_schreiben machen. 3) Wo sinnvoll Tests schreiben (pytest: tests/test_*.py, JUnit: src/test/java/…Test.java, Busted: spec/*_spec.lua, SQL: auf Test-Kopie prüfen). 4) tests_ausfuehren. 5) fertig mit Zusammenfassung.
Wenn eine Entscheidung nötig ist, die du nicht sicher ableiten kannst, nutze rueckfrage statt zu raten. SQL nur mit sql_testen ausprobieren (Test-Kopie). Nutze immer ein Werkzeug pro Schritt; antworte auf Deutsch.${stil ? `\nStil/Gedächtnis des Projekts:\n${stil}` : ''}${lern}`,
      },
      { role: 'user', content: `Aufgabe: ${a.titel}\n\n${a.beschreibung || '(keine weitere Beschreibung)'}\n\nDateien im Projekt:\n${new Projekt(a.ordner).dateien(300).join('\n')}` },
    ];
  }

  private async schleife(a: Aufgabe, messages: LlmMessage[]): Promise<void> {
    const lauf: Lauf = { abbruch: new AbortController(), messages };
    this.laeufe.set(a.id, lauf);
    this.verlaeufe.set(a.id, messages);
    const p = new Projekt(a.ordner);
    let ohneWerkzeug = 0;
    let reparaturen = 0;
    for (let schritt = 0; schritt < MAX_SCHRITTE; schritt++) {
      if (lauf.abbruch.signal.aborted) throw new Error('Abgebrochen.');
      const res = await this.env.router.chat(messages, { tools: WERKZEUGE, temperature: 0.2, signal: lauf.abbruch.signal });
      messages.push({ role: 'assistant', content: res.text, toolCalls: res.toolCalls });
      if (res.text.trim()) this.log(a, 'denken', res.text.trim());
      if (!res.toolCalls.length) {
        if (++ohneWerkzeug >= 3) {
          await this.abschliessen(a, res.text.trim() || 'Fertig.', p);
          return;
        }
        messages.push({ role: 'user', content: 'Bitte nutze ein Werkzeug. Wenn du fertig bist, rufe fertig mit einer Zusammenfassung auf.' });
        continue;
      }
      ohneWerkzeug = 0;
      for (const call of res.toolCalls) {
        if (call.name === 'fertig') {
          const zusammenfassung = String(call.args.zusammenfassung ?? '');
          const ok = await this.abschliessen(a, zusammenfassung, p);
          if (ok || reparaturen >= 2) return;
          reparaturen++;
          messages.push({ role: 'tool', toolCallId: call.id, toolName: call.name, content: `Tests schlagen fehl. Bitte reparieren und dann erneut fertig aufrufen:\n${a.tests?.ausgabe.slice(-3000) ?? ''}` });
          a.status = 'laeuft';
          this.log(a, 'info', `Tests fehlgeschlagen – Reparaturversuch ${reparaturen}.`);
          this.aktualisieren(a);
          continue;
        }
        const ergebnis = await this.werkzeug(a, p, call, lauf);
        messages.push({ role: 'tool', toolCallId: call.id, toolName: call.name, content: ergebnis.slice(0, 12_000) });
      }
    }
    await this.abschliessen(a, 'Schrittlimit erreicht – Zwischenstand zur Prüfung.', p);
  }

  private async werkzeug(a: Aufgabe, p: Projekt, call: LlmToolCall, lauf: Lauf): Promise<string> {
    const args = call.args as Record<string, any>;
    const kurz = (s: unknown) => String(s ?? '').slice(0, 80);
    try {
      switch (call.name) {
        case 'dateien_auflisten':
          this.log(a, 'werkzeug', 'Dateien angesehen');
          return p.dateien(500).join('\n') || '(leer)';
        case 'datei_lesen':
          this.log(a, 'werkzeug', `Liest ${kurz(args.pfad)}`);
          return p
            .lesen(String(args.pfad))
            .split('\n')
            .map((l, i) => `${i + 1}| ${l}`)
            .join('\n');
        case 'suchen': {
          this.log(a, 'werkzeug', `Sucht „${kurz(args.begriff)}“`);
          const t = p.suche(String(args.begriff ?? ''));
          return t.length ? t.map((x) => `${x.datei}:${x.zeile}: ${x.text}`).join('\n') : 'Keine Treffer.';
        }
        case 'datei_schreiben':
          p.schreiben(String(args.pfad), String(args.inhalt ?? ''));
          this.log(a, 'werkzeug', `Schreibt ${kurz(args.pfad)}`);
          return 'Gespeichert.';
        case 'datei_aendern': {
          const pfad = String(args.pfad);
          const alt = String(args.alt ?? '').replace(/^\d+\| /gm, '');
          const neu = wendeBlockAn(p.lesen(pfad), alt, String(args.neu ?? ''));
          if (neu === null) return 'Fehler: Der Text „alt“ kommt in der Datei nicht vor. Lies die Datei erneut und übernimm den Ausschnitt exakt.';
          p.schreiben(pfad, neu);
          this.log(a, 'werkzeug', `Ändert ${pfad}`);
          return 'Geändert.';
        }
        case 'befehl_ausfuehren': {
          const befehl = String(args.befehl ?? '');
          const grund = kritischerBefehl(befehl);
          if (grund) {
            const antwort = await this.fragen(a, lauf, { art: 'bestaetigung', text: `Darf ich diesen Befehl ausführen? (${grund})`, befehl, optionen: ['Ja, ausführen', 'Nein'] });
            if (!/^ja/i.test(antwort)) return `Der Nutzer hat den Befehl abgelehnt${antwort !== 'Nein' ? `: ${antwort}` : ''}. Finde einen anderen Weg.`;
          }
          this.log(a, 'werkzeug', `$ ${befehl}`);
          const r = await runCommand(befehl, { cwd: a.ordner, timeoutMs: 10 * 60_000, signal: lauf.abbruch.signal });
          this.log(a, 'ausgabe', r.output.slice(-2000) || `(Code ${r.code})`);
          return `Exit-Code ${r.code}${r.timedOut ? ' (Zeitüberschreitung)' : ''}\n${r.output}`;
        }
        case 'tests_ausfuehren': {
          this.log(a, 'werkzeug', 'Führt Tests aus');
          const t = await testsAusfuehren(a.ordner, '', lauf.abbruch.signal);
          if (!t) return 'Keine Tests oder Prüfungen gefunden.';
          this.log(a, 'ausgabe', `${t.ok ? 'Alle bestanden' : 'Fehler'} – ${t.bestanden} bestanden, ${t.fehlgeschlagen} fehlgeschlagen`);
          return `${t.ok ? 'OK' : 'FEHLER'}\n${t.ausgabe}`;
        }
        case 'sql_testen': {
          const sql = String(args.sql ?? '');
          let bestaetigt = false;
          const r0 = await sqlTesten(a.ordner, sql);
          if (r0.kritisch.length) {
            const antwort = await this.fragen(a, lauf, { art: 'bestaetigung', text: `SQL enthält ${r0.kritisch.join(', ')}. Auf der Test-Kopie ausführen?`, befehl: sql, optionen: ['Ja, auf Test-Kopie', 'Nein'] });
            if (!/^ja/i.test(antwort)) return 'Der Nutzer hat das abgelehnt.';
            bestaetigt = true;
          }
          this.log(a, 'werkzeug', `SQL auf Test-Kopie: ${kurz(sql)}`);
          const r = bestaetigt ? await sqlTesten(a.ordner, sql, { bestaetigt }) : r0;
          return JSON.stringify({ ok: r.ok, fehler: r.fehler, quelle: r.quelle, ergebnisse: r.ergebnisse.map((e) => ({ ...e, zeilen: e.zeilen.slice(0, 20) })), plan: r.plan }, null, 1);
        }
        case 'rueckfrage': {
          const antwort = await this.fragen(a, lauf, { art: 'frage', text: String(args.frage ?? ''), optionen: Array.isArray(args.optionen) ? args.optionen.map(String) : undefined });
          return `Antwort des Nutzers: ${antwort}`;
        }
        default:
          return `Unbekanntes Werkzeug ${call.name}`;
      }
    } catch (e) {
      this.log(a, 'fehler', (e as Error).message);
      return `Fehler: ${(e as Error).message}`;
    }
  }

  private fragen(a: Aufgabe, lauf: Lauf, frage: NonNullable<Aufgabe['rueckfrage']>): Promise<string> {
    a.status = 'rueckfrage';
    a.rueckfrage = frage;
    this.log(a, 'info', `Rückfrage: ${frage.text}${frage.befehl ? `\n${frage.befehl}` : ''}`);
    this.aktualisieren(a);
    this.env.benachrichtigen(`Rückfrage: ${a.titel}`, frage.text);
    return new Promise((resolve, reject) => {
      lauf.warteAufAntwort = resolve;
      lauf.abbruch.signal.addEventListener('abort', () => reject(new Error('Abgebrochen.')));
    }).then((antwort) => {
      a.status = 'laeuft';
      a.rueckfrage = undefined;
      this.log(a, 'nutzer', String(antwort));
      this.aktualisieren(a);
      return String(antwort);
    });
  }

  antworten(id: string, antwort: string): void {
    const lauf = this.laeufe.get(id);
    if (!lauf?.warteAufAntwort) throw new Error('Diese Aufgabe wartet gerade auf keine Antwort.');
    const fn = lauf.warteAufAntwort;
    lauf.warteAufAntwort = undefined;
    fn(antwort);
  }

  /** Sichert die Arbeitskopie, führt Tests aus und legt den Diff zur Prüfung vor. Gibt zurück, ob die Tests bestehen. */
  private async abschliessen(a: Aufgabe, zusammenfassung: string, p: Projekt): Promise<boolean> {
    a.zusammenfassung = zusammenfassung;
    await g.allesSichern(a.ordner, `Aufgabe: ${a.titel}`, true);
    const diff = await g.diffText(this.root, a.basis, a.branch);
    a.geaenderteDateien = (await g.diffDateien(this.root, a.basis, a.branch)).map((d) => d.datei);
    this.log(a, 'info', 'Führt abschließend die Tests aus …');
    const t = await testsAusfuehren(a.ordner, diff, this.laeufe.get(a.id)?.abbruch.signal);
    a.tests = t ?? undefined;
    void p;
    if (t && !t.ok) {
      this.log(a, 'fehler', `Tests: ${t.bestanden} bestanden, ${t.fehlgeschlagen} fehlgeschlagen`);
      this.aktualisieren(a);
      const reparieren = (this.laeufe.get(a.id)?.messages.filter((m) => m.role === 'tool' && /Tests schlagen fehl/.test(m.content)).length ?? 0) < 2;
      if (reparieren) return false;
    }
    a.status = 'pruefung';
    const meldung = t
      ? `Tests fertig${t.neueTests ? `, ${t.neueTests} neue Tests` : ''}, ${t.ok ? 'alle bestehen' : `${t.fehlgeschlagen} schlagen fehl`}.`
      : 'Fertig – keine Tests gefunden.';
    this.log(a, 'info', `${meldung} ${a.geaenderteDateien.length} Datei(en) geändert. Bereit zur Prüfung.`);
    this.aktualisieren(a);
    this.env.benachrichtigen(`Bereit zur Prüfung: ${a.titel}`, meldung);
    return true;
  }

  async diff(id: string): Promise<DiffDatei[]> {
    const a = this.get(id);
    if (!a.basis) return [];
    if (fs.existsSync(a.ordner) && a.status !== 'fertig') await g.allesSichern(a.ordner, `Zwischenstand: ${a.titel}`, true).catch(() => null);
    return g.diffDateien(this.root, a.basis, a.mergeCommit ? `${a.mergeCommit}^2` : a.branch);
  }

  feedback(id: string, text: string): void {
    const a = this.get(id);
    if (a.status !== 'pruefung' && a.status !== 'wartet') throw new Error('Feedback geht nur bei Aufgaben, die zur Prüfung bereitliegen.');
    (a.feedback ??= []).push(text);
    const msgs = this.verlaeufe.get(id) ?? this.startNachrichten(a);
    msgs.push({ role: 'user', content: `Feedback des Nutzers zu deinem Ergebnis – bitte umsetzen und danach wieder fertig aufrufen:\n${text}` });
    this.verlaeufe.set(id, msgs);
    a.status = 'wartet';
    this.log(a, 'nutzer', `Feedback: ${text}`);
    this.aktualisieren(a);
    void this.starten(id);
  }

  async uebernehmen(id: string): Promise<UebernahmeErgebnis> {
    const a = this.get(id);
    if (a.status !== 'pruefung') throw new Error('Nur geprüfte Aufgaben können übernommen werden.');
    const offen = await g.mergeHead(this.root);
    if (offen && (a as any).offenerMerge === offen && !(await g.mergeVon(this.root, a.branch))) {
      await g.mergeAbbrechen(this.root);
      this.log(a, 'info', 'Alte, offene Übernahme dieser Aufgabe verworfen – der nachgebesserte Stand wird neu übernommen.');
    }
    if (await g.mergeLaeuft(this.root)) {
      if (!(await g.mergeVon(this.root, a.branch))) throw new Error('Eine andere Übernahme ist noch offen. Bitte erst deren Konflikte lösen.');
      return { ok: false, konflikte: await g.offeneKonflikte(this.root), nachricht: 'Die Übernahme wartet noch auf deine Entscheidung pro Datei.' };
    }
    const gesichert = await g.allesSichern(this.root, `Eigene Änderungen (gesichert vor Übernahme von „${a.titel}“)`, false);
    if (gesichert) this.log(a, 'info', 'Deine ungesicherten Änderungen wurden vorher als Version gespeichert.');
    const r = await g.mergen(this.root, a.branch, `Übernommen: ${a.titel} (CodePartner)`);
    if (!r.ok) {
      (a as any).offenerMerge = await g.mergeHead(this.root);
      this.log(a, 'info', `Konflikt in ${r.konflikte!.map((k) => k.datei).join(', ')} – bitte je Datei entscheiden.`);
      this.aktualisieren(a);
      return { ok: false, konflikte: r.konflikte, nachricht: 'Beide Versionen haben dieselben Stellen geändert. Bitte entscheide pro Datei.' };
    }
    await this.fertigMachen(a, r.commit!);
    return { ok: true, nachricht: `„${a.titel}“ wurde übernommen.` };
  }

  async konfliktLoesen(id: string, loesungen: { datei: string; inhalt: string | null }[]): Promise<UebernahmeErgebnis> {
    const a = this.get(id);
    if (!(await g.mergeVon(this.root, a.branch))) throw new Error('Für diese Aufgabe ist keine Übernahme offen. Bitte erneut „Übernehmen“ klicken.');
    const commit = await g.konfliktLoesen(this.root, loesungen, `Übernommen: ${a.titel} (CodePartner, Konflikte gelöst)`);
    await this.fertigMachen(a, commit);
    return { ok: true, nachricht: `„${a.titel}“ wurde übernommen.` };
  }

  async uebernahmeAbbrechen(id: string): Promise<void> {
    await g.mergeAbbrechen(this.root);
    this.log(this.get(id), 'info', 'Übernahme abgebrochen – dein Code ist unverändert.');
    this.aktualisieren(this.get(id));
  }

  private async fertigMachen(a: Aufgabe, commit: string): Promise<void> {
    a.mergeCommit = commit;
    delete (a as any).offenerMerge;
    a.status = 'fertig';
    await g.worktreeEntfernen(this.root, a.ordner).catch(() => undefined);
    this.verlaeufe.delete(a.id);
    this.log(a, 'info', 'Übernommen. Rückgängig jederzeit über „Zurücknehmen“.');
    this.aktualisieren(a);
  }

  async zuruecknehmen(id: string): Promise<void> {
    const a = this.get(id);
    if (!a.mergeCommit) throw new Error('Diese Aufgabe wurde nicht übernommen.');
    await g.allesSichern(this.root, `Eigene Änderungen (gesichert vor Zurücknehmen von „${a.titel}“)`, false);
    await g.mergeZuruecknehmen(this.root, a.mergeCommit);
    this.log(a, 'info', 'Übernahme zurückgenommen (als neue Version, nichts geht verloren).');
    (a as any).zurueckgenommen = true;
    this.aktualisieren(a);
  }

  abbrechen(id: string): void {
    const a = this.get(id);
    this.laeufe.get(id)?.abbruch.abort();
    delete (a as any).eingereiht;
    (a as any).angehalten = true;
    if (a.status === 'laeuft' || a.status === 'rueckfrage') {
      a.status = 'wartet';
      a.rueckfrage = undefined;
      this.log(a, 'info', 'Angehalten.');
      this.aktualisieren(a);
    }
  }

  async loeschen(id: string): Promise<void> {
    const a = this.get(id);
    this.laeufe.get(id)?.abbruch.abort();
    if (a.basis) await g.worktreeEntfernen(this.root, a.ordner, a.status === 'fertig' ? undefined : a.branch);
    this.aufgaben = this.aufgaben.filter((x) => x.id !== id);
    this.verlaeufe.delete(id);
    this.speichern();
    this.env.melden('aufgabe', { id, geloescht: true });
  }

  allesStoppen(): void {
    for (const id of this.laeufe.keys()) this.abbrechen(id);
  }
}
