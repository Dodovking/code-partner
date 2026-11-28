/** Erkennt Befehle und SQL-Anweisungen, die immer eine ausdrückliche Bestätigung brauchen. */

const KRITISCHE_BEFEHLE: { muster: RegExp; grund: string }[] = [
  { muster: /\brm\s+(-[a-z]*\s+)*-[a-z]*[rf]/i, grund: 'löscht Dateien/Ordner' },
  { muster: /\brm\s+(?!-)/i, grund: 'löscht Dateien' },
  { muster: /\b(rmdir|rd)\s+\/s/i, grund: 'löscht Ordner' },
  { muster: /\bdel\s+/i, grund: 'löscht Dateien' },
  { muster: /\bRemove-Item\b/i, grund: 'löscht Dateien' },
  { muster: /\b(format|diskpart|mkfs)\b/i, grund: 'formatiert Laufwerke' },
  { muster: /\bgit\s+push\b/i, grund: 'lädt Änderungen hoch' },
  { muster: /\bgit\s+reset\s+--hard\b/i, grund: 'verwirft Änderungen' },
  { muster: /\bgit\s+clean\b/i, grund: 'löscht nicht gesicherte Dateien' },
  { muster: /\bgit\s+(checkout|restore)\s+(--\s+)?\.(\s|$)/i, grund: 'verwirft Änderungen' },
  { muster: /\bgit\s+branch\s+-D\b/i, grund: 'löscht einen Branch' },
  { muster: /\b(shutdown|reboot)\b/i, grund: 'fährt den Rechner herunter' },
  { muster: /\b(curl|wget|Invoke-WebRequest|iwr)\b.*\|\s*(sh|bash|iex)/i, grund: 'führt Code aus dem Internet aus' },
  { muster: /\b(pip|pip3|npm|choco|winget|apt|apt-get|luarocks|mvn\s+install)\b.*\b(install|uninstall|remove)\b/i, grund: 'installiert oder entfernt Pakete' },
  { muster: /\breg\s+(add|delete)\b/i, grund: 'ändert die Windows-Registry' },
  { muster: /\b(sqlite3|mysql|psql)\b/i, grund: 'greift direkt auf eine Datenbank zu' },
  { muster: /\bsudo\b/i, grund: 'braucht Administratorrechte' },
];

export function kritischerBefehl(befehl: string): string | null {
  for (const k of KRITISCHE_BEFEHLE) if (k.muster.test(befehl)) return k.grund;
  const sql = kritischesSql(befehl);
  return sql.length ? sql.join(', ') : null;
}

/** Entfernt Kommentare und Zeichenketten, damit nur echte Schlüsselwörter geprüft werden. */
export function sqlOhneTexte(sql: string): string {
  return sql
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/'(?:[^']|'')*'/g, "''")
    .replace(/"(?:[^"]|"")*"/g, '""');
}

export function teileSql(sql: string): { text: string; start: number }[] {
  const out: { text: string; start: number }[] = [];
  let start = 0;
  let i = 0;
  let q: string | null = null;
  while (i < sql.length) {
    const c = sql[i];
    const n = sql[i + 1];
    if (q) {
      if (c === q) q = null;
      i++;
      continue;
    }
    if (c === "'" || c === '"' || c === '`') q = c;
    else if (c === '-' && n === '-') {
      const e = sql.indexOf('\n', i);
      i = e < 0 ? sql.length : e;
      continue;
    } else if (c === '/' && n === '*') {
      const e = sql.indexOf('*/', i + 2);
      i = e < 0 ? sql.length : e + 2;
      continue;
    } else if (c === ';') {
      out.push({ text: sql.slice(start, i + 1), start });
      start = i + 1;
    }
    i++;
  }
  if (sql.slice(start).trim()) out.push({ text: sql.slice(start), start });
  return out.filter((s) => sqlOhneTexte(s.text).replace(/;/g, '').trim());
}

/** Kritische SQL-Anweisungen: Löschen von Tabellen/Daten ohne Einschränkung. */
export function kritischesSql(sql: string): string[] {
  const funde: string[] = [];
  for (const { text } of teileSql(sql)) {
    const s = sqlOhneTexte(text).replace(/\s+/g, ' ').trim();
    if (/\bDROP\s+(TABLE|DATABASE|SCHEMA|VIEW|INDEX)\b/i.test(s)) funde.push(`DROP (${/\bDROP\s+(\w+)/i.exec(s)?.[1].toUpperCase()})`);
    else if (/\bTRUNCATE\b/i.test(s)) funde.push('TRUNCATE');
    else if (/^\s*DELETE\s+FROM\b/i.test(s) && !/\bWHERE\b/i.test(s)) funde.push('DELETE ohne WHERE');
    else if (/^\s*UPDATE\b/i.test(s) && !/\bWHERE\b/i.test(s)) funde.push('UPDATE ohne WHERE');
    else if (/\bALTER\s+TABLE\b.*\bDROP\b/i.test(s)) funde.push('ALTER TABLE … DROP');
  }
  return [...new Set(funde)];
}
