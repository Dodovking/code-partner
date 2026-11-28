/** Typen, die Hauptprozess und Oberfläche gemeinsam nutzen. */

export type Sprache = 'java' | 'python' | 'lua' | 'sql' | 'andere';

export type StartSprache = 'python' | 'lua' | 'java' | 'sql';
export const START_SPRACHEN: { id: StartSprache; label: string }[] = [
  { id: 'python', label: 'Python' },
  { id: 'lua', label: 'Lua' },
  { id: 'java', label: 'Java' },
  { id: 'sql', label: 'SQL' },
];
export type StartPlan = { art: 'befehl'; datei: string; befehl: string } | { art: 'sql'; datei: string };

export type ProviderType = 'ollama' | 'openai' | 'anthropic';

export interface ProviderConfig {
  id: string;
  label: string;
  type: ProviderType;
  baseUrl: string;
  model: string;
  enabled: boolean;
  /** Nur für die Oberfläche: ist ein Schlüssel gespeichert? */
  hasKey?: boolean;
}

export interface Settings {
  providers: ProviderConfig[];
  chatProvider: string;
  /** Kleines, schnelles Modell für die grauen Vorschläge beim Tippen. */
  completionProvider: string;
  completionModel: string;
  ghostText: boolean;
  lernmodus: boolean;
  fokusmodus: boolean;
  kiPruefungBeimSpeichern: boolean;
  maxParallel: number;
  /** Aufgaben starten automatisch, sobald ein Platz frei ist. */
  autoStart: boolean;
  letzteProjekte: string[];
  theme: 'dunkel' | 'hell';
}

export interface DateiEintrag {
  name: string;
  pfad: string; // relativ zum Projekt, mit "/"
  ordner: boolean;
  kinder?: DateiEintrag[];
}

export type Schwere = 'fehler' | 'warnung' | 'hinweis';

export interface Befund {
  zeile: number; // 1-basiert
  spalte: number; // 1-basiert
  endZeile: number;
  endSpalte: number;
  schwere: Schwere;
  nachricht: string;
  quelle: 'syntax' | 'regel' | 'ki' | 'linter' | 'sql';
  /** Wichtig auch im Fokusmodus (z. B. Sicherheitslücken). */
  wichtig?: boolean;
  /** Vorgeschlagener Ersatztext für den markierten Bereich. */
  ersatz?: string;
  regel?: string;
}

export interface StilProfil {
  einrueckung: Record<string, string>; // Sprache -> "4 Leerzeichen" | "Tabs"
  benennung: Record<string, string>; // Sprache -> "snake_case" | "camelCase"
  bibliotheken: Record<string, string[]>;
  anfuehrungszeichen?: string;
}

export interface Gedaechtnis {
  notizen: { id: string; text: string; datum: number }[];
  stil: StilProfil | null;
}

export interface Vorschlag {
  id: string;
  datei: string;
  alt: string; // bisheriger Dateiinhalt ('' bei neuer Datei)
  neu: string;
  neueDatei: boolean;
  status: 'offen' | 'uebernommen' | 'verworfen' | 'fehler';
  fehler?: string;
}

export interface ChatNachricht {
  id: string;
  rolle: 'nutzer' | 'assistent' | 'system';
  text: string;
  vorschlaege?: Vorschlag[];
  befehle?: string[];
  aufgabenPlan?: { titel: string; beschreibung: string }[];
  datum: number;
}

export type AufgabenStatus = 'wartet' | 'laeuft' | 'rueckfrage' | 'pruefung' | 'fertig';

export const STATUS_TEXT: Record<AufgabenStatus, string> = {
  wartet: 'Wartet',
  laeuft: 'Läuft',
  rueckfrage: 'Rückfrage',
  pruefung: 'Bereit zur Prüfung',
  fertig: 'Fertig',
};

export interface Rueckfrage {
  art: 'frage' | 'bestaetigung';
  text: string;
  optionen?: string[];
  befehl?: string;
}

export interface AufgabenLog {
  zeit: number;
  art: 'info' | 'denken' | 'werkzeug' | 'ausgabe' | 'fehler' | 'nutzer';
  text: string;
}

export interface TestErgebnis {
  befehl: string;
  ok: boolean;
  bestanden: number;
  fehlgeschlagen: number;
  neueTests: number;
  ausgabe: string;
}

export interface Aufgabe {
  id: string;
  titel: string;
  beschreibung: string;
  status: AufgabenStatus;
  branch: string;
  basis: string; // Commit, von dem die Kopie abzweigt
  ordner: string; // Arbeitskopie (Git-Worktree)
  erstellt: number;
  aktualisiert: number;
  log: AufgabenLog[];
  rueckfrage?: Rueckfrage;
  zusammenfassung?: string;
  tests?: TestErgebnis;
  geaenderteDateien?: string[];
  fehler?: string;
  mergeCommit?: string;
  feedback?: string[];
}

export interface DiffDatei {
  datei: string;
  alt: string;
  neu: string;
  status: 'neu' | 'geaendert' | 'geloescht';
}

export interface Konflikt {
  datei: string;
  meine: string;
  assistent: string;
}

export interface UebernahmeErgebnis {
  ok: boolean;
  konflikte?: Konflikt[];
  nachricht: string;
}

export interface SqlErgebnis {
  ok: boolean;
  quelle: string; // Beschreibung der Test-Kopie
  ergebnisse: { spalten: string[]; zeilen: unknown[][]; anweisung: string }[];
  plan: { anweisung: string; schritte: string[]; tipps: string[] }[];
  fehler?: string;
  geaenderteZeilen: number;
  kritisch: string[];
}

export interface BefehlsErgebnis {
  code: number | null;
  ausgabe: string;
  abgelehnt?: boolean;
}

export interface Ereignis {
  typ: 'aufgabe' | 'aufgabe-log' | 'chat-token' | 'datei-geaendert' | 'meldung' | 'terminal' | 'modell-download';
  daten: any;
}

export function spracheVonDatei(datei: string): Sprache {
  const ext = datei.toLowerCase().split('.').pop() ?? '';
  if (ext === 'java') return 'java';
  if (ext === 'py' || ext === 'pyw') return 'python';
  if (ext === 'lua') return 'lua';
  if (ext === 'sql') return 'sql';
  return 'andere';
}

export const SPRACH_NAME: Record<Sprache, string> = { java: 'Java', python: 'Python', lua: 'Lua', sql: 'SQL', andere: 'Text' };
