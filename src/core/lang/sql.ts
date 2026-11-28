import { PathGuard } from '../guard';
import fs from 'node:fs';
import path from 'node:path';
import initSqlJs, { Database, SqlJsStatic } from 'sql.js';
import type { Befund, SqlErgebnis } from '../shared';
import { kritischesSql, sqlOhneTexte, teileSql } from '../safety';
import { entpackt } from './parse';

let sqlJs: Promise<SqlJsStatic> | null = null;
export function ladeSqlJs(): Promise<SqlJsStatic> {
  if (!sqlJs) {
    const wasm = entpackt(require.resolve('sql.js/dist/sql-wasm.wasm'));
    sqlJs = initSqlJs({ locateFile: () => wasm });
  }
  return sqlJs;
}

function position(text: string, offset: number): { zeile: number; spalte: number } {
  const before = text.slice(0, offset);
  const lines = before.split('\n');
  return { zeile: lines.length, spalte: lines[lines.length - 1].length + 1 };
}

/** Syntaxprüfung mit SQLite: nur echte Syntaxfehler, fehlende Tabellen sind kein Fehler. */
export async function sqlSyntax(text: string): Promise<Befund[]> {
  const SQL = await ladeSqlJs();
  const db = new SQL.Database();
  const out: Befund[] = [];
  try {
    for (const st of teileSql(text)) {
      try {
        db.prepare(st.text).free();
      } catch (e) {
        const msg = (e as Error).message;
        if (!/syntax error|incomplete input|unrecognized token/i.test(msg)) continue;
        const near = /near "([^"]+)"/.exec(msg)?.[1];
        let off = st.start + (st.text.length - st.text.trimStart().length);
        if (near) {
          const idx = st.text.indexOf(near);
          if (idx >= 0) off = st.start + idx;
        }
        const p = position(text, off);
        const len = near ? near.length : 1;
        out.push({
          zeile: p.zeile,
          spalte: p.spalte,
          endZeile: p.zeile,
          endSpalte: p.spalte + len,
          schwere: 'warnung',
          nachricht: near ? `SQL-Syntaxfehler bei „${near}“ (geprüft mit SQLite).` : 'SQL-Anweisung ist unvollständig (geprüft mit SQLite).',
          quelle: 'sql',
          wichtig: true,
        });
      }
    }
  } finally {
    db.close();
  }
  return out;
}

const IGNORIEREN = new Set(['.git', 'node_modules', 'target', 'build', '.venv', 'venv', '__pycache__', '.gradle', 'dist', '.idea']);

export function findeDateien(root: string, test: (name: string) => boolean, max = 2000): string[] {
  const out: string[] = [];
  const stack = [''];
  while (stack.length && out.length < max) {
    const rel = stack.pop()!;
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!IGNORIEREN.has(e.name) && !e.name.startsWith('.')) stack.push(r);
      } else if (test(e.name)) out.push(r);
    }
  }
  return out.sort();
}

export function datenbankDateien(root: string): string[] {
  return findeDateien(root, (n) => /\.(db|sqlite|sqlite3)$/i.test(n));
}

/** Test-Kopie: echte Datenbankdatei nur in den Speicher laden – das Original wird nie verändert. */
export async function testKopie(root: string, ohneDatei?: string, dbDatei?: string): Promise<{ db: Database; quelle: string }> {
  const SQL = await ladeSqlJs();
  const kandidat = dbDatei ?? datenbankDateien(root)[0];
  if (kandidat && fs.existsSync(path.join(root, kandidat))) {
    return { db: new SQL.Database(fs.readFileSync(new PathGuard(root).resolve(kandidat))), quelle: `Test-Kopie von ${kandidat} (im Speicher, Original bleibt unverändert)` };
  }
  const db = new SQL.Database();
  const genutzt: string[] = [];
  for (const f of findeDateien(root, (n) => n.toLowerCase().endsWith('.sql'))) {
    if (f === ohneDatei) continue;
    let text: string;
    try {
      text = fs.readFileSync(new PathGuard(root).resolve(f), 'utf8');
    } catch {
      continue;
    }
    if (!/\bCREATE\s+TABLE\b/i.test(text)) continue;
    genutzt.push(f);
    for (const st of teileSql(text)) {
      if (kritischesSql(st.text).length) continue;
      try {
        db.run(st.text);
      } catch {
        /* einzelne Anweisungen dürfen scheitern */
      }
    }
  }
  return { db, quelle: genutzt.length ? `Leere Test-Datenbank mit Tabellen aus ${genutzt.join(', ')}` : 'Leere Test-Datenbank' };
}

function istAbfrage(s: string): boolean {
  return /^\s*(SELECT|WITH|PRAGMA|EXPLAIN|VALUES)\b/i.test(sqlOhneTexte(s));
}

function indexTipps(anweisung: string, schritte: string[]): string[] {
  const tipps: string[] = [];
  const bereinigt = sqlOhneTexte(anweisung);
  const where = /\bWHERE\b([\s\S]*?)(\bGROUP\b|\bORDER\b|\bLIMIT\b|;|$)/i.exec(bereinigt)?.[1] ?? '';
  const spalten = [...where.matchAll(/(?:(\w+)\.)?(\w+)\s*(=|<|>|<=|>=|\bLIKE\b|\bIN\b|\bBETWEEN\b)/gi)].map((m) => m[2]);
  for (const s of schritte) {
    const m = /^SCAN (?:TABLE )?(\w+)(?! USING (COVERING )?INDEX)/.exec(s);
    if (m && !/USING (COVERING )?INDEX/.test(s) && spalten.length) {
      const tabelle = m[1];
      tipps.push(`„${tabelle}“ wird komplett durchsucht. Ein Index hilft: CREATE INDEX idx_${tabelle}_${spalten[0]} ON ${tabelle}(${spalten[0]});`);
    }
  }
  if (/\bSELECT\s+\*/i.test(bereinigt)) tipps.push('SELECT * lädt alle Spalten – nenne nur die Spalten, die du brauchst.');
  if (/\bLIKE\s+''/i.test(bereinigt) && /LIKE\s+'%/i.test(anweisung)) tipps.push('LIKE mit führendem % kann keinen Index nutzen.');
  return tipps;
}

export interface SqlOptionen {
  datei?: string;
  dbDatei?: string;
  bestaetigt?: boolean;
}

/** SQL auf der Test-Kopie ausführen, inklusive Abfrageplan (EXPLAIN QUERY PLAN). */
export async function sqlTesten(root: string, sql: string, opt: SqlOptionen = {}): Promise<SqlErgebnis> {
  const kritisch = kritischesSql(sql);
  const { db, quelle } = await testKopie(root, opt.datei, opt.dbDatei);
  const erg: SqlErgebnis = { ok: true, quelle, ergebnisse: [], plan: [], geaenderteZeilen: 0, kritisch };
  try {
    if (kritisch.length && !opt.bestaetigt) {
      erg.ok = false;
      erg.fehler = `Enthält kritische Anweisungen (${kritisch.join(', ')}). Bitte ausdrücklich bestätigen – auch auf der Test-Kopie.`;
      return erg;
    }
    for (const st of teileSql(sql)) {
      const text = st.text.trim();
      if (/^\s*(SELECT|WITH|UPDATE|DELETE|INSERT)\b/i.test(sqlOhneTexte(text))) {
        try {
          const plan = db.exec(`EXPLAIN QUERY PLAN ${text}`);
          const schritte = plan[0]?.values.map((r) => String(r[r.length - 1])) ?? [];
          erg.plan.push({ anweisung: kurz(text), schritte, tipps: indexTipps(text, schritte) });
        } catch {
          /* Plan nicht möglich, Fehler kommt gleich bei der Ausführung */
        }
      }
      try {
        if (istAbfrage(text)) {
          const res = db.exec(text);
          for (const r of res) erg.ergebnisse.push({ spalten: r.columns, zeilen: r.values.slice(0, 200), anweisung: kurz(text) });
          if (!res.length) erg.ergebnisse.push({ spalten: [], zeilen: [], anweisung: kurz(text) });
        } else {
          db.run(text);
          erg.geaenderteZeilen += db.getRowsModified();
        }
      } catch (e) {
        erg.ok = false;
        erg.fehler = `${kurz(text)}\n→ ${(e as Error).message}`;
        break;
      }
    }
    return erg;
  } finally {
    db.close();
  }
}

/** Erst nach Test und Bestätigung: auf die echte SQLite-Datei anwenden (mit Sicherungskopie). */
export async function sqlAufEchteDatenbank(root: string, dbDatei: string, sql: string): Promise<{ ok: boolean; nachricht: string; sicherung?: string }> {
  const SQL = await ladeSqlJs();
  const abs = path.join(root, dbDatei);
  if (!fs.existsSync(abs)) return { ok: false, nachricht: `${dbDatei} gibt es nicht.` };
  const test = await sqlTesten(root, sql, { dbDatei, bestaetigt: true });
  if (!test.ok) return { ok: false, nachricht: `Test auf der Kopie fehlgeschlagen – nichts geändert.\n${test.fehler ?? ''}` };
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const sicherung = `${abs}.sicherung-${stamp}`;
  fs.copyFileSync(abs, sicherung);
  const db = new SQL.Database(fs.readFileSync(abs));
  try {
    db.run(sql);
    fs.writeFileSync(abs, Buffer.from(db.export()));
    return { ok: true, nachricht: `Auf ${dbDatei} angewendet. Sicherung: ${path.basename(sicherung)}`, sicherung };
  } catch (e) {
    return { ok: false, nachricht: `Fehler – Datenbank unverändert: ${(e as Error).message}` };
  } finally {
    db.close();
  }
}

function kurz(s: string): string {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > 120 ? `${t.slice(0, 117)}…` : t;
}
