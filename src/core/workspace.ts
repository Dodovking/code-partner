import { Assistent, ChatKontext, id, leseMerken } from './assistant';
import * as g from './git';
import { regelHinweise } from './lang/hints';
import { syntaxFehler } from './lang/parse';
import { sqlAufEchteDatenbank, sqlSyntax, sqlTesten, datenbankDateien } from './lang/sql';
import { linterBefunde } from './lang/tests';
import type { ModelRouter } from './llm/router';
import type { ChildProcess } from 'node:child_process';
import { runCommand } from './proc';
import { Projekt, ProjektDaten, stilErkennen } from './project';
import { kritischerBefehl } from './safety';
import { fehltHinweis, startDatei, startPlan, type StartPlan } from './starten';
import { AufgabenBoard } from './tasks';
import type { Befund, BefehlsErgebnis, ChatNachricht, Gedaechtnis, Settings } from './shared';
import { spracheVonDatei } from './shared';

export interface Umgebung {
  router: ModelRouter;
  settings: () => Settings;
  melden: (typ: string, daten: unknown) => void;
  benachrichtigen: (titel: string, text: string) => void;
}

export type Aktion = 'erklaeren' | 'schneller' | 'verbessern' | 'tests' | 'kommentieren' | 'fehler';

export const AKTIONEN: Record<Aktion, { titel: string; prompt: string }> = {
  erklaeren: { titel: 'Erklär mir das', prompt: 'Erkläre den markierten Code verständlich: was er tut, wie er funktioniert und worauf man achten muss. Keine Änderungen vorschlagen, außer es gibt einen echten Fehler.' },
  schneller: { titel: 'Mach das schneller', prompt: 'Mach den markierten Code schneller bzw. effizienter (Algorithmus, Datenstrukturen, Abfragen, unnötige Arbeit). Zeig die Änderung als Vorher/Nachher-Block und erkläre kurz, warum sie schneller ist.' },
  verbessern: { titel: 'Verbessern', prompt: 'Verbessere den markierten Code (Lesbarkeit, Fehlerbehandlung, idiomatischer Stil der Sprache). Zeig die Änderung als Vorher/Nachher-Block.' },
  tests: { titel: 'Tests schreiben', prompt: 'Schreibe passende Unit-Tests für den markierten Code (pytest, JUnit 5, Busted bzw. SQL-Prüfabfragen) als neue Datei im üblichen Testordner.' },
  kommentieren: { titel: 'Kommentieren', prompt: 'Ergänze knappe, hilfreiche Doku-Kommentare (Docstring/Javadoc/LDoc) zum markierten Code. Zeig die Änderung als Vorher/Nachher-Block.' },
  fehler: { titel: 'Fehler finden', prompt: 'Suche im markierten Code nach Fehlern und Randfällen. Nenne jeden Fehler kurz und zeig die Korrektur als Vorher/Nachher-Block.' },
};

/** Ein geöffnetes Projekt mit Chat, Gedächtnis, Prüfungen und Aufgaben-Board. */
export class Arbeitsplatz {
  readonly projekt: Projekt;
  readonly daten: ProjektDaten;
  readonly board: AufgabenBoard;
  readonly assistent: Assistent;
  gedaechtnis: Gedaechtnis;
  chat: ChatNachricht[];
  private chatAbbruch: AbortController | null = null;
  private terminal = new Map<string, AbortController>();
  private prozesse = new Map<string, ChildProcess>();

  constructor(readonly root: string, datenOrdner: string, private env: Umgebung) {
    this.projekt = new Projekt(root);
    this.daten = new ProjektDaten(datenOrdner);
    this.gedaechtnis = this.daten.lade<Gedaechtnis>('gedaechtnis', { notizen: [], stil: null });
    this.chat = this.daten.lade<ChatNachricht[]>('chat', []);
    this.assistent = new Assistent(env.router, env.settings, () => this.gedaechtnis);
    this.board = new AufgabenBoard(root, this.daten, {
      router: env.router,
      settings: env.settings,
      gedaechtnis: () => this.gedaechtnis,
      melden: env.melden,
      benachrichtigen: env.benachrichtigen,
    });
  }

  async vorbereiten(): Promise<void> {
    if (!this.gedaechtnis.stil) {
      this.gedaechtnis.stil = await stilErkennen(this.projekt);
      this.daten.speichere('gedaechtnis', this.gedaechtnis);
    }
  }

  gedaechtnisSpeichern(gd: Gedaechtnis): Gedaechtnis {
    this.gedaechtnis = gd;
    this.daten.speichere('gedaechtnis', gd);
    return gd;
  }

  merken(text: string): void {
    if (this.gedaechtnis.notizen.some((n) => n.text === text)) return;
    this.gedaechtnis.notizen.push({ id: id(), text, datum: Date.now() });
    this.daten.speichere('gedaechtnis', this.gedaechtnis);
    this.env.melden('gedaechtnis', this.gedaechtnis);
  }

  async stilNeuErkennen(): Promise<Gedaechtnis> {
    this.gedaechtnis.stil = await stilErkennen(this.projekt);
    this.daten.speichere('gedaechtnis', this.gedaechtnis);
    return this.gedaechtnis;
  }

  /** Schnelle Prüfung beim Tippen: Syntax + feste Regeln (+ SQL-Syntax). */
  async pruefen(datei: string, inhalt: string): Promise<Befund[]> {
    const sprache = spracheVonDatei(datei);
    if (sprache === 'andere') return [];
    const out: Befund[] = [];
    if (sprache === 'sql') out.push(...(await sqlSyntax(inhalt)));
    else out.push(...(await syntaxFehler(inhalt, sprache)));
    const fremde = await this.projekt.funktionsIndex(datei).catch(() => new Map<string, string>());
    out.push(...(await regelHinweise(inhalt, sprache, { fremdeFunktionen: fremde })));
    return this.filtern(out);
  }

  private filtern(b: Befund[]): Befund[] {
    if (!this.env.settings().fokusmodus) return b;
    return b.filter((x) => x.schwere === 'fehler' || x.wichtig);
  }

  /** Gründlichere Prüfung beim Speichern: Linter und (optional) KI. */
  async gruendlichPruefen(datei: string, inhalt: string, mitKi: boolean): Promise<Befund[]> {
    const sprache = spracheVonDatei(datei);
    if (sprache === 'andere') return [];
    const out = await linterBefunde(this.root, datei, sprache).catch(() => [] as Befund[]);
    if (mitKi) out.push(...(await this.assistent.pruefen(datei, inhalt).catch(() => [] as Befund[])));
    return this.filtern(out);
  }

  private chatSpeichern(): void {
    if (this.chat.length > 300) this.chat = this.chat.slice(-300);
    this.daten.speichere('chat', this.chat);
  }

  async fragen(frage: string, k: ChatKontext, anzeige?: string): Promise<ChatNachricht> {
    const nutzer: ChatNachricht = { id: id(), rolle: 'nutzer', text: anzeige ?? frage, datum: Date.now() };
    this.chat.push(nutzer);
    this.chatSpeichern();
    this.chatAbbruch?.abort();
    const abbruch = new AbortController();
    this.chatAbbruch = abbruch;
    const antwortId = id();
    this.env.melden('chat-start', { id: antwortId });
    try {
      const a = await this.assistent.chat(this.projekt, this.chat.slice(0, -1), frage, k, (t) => this.env.melden('chat-token', { id: antwortId, text: t }), abbruch.signal);
      a.id = antwortId;
      for (const m of leseMerken(a.text)) this.merken(m);
      this.chat.push(a);
      this.chatSpeichern();
      return a;
    } catch (e) {
      const f: ChatNachricht = { id: antwortId, rolle: 'system', text: abbruch.signal.aborted ? 'Abgebrochen.' : `Fehler: ${(e as Error).message}`, datum: Date.now() };
      this.chat.push(f);
      this.chatSpeichern();
      return f;
    } finally {
      if (this.chatAbbruch === abbruch) this.chatAbbruch = null;
    }
  }

  chatStoppen(): void {
    this.chatAbbruch?.abort();
  }

  chatLeeren(): void {
    this.chat = [];
    this.chatSpeichern();
  }

  aktion(art: Aktion, k: ChatKontext): Promise<ChatNachricht> {
    const a = AKTIONEN[art];
    const wo = k.datei ? ` (${k.datei}${k.auswahlZeilen ? `, Zeilen ${k.auswahlZeilen[0]}–${k.auswahlZeilen[1]}` : ''})` : '';
    return this.fragen(a.prompt, k, `${a.titel}${wo}`);
  }

  /** Übernimmt einen Vorschlag aus dem Chat in die Datei. Gibt den neuen Inhalt zurück. */
  vorschlagUebernehmen(nachrichtId: string, vorschlagId: string, inhalt?: string): string {
    const n = this.chat.find((m) => m.id === nachrichtId);
    const v = n?.vorschlaege?.find((x) => x.id === vorschlagId);
    if (!v) throw new Error('Vorschlag nicht gefunden');
    const neu = inhalt ?? v.neu;
    this.projekt.schreiben(v.datei, neu);
    v.status = 'uebernommen';
    this.chatSpeichern();
    this.env.melden('datei-geaendert', { datei: v.datei, inhalt: neu });
    return neu;
  }

  vorschlagVerwerfen(nachrichtId: string, vorschlagId: string): void {
    const v = this.chat.find((m) => m.id === nachrichtId)?.vorschlaege?.find((x) => x.id === vorschlagId);
    if (v) v.status = 'verworfen';
    this.chatSpeichern();
  }

  async planen(wunsch: string): Promise<ChatNachricht> {
    const plan = await this.assistent.planen(this.projekt, wunsch);
    const n: ChatNachricht = {
      id: id(),
      rolle: 'assistent',
      text: plan.length ? `Vorschlag für das Aufgaben-Board (${plan.length} Aufgaben). Du kannst sie einzeln oder alle anlegen.` : 'Daraus konnte ich keine Aufgaben ableiten. Beschreib es bitte etwas genauer.',
      aufgabenPlan: plan,
      datum: Date.now(),
    };
    this.chat.push({ id: id(), rolle: 'nutzer', text: `Aufgaben planen: ${wunsch}`, datum: Date.now() }, n);
    this.chatSpeichern();
    return n;
  }

  /** Terminal: kritische Befehle nur mit ausdrücklicher Bestätigung. */
  async befehl(befehl: string, bestaetigt: boolean, terminalId = 'haupt'): Promise<BefehlsErgebnis & { grund?: string }> {
    const grund = kritischerBefehl(befehl);
    if (grund && !bestaetigt) return { code: null, ausgabe: '', abgelehnt: true, grund };
    this.terminal.get(terminalId)?.abort();
    const ctrl = new AbortController();
    this.terminal.set(terminalId, ctrl);
    const r = await runCommand(befehl, {
      cwd: this.root,
      timeoutMs: 30 * 60_000,
      signal: ctrl.signal,
      env: { PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8' },
      onSpawn: (c) => this.prozesse.set(terminalId, c),
      onOutput: (t) => this.env.melden('terminal', { terminalId, text: t }),
    });
    if (this.terminal.get(terminalId) === ctrl) {
      this.terminal.delete(terminalId);
      this.prozesse.delete(terminalId);
    }
    const hinweis = fehltHinweis(befehl, r.code);
    if (hinweis) this.env.melden('terminal', { terminalId, text: `\n${hinweis}\n` });
    return { code: r.code, ausgabe: r.output };
  }

  startPlan(aktiv?: string): StartPlan {
    const datei = startDatei(aktiv, this.projekt.dateien());
    if (!datei) throw new Error('Keine startbare Datei gefunden. Öffne eine Python-, Lua-, Java- oder SQL-Datei und klick dann auf „Starten“.');
    this.projekt.guard.resolve(datei);
    return startPlan(datei);
  }

  /** Tastatureingabe an das laufende Programm (z. B. für input()). */
  eingabe(text: string, terminalId = 'haupt'): boolean {
    const c = this.prozesse.get(terminalId);
    if (!c?.stdin || c.stdin.destroyed) return false;
    c.stdin.write(`${text}\n`);
    return true;
  }

  befehlStoppen(terminalId = 'haupt'): void {
    this.terminal.get(terminalId)?.abort();
  }

  sqlTesten(sql: string, datei?: string, dbDatei?: string, bestaetigt = false) {
    return sqlTesten(this.root, sql, { datei, dbDatei, bestaetigt });
  }

  sqlEcht(sql: string, dbDatei: string) {
    return sqlAufEchteDatenbank(this.root, dbDatei, sql);
  }

  datenbanken(): string[] {
    return datenbankDateien(this.root);
  }

  versionen() {
    return g.istRepo(this.root) ? g.verlauf(this.root, 40) : Promise.resolve([]);
  }

  async sichern(nachricht: string): Promise<string | null> {
    if (!g.istRepo(this.root)) await g.repoAnlegen(this.root);
    return g.allesSichern(this.root, nachricht || 'Zwischenstand', false);
  }

  schliessen(): void {
    this.board.allesStoppen();
    this.chatStoppen();
    for (const c of this.terminal.values()) c.abort();
  }
}
