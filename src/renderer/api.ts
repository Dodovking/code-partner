import type {
  Aufgabe,
  Befund,
  BefehlsErgebnis,
  ChatNachricht,
  DateiEintrag,
  DiffDatei,
  Gedaechtnis,
  Settings,
  SqlErgebnis,
  StartPlan,
  StartSprache,
  UebernahmeErgebnis,
} from '../core/shared';

interface Bridge {
  invoke(channel: string, ...args: unknown[]): Promise<any>;
  on(channel: string, fn: (payload: any) => void): () => void;
}

declare global {
  interface Window {
    codepartner: Bridge;
  }
}

export interface ChatKontext {
  datei?: string;
  inhalt?: string;
  auswahl?: string;
  auswahlZeilen?: [number, number];
}

export type Aktion = 'erklaeren' | 'schneller' | 'verbessern' | 'tests' | 'kommentieren' | 'fehler';
export interface ProjektInfo {
  root: string;
  name: string;
}
export interface Version {
  hash: string;
  datum: number;
  text: string;
  autor?: string;
}

const b = () => window.codepartner;
const i = <T,>(ch: string, ...a: unknown[]): Promise<T> => b().invoke(ch, ...a);

export const api = {
  bestaetigen: (frage: string) => i<boolean>('bestaetigen', frage),
  projekteListe: () => i<{ ordner: string; projekte: { root: string; name: string; geaendert: number }[] }>('projekte:liste'),
  projektAnlegen: (name: string, sprache: StartSprache) => i<{ projekt: ProjektInfo; datei: string }>('projekte:anlegen', name, sprache),
  projekteOrdnerZeigen: () => i('projekte:ordnerZeigen'),
  dateiWaehlen: () => i<{ projekt: ProjektInfo; datei: string } | null>('datei:waehlen'),
  startPlan: (aktiv?: string) => i<StartPlan>('programm:plan', aktiv),
  eingabe: (text: string) => i<boolean>('terminal:eingabe', text),
  projektWaehlen: () => i<ProjektInfo | null>('projekt:waehlen'),
  projektOeffnen: (root: string) => i<ProjektInfo>('projekt:oeffnen', root),
  projektAktuell: () => i<ProjektInfo | null>('projekt:aktuell'),
  imExplorer: () => i('projekt:imExplorer'),
  baum: () => i<DateiEintrag[]>('dateien:baum'),
  alleDateien: () => i<string[]>('dateien:alle'),
  lesen: (rel: string) => i<string>('datei:lesen', rel),
  schreiben: (rel: string, text: string) => i<boolean>('datei:schreiben', rel, text),
  neu: (rel: string, ordner: boolean) => i<boolean>('datei:neu', rel, ordner),
  loeschen: (rel: string) => i<boolean>('datei:loeschen', rel),
  umbenennen: (von: string, nach: string) => i<boolean>('datei:umbenennen', von, nach),
  suche: (begriff: string) => i<{ datei: string; zeile: number; text: string }[]>('suche', begriff),
  pruefen: (datei: string, inhalt: string) => i<Befund[]>('pruefen', datei, inhalt),
  gruendlich: (datei: string, inhalt: string, mitKi: boolean) => i<Befund[]>('pruefen:gruendlich', datei, inhalt, mitKi),
  ergaenzen: (nr: number, prefix: string, suffix: string, sprache: string) => i<string>('ergaenzen', nr, prefix, suffix, sprache),
  chatVerlauf: () => i<ChatNachricht[]>('chat:verlauf'),
  fragen: (frage: string, k: ChatKontext) => i<ChatNachricht>('chat:fragen', frage, k),
  aktion: (art: Aktion, k: ChatKontext) => i<ChatNachricht>('chat:aktion', art, k),
  chatStopp: () => i('chat:stopp'),
  chatLeeren: () => i('chat:leeren'),
  planen: (wunsch: string) => i<ChatNachricht>('chat:planen', wunsch),
  vorschlagUebernehmen: (n: string, v: string, inhalt?: string) => i<string>('vorschlag:uebernehmen', n, v, inhalt),
  vorschlagVerwerfen: (n: string, v: string) => i('vorschlag:verwerfen', n, v),
  gedaechtnis: () => i<Gedaechtnis>('gedaechtnis:get'),
  gedaechtnisSetzen: (g: Gedaechtnis) => i<Gedaechtnis>('gedaechtnis:set', g),
  stilErkennen: () => i<Gedaechtnis>('gedaechtnis:stil'),
  aufgaben: () => i<Aufgabe[]>('aufgaben:liste'),
  aufgabeAnlegen: (titel: string, beschreibung: string) => i<Aufgabe>('aufgabe:anlegen', titel, beschreibung),
  aufgabeStarten: (id: string) => i('aufgabe:starten', id),
  antworten: (id: string, antwort: string) => i('aufgabe:antworten', id, antwort),
  feedback: (id: string, text: string) => i('aufgabe:feedback', id, text),
  diff: (id: string) => i<DiffDatei[]>('aufgabe:diff', id),
  uebernehmen: (id: string) => i<UebernahmeErgebnis>('aufgabe:uebernehmen', id),
  konfliktLoesen: (id: string, l: { datei: string; inhalt: string | null }[]) => i<UebernahmeErgebnis>('aufgabe:konflikt', id, l),
  konfliktAbbrechen: (id: string) => i('aufgabe:konfliktAbbrechen', id),
  zuruecknehmen: (id: string) => i('aufgabe:zuruecknehmen', id),
  abbrechen: (id: string) => i('aufgabe:abbrechen', id),
  aufgabeLoeschen: (id: string) => i('aufgabe:loeschen', id),
  aufgabeOrdner: (id: string) => i('aufgabe:ordner', id),
  befehl: (befehl: string, bestaetigt: boolean) => i<BefehlsErgebnis & { grund?: string }>('terminal:ausfuehren', befehl, bestaetigt),
  befehlStopp: () => i('terminal:stopp'),
  sqlTesten: (sql: string, datei?: string, db?: string, bestaetigt?: boolean) => i<SqlErgebnis>('sql:testen', sql, datei, db, bestaetigt),
  datenbanken: () => i<string[]>('sql:datenbanken'),
  sqlEcht: (sql: string, db: string) => i<{ ok: boolean; nachricht: string; sicherung?: string }>('sql:echt', sql, db),
  versionen: () => i<Version[]>('versionen'),
  sichern: (nachricht: string) => i<string | null>('sichern', nachricht),
  settings: () => i<Settings>('settings:get'),
  settingsSetzen: (s: Partial<Settings>) => i<Settings>('settings:set', s),
  schluessel: (id: string, key: string | null) => i<Settings>('secrets:set', id, key),
  modelle: (id: string) => i<string[]>('modelle:liste', id),
  modellTesten: (id: string) => i<string>('modelle:testen', id),
  modellLaden: (model: string) => i<boolean>('ollama:laden', model),
  gitDa: () => i<boolean>('system:git'),
  extern: (url: string) => i('extern:oeffnen', url),
  logOeffnen: () => i('log:oeffnen'),
  on: (fn: (e: { typ: string; daten: any }) => void) => b().on('ereignis', fn),
};
