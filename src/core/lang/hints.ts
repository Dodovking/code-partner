import type { Befund, Sprache } from '../shared';
import { luaGlobale } from './parse';

export interface RegelKontext {
  /** Funktionsname → Datei, in der sie schon existiert (andere Dateien des Projekts). */
  fremdeFunktionen?: Map<string, string>;
  /** Funktionen der aktuellen Datei mit Zeile. */
  eigeneFunktionen?: { name: string; zeile: number }[];
}

function zeilenBefund(zeile: number, text: string, von: number, bis: number, schwere: Befund['schwere'], nachricht: string, regel: string, extra: Partial<Befund> = {}): Befund {
  return { zeile, spalte: von + 1, endZeile: zeile, endSpalte: Math.max(bis + 1, von + 2), schwere, nachricht, quelle: 'regel', regel, ...extra };
}

const einr = (l: string) => l.length - l.trimStart().length;

/** Steht die Zeile (Python) innerhalb eines try-Blocks? */
function pythonImTry(lines: string[], i: number): boolean {
  let level = einr(lines[i]);
  for (let j = i - 1; j >= 0; j--) {
    const l = lines[j];
    if (!l.trim() || l.trim().startsWith('#')) continue;
    const e = einr(l);
    if (e < level) {
      if (/^\s*try\s*:/.test(l)) return true;
      if (/^\s*(def|class|async def)\b/.test(l)) return false;
      level = e;
    }
  }
  return false;
}

/** Steht die Zeile (Java/Lua) in einem try-Block bzw. pcall? Grobe Prüfung über Klammern. */
function javaImTry(lines: string[], i: number): boolean {
  let tiefe = 0;
  for (let j = i; j >= 0; j--) {
    const l = j === i ? '' : lines[j];
    for (let k = l.length - 1; k >= 0; k--) {
      if (l[k] === '}') tiefe++;
      else if (l[k] === '{') {
        if (tiefe === 0) {
          if (/\btry\s*(\([^)]*\))?\s*\{\s*$/.test(l.slice(0, k + 1))) return true;
          if (/\b(void|public|private|protected|static)\b.*\)\s*(throws\s+[\w.,\s]+)?\{\s*$/.test(l.slice(0, k + 1))) return false;
        } else tiefe--;
      }
    }
  }
  return false;
}

function pythonPlatzhalter(text: string): string {
  return /\b(psycopg2?|pymysql|mysql\.connector|MySQLdb)\b/.test(text) ? '%s' : '?';
}

/** f-String in execute(...) → parametrisierte Abfrage. */
export function parametrisiere(zeile: string, platzhalter = '?'): string | null {
  const m = /(\.execute(?:many)?\()\s*f(["'])(.*)\2\s*\)/.exec(zeile);
  if (!m) return null;
  const werte: string[] = [];
  const sql = m[3].replace(/(['"]?)\{([^{}]+)\}\1/g, (_all, _q, expr) => {
    werte.push(String(expr).trim());
    return platzhalter;
  });
  if (!werte.length) return null;
  const tupel = werte.length === 1 ? `(${werte[0]},)` : `(${werte.join(', ')})`;
  return zeile.slice(0, m.index) + `${m[1]}"${sql}", ${tupel})` + zeile.slice(m.index + m[0].length);
}

function pythonRegeln(text: string, lines: string[]): Befund[] {
  const out: Befund[] = [];
  const ph = pythonPlatzhalter(text);
  lines.forEach((l, i) => {
    const z = i + 1;
    const code = l.replace(/#.*$/, '');
    let m: RegExpExecArray | null;
    if ((m = /\.execute(?:many)?\(\s*f["']/.exec(code))) {
      const fix = parametrisiere(l, ph);
      out.push(zeilenBefund(z, l, einr(l), l.length, 'warnung', 'SQL wird per f-String zusammengebaut – anfällig für SQL-Injection. Nutze eine parametrisierte Abfrage.', 'py-sql-injection', { wichtig: true, ersatz: fix ?? undefined, spalte: 1 + einr(l) }));
    } else if ((m = /\.execute(?:many)?\(\s*["'][^"']*["']\s*(\+|%\s*[(\w]|\.format\()/.exec(code))) {
      out.push(zeilenBefund(z, l, m.index, l.length, 'warnung', 'SQL wird mit + / % / format() zusammengebaut – anfällig für SQL-Injection. Übergib die Werte als Parameter.', 'py-sql-injection', { wichtig: true }));
    }
    if (/\bexecute\(\s*f?["']\s*SELECT\s+\*/i.test(code)) out.push(zeilenBefund(z, l, code.search(/SELECT/i), code.search(/SELECT/i) + 8, 'hinweis', 'SELECT * lädt alle Spalten – nenne nur die benötigten.', 'sql-select-star'));
    if ((m = /^\s*except\s*:/.exec(code))) out.push(zeilenBefund(z, l, einr(l), l.trimEnd().length, 'warnung', 'Ein leeres „except:“ fängt auch Abbrüche (Strg+C) ab. Besser: except Exception as e:', 'py-bare-except'));
    if ((m = /\bdef\s+\w+\s*\([^)]*=\s*(\[\]|\{\}|set\(\))/.exec(code))) out.push(zeilenBefund(z, l, m.index, m.index + m[0].length, 'warnung', 'Veränderbarer Standardwert ([] oder {}) wird zwischen Aufrufen geteilt. Nutze None und erzeuge die Liste in der Funktion.', 'py-mutable-default'));
    if ((m = /(==|!=)\s*None\b/.exec(code))) out.push(zeilenBefund(z, l, m.index, m.index + m[0].length, 'hinweis', `Vergleiche mit None per „${m[1] === '==' ? 'is' : 'is not'} None“ (PEP 8).`, 'py-none-compare', { ersatz: undefined }));
    if ((m = /\bfor\s+(\w+)\s+in\s+range\(\s*len\((\w+)\)\s*\)/.exec(code))) out.push(zeilenBefund(z, l, m.index, m.index + m[0].length, 'hinweis', `Pythonischer: „for ${m[1]}, wert in enumerate(${m[2]}):“ oder direkt „for wert in ${m[2]}:“.`, 'py-range-len'));
    if ((m = /\bdef\s+([a-z]+[A-Z]\w*)\s*\(/.exec(code))) out.push(zeilenBefund(z, l, m.index + 4, m.index + 4 + m[1].length, 'hinweis', `PEP 8: Funktionsnamen in snake_case, z. B. „${m[1].replace(/([A-Z])/g, '_$1').toLowerCase()}“.`, 'py-naming'));
    if ((m = /(?<![\w.])open\(/.exec(code)) && !/^\s*with\b/.test(code) && !/^\s*(def|#)/.test(code)) out.push(zeilenBefund(z, l, m.index, m.index + 5, 'hinweis', 'Datei mit „with open(...) as f:“ öffnen – dann wird sie sicher wieder geschlossen.', 'py-open-with'));
    if ((m = /\b(requests\.(get|post|put|delete)|urlopen|json\.loads?|int\(input\(|float\(input\()/.exec(code)) && !pythonImTry(lines, i)) {
      out.push(zeilenBefund(z, l, m.index, m.index + m[1].length, 'hinweis', 'Hier fehlt eine Fehlerbehandlung (try/except) – dieser Aufruf kann scheitern.', 'fehlerbehandlung'));
    }
    if (/^\s*import\s+\*|from\s+\S+\s+import\s+\*/.test(code)) out.push(zeilenBefund(z, l, einr(l), l.trimEnd().length, 'hinweis', 'Stern-Import verschleiert, woher Namen kommen. Importiere gezielt.', 'py-star-import'));
  });
  // Liste per Schleife aufbauen → List Comprehension
  for (let i = 0; i + 2 < lines.length; i++) {
    const a = /^(\s*)(\w+)\s*=\s*\[\]\s*$/.exec(lines[i]);
    const b = a && /^(\s*)for\s+(.+)\s+in\s+(.+):\s*$/.exec(lines[i + 1]);
    const c = b && new RegExp(`^\\s*${a![2]}\\.append\\((.+)\\)\\s*$`).exec(lines[i + 2]);
    const danach = lines[i + 3];
    if (a && b && c && b[1] === a[1] && (danach === undefined || einr(danach) <= einr(lines[i + 1]) || !danach.trim())) {
      out.push(zeilenBefund(i + 1, lines[i], einr(lines[i]), lines[i].length, 'hinweis', `Kürzer als List Comprehension: ${a[2]} = [${c[1]} for ${b[2]} in ${b[3]}]`, 'py-comprehension'));
    }
  }
  return out;
}

function javaRegeln(lines: string[]): Befund[] {
  const out: Befund[] = [];
  lines.forEach((l, i) => {
    const z = i + 1;
    const code = l.replace(/\/\/.*$/, '');
    let m: RegExpExecArray | null;
    if ((m = /\bcatch\s*\([^)]*\)\s*\{\s*\}/.exec(code)) || (/\bcatch\s*\([^)]*\)\s*\{\s*$/.test(code) && /^\s*\}/.test(lines[i + 1] ?? ''))) {
      out.push(zeilenBefund(z, l, einr(l), l.trimEnd().length, 'warnung', 'Leerer catch-Block verschluckt Fehler. Mindestens protokollieren oder weiterwerfen.', 'java-empty-catch'));
    }
    if ((m = /("[^"]*"\s*==|==\s*"[^"]*")/.exec(code))) out.push(zeilenBefund(z, l, m.index, m.index + m[0].length, 'warnung', 'Strings mit .equals() vergleichen, nicht mit == (vergleicht nur die Referenz).', 'java-string-eq', { wichtig: true }));
    if ((m = /\b(executeQuery|executeUpdate|execute|prepareStatement)\(\s*"[^"]*"\s*\+/.exec(code))) out.push(zeilenBefund(z, l, m.index, l.trimEnd().length, 'warnung', 'SQL wird per + zusammengesetzt – anfällig für SQL-Injection. Nutze PreparedStatement mit ? und setString/setInt.', 'java-sql-injection', { wichtig: true }));
    if ((m = /\bfor\s*\(\s*int\s+(\w+)\s*=\s*0\s*;\s*\1\s*<\s*(\w+)\.size\(\)\s*;/.exec(code))) out.push(zeilenBefund(z, l, m.index, m.index + m[0].length, 'hinweis', `Einfacher: for (var element : ${m[2]}) { … } oder ${m[2]}.stream()…`, 'java-index-loop'));
    if ((m = /\bnew\s+(Vector|Hashtable|Stack)\s*[<(]/.exec(code))) out.push(zeilenBefund(z, l, m.index, m.index + m[0].length - 1, 'hinweis', `${m[1]} ist veraltet – nutze ${m[1] === 'Vector' ? 'ArrayList' : m[1] === 'Hashtable' ? 'HashMap' : 'ArrayDeque'}.`, 'java-legacy-collection'));
    if ((m = /\b(List|Map|Set|ArrayList|HashMap)\s+\w+\s*=\s*new\s+\w+\(\)/.exec(code))) out.push(zeilenBefund(z, l, m.index, m.index + m[0].length, 'hinweis', 'Raw Type ohne Typparameter – z. B. List<String> liste = new ArrayList<>();', 'java-raw-type'));
    if ((m = /\b(Integer\.parseInt|Long\.parseLong|Double\.parseDouble)\(/.exec(code)) && !javaImTry(lines, i)) out.push(zeilenBefund(z, l, m.index, m.index + m[1].length, 'hinweis', 'Hier fehlt eine Fehlerbehandlung: parseInt wirft NumberFormatException bei ungültiger Eingabe.', 'fehlerbehandlung'));
    if ((m = /\.printStackTrace\(\)/.exec(code))) out.push(zeilenBefund(z, l, m.index, m.index + m[0].length, 'hinweis', 'printStackTrace() geht leicht unter – besser einen Logger nutzen.', 'java-printstacktrace'));
    if ((m = /\bSystem\.exit\(/.exec(code))) out.push(zeilenBefund(z, l, m.index, m.index + 11, 'hinweis', 'System.exit beendet die ganze JVM – in Bibliotheken lieber eine Exception werfen.', 'java-exit'));
    if ((m = /\breturn\s+null\s*;/.exec(code))) out.push(zeilenBefund(z, l, m.index, m.index + m[0].length, 'hinweis', 'Statt null zurückzugeben: Optional<…> oder eine leere Collection – das schützt vor NullPointerException.', 'java-null'));
  });
  return out;
}

async function luaRegeln(text: string, lines: string[]): Promise<Befund[]> {
  const out: Befund[] = [];
  let inLoop = 0;
  lines.forEach((l, i) => {
    const z = i + 1;
    const code = l.replace(/--.*$/, '');
    let m: RegExpExecArray | null;
    if ((m = /\[\s*0\s*\]/.exec(code))) out.push(zeilenBefund(z, l, m.index, m.index + m[0].length, 'warnung', 'In Lua beginnen Tabellen-Indizes bei 1, nicht bei 0.', 'lua-index0', { wichtig: true }));
    if ((m = /\bfor\s+\w+\s*=\s*0\s*,\s*#/.exec(code))) out.push(zeilenBefund(z, l, m.index, m.index + m[0].length, 'warnung', 'Schleife startet bei 0 – Lua-Tabellen beginnen bei 1 (for i = 1, #t).', 'lua-index0', { wichtig: true }));
    if (/\b(for|while)\b.*\bdo\b/.test(code) || /\brepeat\b/.test(code)) inLoop++;
    if ((m = /^\s*(\w+)\s*=\s*\1\s*\.\./.exec(code)) && inLoop > 0) out.push(zeilenBefund(z, l, einr(l), l.trimEnd().length, 'hinweis', 'Strings in einer Schleife mit .. aneinanderhängen ist langsam – sammle in einer Tabelle und nutze table.concat.', 'lua-concat-loop'));
    if (/^\s*end\b/.test(code) && inLoop > 0) inLoop--;
    if ((m = /\blocal\s+(\w+)\s*=\s*io\.open\(/.exec(code))) {
      const naechste = lines.slice(i + 1, i + 4).join('\n');
      if (!new RegExp(`(if\\s+not\\s+${m[1]}|assert\\(|if\\s+${m[1]}\\b|${m[1]}\\s*==\\s*nil)`).test(naechste) && !/\bassert\(/.test(code)) {
        out.push(zeilenBefund(z, l, m.index, m.index + m[0].length, 'hinweis', 'Hier fehlt eine Fehlerbehandlung: io.open gibt nil zurück, wenn die Datei fehlt (z. B. „if not f then … end“).', 'fehlerbehandlung'));
      }
    }
    if ((m = /!=/.exec(code))) out.push(zeilenBefund(z, l, m.index, m.index + 2, 'fehler', 'In Lua heißt „ungleich“ ~= statt !=.', 'lua-neq', { wichtig: true, ersatz: '~=' }));
  });
  for (const g of await luaGlobale(text)) {
    out.push({ zeile: g.zeile, spalte: g.spalte, endZeile: g.zeile, endSpalte: g.spalte + g.name.length, schwere: 'hinweis', nachricht: `„${g.name}“ ist global. Mit „local ${g.name}“ bleibt die Variable lokal und schneller.`, quelle: 'regel', regel: 'lua-global' });
  }
  return out;
}

function sqlRegeln(lines: string[]): Befund[] {
  const out: Befund[] = [];
  let imKommentar = false;
  lines.forEach((l, i) => {
    const z = i + 1;
    let code = l.replace(/--.*$/, '').replace(/'(?:[^']|'')*'/g, (s) => ' '.repeat(s.length));
    if (imKommentar) {
      if (code.includes('*/')) imKommentar = false;
      return;
    }
    if (code.includes('/*') && !code.includes('*/')) imKommentar = true;
    let m: RegExpExecArray | null;
    if ((m = /\bSELECT\s+\*/i.exec(code))) out.push(zeilenBefund(z, l, m.index, m.index + m[0].length, 'hinweis', 'SELECT * vermeiden – nenne die benötigten Spalten (schneller, stabiler bei Tabellenänderungen).', 'sql-select-star'));
    if ((m = /\bDROP\s+(TABLE|DATABASE|SCHEMA)\b/i.exec(code))) out.push(zeilenBefund(z, l, m.index, m.index + m[0].length, 'warnung', 'DROP löscht unwiderruflich. Wird beim Ausführen immer bestätigt – sicherer: DROP TABLE IF EXISTS in Migrationen, vorher Sicherung.', 'sql-drop', { wichtig: true }));
    if ((m = /\bDELETE\s+FROM\s+\w+\s*;?\s*$/i.exec(code)) && !/\bWHERE\b/i.test(lines[i + 1] ?? '')) out.push(zeilenBefund(z, l, m.index, m.index + m[0].length, 'warnung', 'DELETE ohne WHERE löscht alle Zeilen.', 'sql-delete-all', { wichtig: true }));
    if ((m = /\bUPDATE\s+\w+\s+SET\b[^;]*;\s*$/i.exec(code)) && !/\bWHERE\b/i.test(code)) out.push(zeilenBefund(z, l, m.index, code.trimEnd().length, 'warnung', 'UPDATE ohne WHERE ändert alle Zeilen.', 'sql-update-all', { wichtig: true }));
    if ((m = /\bFROM\s+\w+(\s+\w+)?\s*,\s*\w+/i.exec(code))) out.push(zeilenBefund(z, l, m.index, m.index + m[0].length, 'hinweis', 'Komma-Join: besser ausdrücklich „JOIN … ON …“ schreiben – sonst entsteht leicht ein Kreuzprodukt.', 'sql-comma-join'));
    if ((m = /\bLIKE\s+'%/i.exec(l))) out.push(zeilenBefund(z, l, m.index, m.index + m[0].length, 'hinweis', "LIKE '%…' am Anfang kann keinen Index nutzen und durchsucht die ganze Tabelle.", 'sql-like'));
    if ((m = /\bWHERE\s+(LOWER|UPPER|DATE|YEAR|SUBSTR|TRIM)\s*\(/i.exec(code))) out.push(zeilenBefund(z, l, m.index, m.index + m[0].length, 'hinweis', 'Funktion auf der Spalte im WHERE verhindert die Index-Nutzung.', 'sql-fn-where'));
    if ((m = /\bJOIN\s+\w+(\s+\w+)?\s*(WHERE|JOIN|;|$)/i.exec(code)) && !/\bON\b|\bUSING\b/i.test(code) && !/^\s*(ON|USING)\b/i.test(lines[i + 1] ?? '')) out.push(zeilenBefund(z, l, m.index, m.index + m[0].length, 'warnung', 'JOIN ohne ON-Bedingung erzeugt ein Kreuzprodukt.', 'sql-join-on'));
    if ((m = /\bORDER\s+BY\s+RAND(OM)?\(\)/i.exec(code))) out.push(zeilenBefund(z, l, m.index, m.index + m[0].length, 'hinweis', 'ORDER BY RANDOM() sortiert die ganze Tabelle – bei großen Tabellen langsam.', 'sql-random'));
  });
  return out;
}

function doppelteFunktionen(sprache: Sprache, ctx: RegelKontext): Befund[] {
  const out: Befund[] = [];
  if (!ctx.fremdeFunktionen || !ctx.eigeneFunktionen) return out;
  const trivial = new Set(['main', '__init__', 'init', 'toString', 'equals', 'hashCode', 'setUp', 'tearDown', 'run', 'update', 'draw', 'load', 'new', 'get', 'set', '__str__', '__repr__']);
  for (const f of ctx.eigeneFunktionen) {
    const datei = ctx.fremdeFunktionen.get(f.name);
    if (datei && !trivial.has(f.name) && !/^test/i.test(f.name) && !/^(get|set|is)[A-Z]/.test(f.name)) {
      out.push({ zeile: f.zeile, spalte: 1, endZeile: f.zeile, endSpalte: 200, schwere: 'hinweis', nachricht: `Diese Funktion gibt es schon in ${datei} („${f.name}“). Vielleicht wiederverwenden statt doppelt pflegen?`, quelle: 'regel', regel: 'doppelt' });
    }
  }
  void sprache;
  return out;
}

/** Dezente Hinweise am Rand – je Sprache passende Regeln. */
export async function regelHinweise(text: string, sprache: Sprache, ctx: RegelKontext = {}): Promise<Befund[]> {
  const lines = text.split(/\r?\n/);
  let out: Befund[] = [];
  if (sprache === 'python') out = pythonRegeln(text, lines);
  else if (sprache === 'java') out = javaRegeln(lines);
  else if (sprache === 'lua') out = await luaRegeln(text, lines);
  else if (sprache === 'sql') out = sqlRegeln(lines);
  return [...out, ...doppelteFunktionen(sprache, ctx)];
}
