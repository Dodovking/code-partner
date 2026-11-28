import crypto from 'node:crypto';
import type { ModelRouter } from './llm/router';
import { extractJson, LlmMessage } from './llm/types';
import { Projekt, stilText } from './project';
import { verlauf } from './git';
import type { Befund, ChatNachricht, Gedaechtnis, Settings, Vorschlag } from './shared';
import { SPRACH_NAME, spracheVonDatei } from './shared';

export const id = () => crypto.randomBytes(6).toString('hex');

export interface EditBlock {
  datei: string;
  alt: string;
  neu: string;
}

/** Liest Änderungsblöcke aus der Antwort:
 * DATEI: pfad
 * <<<<<<< ALT
 * …
 * =======
 * …
 * >>>>>>> NEU
 */
export function leseEditBloecke(text: string): EditBlock[] {
  const out: EditBlock[] = [];
  const re = /(?:^|\n)[ \t]*(?:\*\*)?(?:DATEI|Datei|FILE)(?:\*\*)?\s*:\s*`?([^\n`*]+?)`?\s*\n(?:```[\w-]*\n)?<{5,9} ?(?:ALT|SEARCH|OLD)\s*\n([\s\S]*?)\n?={5,9}\s*\n([\s\S]*?)\n?>{5,9} ?(?:NEU|REPLACE|NEW)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) out.push({ datei: m[1].trim().replace(/\\/g, '/').replace(/^\.\//, ''), alt: m[2], neu: m[3] });
  return out;
}

export function leseBefehle(text: string): string[] {
  return [...text.matchAll(/```(?:befehl|terminal|shell|cmd|bash|powershell)\n([\s\S]*?)```/g)].map((m) => m[1].trim()).filter(Boolean);
}

export function leseMerken(text: string): string[] {
  return [...text.matchAll(/^\s*MERKEN:\s*(.+)$/gm)].map((m) => m[1].trim());
}

const norm = (s: string) => s.replace(/\r\n/g, '\n');

/** Wendet einen Block an: zuerst exakt, dann zeilenweise ohne Rücksicht auf Einrückung/Leerzeichen am Ende. */
export function wendeBlockAn(inhalt: string, alt: string, neu: string): string | null {
  const text = norm(inhalt);
  const a = norm(alt);
  const n = norm(neu);
  if (!a.trim()) return text.trim() ? null : n;
  const idx = text.indexOf(a);
  if (idx >= 0) return text.slice(0, idx) + n + text.slice(idx + a.length);
  const zeilen = text.split('\n');
  const such = a.split('\n').map((l) => l.trim());
  while (such.length && !such[0]) such.shift();
  while (such.length && !such[such.length - 1]) such.pop();
  for (let i = 0; i + such.length <= zeilen.length; i++) {
    if (such.every((s, k) => zeilen[i + k].trim() === s)) {
      const einr = zeilen[i].length - zeilen[i].trimStart().length;
      const neuEinr = (n.split('\n').find((l) => l.trim()) ?? '').match(/^\s*/)![0].length;
      const delta = einr - neuEinr;
      const neuZeilen = n.split('\n').map((l) => (delta > 0 && l.trim() ? ' '.repeat(delta) + l : delta < 0 ? l.replace(new RegExp(`^ {0,${-delta}}`), '') : l));
      return [...zeilen.slice(0, i), ...neuZeilen, ...zeilen.slice(i + such.length)].join('\n');
    }
  }
  return null;
}

/** Macht aus Blöcken Vorher/Nachher-Vorschläge pro Datei. */
export function vorschlaegeAusBloecken(p: Projekt, bloecke: EditBlock[]): Vorschlag[] {
  const proDatei = new Map<string, Vorschlag>();
  for (const b of bloecke) {
    let v = proDatei.get(b.datei);
    if (!v) {
      let alt = '';
      let neueDatei = false;
      try {
        if (p.existiert(b.datei)) alt = norm(p.lesen(b.datei));
        else neueDatei = true;
      } catch (e) {
        v = { id: id(), datei: b.datei, alt: '', neu: '', neueDatei: false, status: 'fehler', fehler: (e as Error).message };
        proDatei.set(b.datei, v);
        continue;
      }
      v = { id: id(), datei: b.datei, alt, neu: alt, neueDatei, status: 'offen' };
      proDatei.set(b.datei, v);
    }
    if (v.status === 'fehler') continue;
    const erg = wendeBlockAn(v.neu, b.alt, b.neu);
    if (erg === null) {
      v.status = 'fehler';
      v.fehler = 'Die Stelle, die geändert werden soll, wurde in der Datei nicht gefunden.';
    } else v.neu = erg;
  }
  return [...proDatei.values()];
}

export const EDIT_ANLEITUNG = `Wenn du Code änderst oder neu anlegst, schreibe für jede Stelle einen Block in genau diesem Format (keine anderen Formate):
DATEI: pfad/relativ/zum/projekt.py
<<<<<<< ALT
(exakt der bisherige Code, mehrere ganze Zeilen, genug für eine eindeutige Stelle)
=======
(der neue Code)
>>>>>>> NEU
Für eine neue Datei bleibt der ALT-Teil leer. Ändere nur, was nötig ist. Der Nutzer sieht deine Blöcke als Vorher/Nachher-Vergleich und entscheidet selbst.`;

export interface ChatKontext {
  datei?: string;
  inhalt?: string; // aktueller (ggf. ungespeicherter) Inhalt der offenen Datei
  auswahl?: string;
  auswahlZeilen?: [number, number];
}

export class Assistent {
  constructor(
    private router: ModelRouter,
    private settings: () => Settings,
    private gedaechtnis: () => Gedaechtnis,
  ) {}

  private systemPrompt(extra = ''): string {
    const s = this.settings();
    const stil = stilText(this.gedaechtnis());
    return [
      'Du bist CodePartner, ein erfahrener Programmier-Partner für Java, Python, Lua und SQL. Du arbeitest gemeinsam mit dem Nutzer an seinem Projekt und antwortest auf Deutsch, kurz und konkret.',
      'Achte auf typische Fallstricke: Java (Null-Sicherheit, passende Collections, Streams), Python (PEP 8, Typ-Hinweise, List Comprehensions), Lua (local statt global, Index ab 1, Tabellen), SQL (passende Joins, Indizes, kein SELECT *, Schutz vor SQL-Injection mit Parametern).',
      s.lernmodus ? 'LERNMODUS: Erkläre zu jedem Vorschlag kurz das Warum (welches Prinzip, welcher Fehler wird vermieden), damit der Nutzer dazulernt.' : 'Erkläre nur so viel wie nötig.',
      stil ? `Stil und Gedächtnis dieses Projekts (halte dich daran):\n${stil}` : '',
      'Wenn der Nutzer sagt, du sollst dir etwas merken (Konvention, Architekturentscheidung), schreibe eine Zeile „MERKEN: …“.',
      'Befehle für das Terminal schreibst du in einen ```befehl-Block; der Nutzer führt sie per Klick aus.',
      EDIT_ANLEITUNG,
      extra,
    ]
      .filter(Boolean)
      .join('\n\n');
  }

  async kontext(p: Projekt, frage: string, k: ChatKontext): Promise<string> {
    const teile: string[] = [];
    teile.push(`# Projektdateien (mit Funktionen/Klassen)\n${await p.ueberblick(5000)}`);
    const log = await verlauf(p.root, 8);
    if (log.length) teile.push(`# Letzte Versionen (Git)\n${log.map((l) => `${l.hash} ${l.text}`).join('\n')}`);
    let budget = 26_000;
    if (k.datei) {
      const inhalt = k.inhalt ?? (p.existiert(k.datei) ? p.lesen(k.datei) : '');
      const nummeriert = inhalt.length > 18_000 ? `${inhalt.slice(0, 18_000)}\n…(gekürzt)` : inhalt;
      teile.push(`# Offene Datei: ${k.datei} (${SPRACH_NAME[spracheVonDatei(k.datei)]})\n\`\`\`\n${nummeriert}\n\`\`\``);
      budget -= nummeriert.length;
    }
    for (const d of p.relevanteDateien(`${frage} ${k.auswahl ?? ''}`, k.datei ? [k.datei] : [], 4)) {
      if (budget < 2000) break;
      let t = '';
      try {
        t = p.lesen(d);
      } catch {
        continue;
      }
      const stueck = t.slice(0, Math.min(budget, 8000));
      budget -= stueck.length;
      teile.push(`# Weitere relevante Datei: ${d}\n\`\`\`\n${stueck}\n\`\`\``);
    }
    if (k.auswahl) teile.push(`# Markierter Code${k.auswahlZeilen ? ` (Zeilen ${k.auswahlZeilen[0]}–${k.auswahlZeilen[1]})` : ''}\n\`\`\`\n${k.auswahl}\n\`\`\``);
    return teile.join('\n\n');
  }

  async chat(p: Projekt, verlaufNachrichten: ChatNachricht[], frage: string, k: ChatKontext, onToken?: (t: string) => void, signal?: AbortSignal): Promise<ChatNachricht> {
    const messages: LlmMessage[] = [{ role: 'system', content: this.systemPrompt() }];
    for (const n of verlaufNachrichten.slice(-10)) {
      if (n.rolle === 'system') continue;
      messages.push({ role: n.rolle === 'nutzer' ? 'user' : 'assistant', content: n.text.slice(0, 6000) });
    }
    messages.push({ role: 'user', content: `${await this.kontext(p, frage, k)}\n\n# Anliegen\n${frage}` });
    const res = await this.router.chat(messages, { temperature: 0.2, onToken, signal });
    return this.antwortAuswerten(p, res.text);
  }

  antwortAuswerten(p: Projekt, text: string): ChatNachricht {
    const bloecke = leseEditBloecke(text);
    return {
      id: id(),
      rolle: 'assistent',
      text,
      vorschlaege: bloecke.length ? vorschlaegeAusBloecken(p, bloecke) : undefined,
      befehle: leseBefehle(text),
      datum: Date.now(),
    };
  }

  /** „Wir brauchen Login, Suche und Tests“ → Aufgaben fürs Board. */
  async planen(p: Projekt, wunsch: string, signal?: AbortSignal): Promise<{ titel: string; beschreibung: string }[]> {
    const res = await this.router.chat(
      [
        { role: 'system', content: 'Du zerlegst Vorhaben in einzelne, unabhängig erledigbare Programmieraufgaben für ein Aufgaben-Board. Antworte nur mit JSON: {"aufgaben":[{"titel":"kurz","beschreibung":"was genau, welche Dateien, woran man erkennt, dass es fertig ist"}]}. 1 bis 6 Aufgaben, Deutsch.' },
        { role: 'user', content: `Projekt:\n${await p.ueberblick(3000)}\n\nVorhaben: ${wunsch}` },
      ],
      { json: true, temperature: 0.2, signal },
    );
    const j = extractJson<{ aufgaben?: { titel?: string; beschreibung?: string }[] }>(res.text);
    return (j?.aufgaben ?? []).filter((a) => a.titel).map((a) => ({ titel: String(a.titel).slice(0, 120), beschreibung: String(a.beschreibung ?? '') }));
  }

  /** KI-Hinweise für eine Datei (zusätzlich zu den festen Regeln). */
  async pruefen(datei: string, inhalt: string, signal?: AbortSignal): Promise<Befund[]> {
    const sprache = SPRACH_NAME[spracheVonDatei(datei)];
    const nummeriert = inhalt
      .split('\n')
      .slice(0, 600)
      .map((l, i) => `${i + 1}: ${l}`)
      .join('\n');
    const fokus = this.settings().fokusmodus;
    const res = await this.router.chat(
      [
        {
          role: 'system',
          content: `Du prüfst ${sprache}-Code wie ein erfahrener Kollege. Finde ${fokus ? 'nur wirklich wichtige Probleme (Fehler, Sicherheitslücken, Datenverlust)' : 'Fehler, fehlende Fehlerbehandlung, Sicherheitsprobleme, Performance und Stil'}. Höchstens 8 Hinweise, jeder ein kurzer deutscher Satz. Antworte nur mit JSON: {"hinweise":[{"zeile":12,"schwere":"fehler|warnung|hinweis","text":"…","wichtig":true}]}. Wenn alles gut ist: {"hinweise":[]}.`,
        },
        { role: 'user', content: `Datei ${datei}:\n${nummeriert}` },
      ],
      { json: true, temperature: 0.1, signal },
    );
    const j = extractJson<{ hinweise?: { zeile?: number; schwere?: string; text?: string; wichtig?: boolean }[] }>(res.text);
    const zeilen = inhalt.split('\n');
    return (j?.hinweise ?? [])
      .filter((h) => h.text && Number(h.zeile) >= 1 && Number(h.zeile) <= zeilen.length)
      .map((h) => {
        const z = Number(h.zeile);
        const l = zeilen[z - 1];
        const schwere = h.schwere === 'fehler' || h.schwere === 'warnung' ? h.schwere : 'hinweis';
        return { zeile: z, spalte: l.length - l.trimStart().length + 1, endZeile: z, endSpalte: l.length + 1, schwere, nachricht: `${h.text} (KI)`, quelle: 'ki' as const, wichtig: Boolean(h.wichtig) || schwere === 'fehler' };
      });
  }
}
