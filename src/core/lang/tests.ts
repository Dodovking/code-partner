import fs from 'node:fs';
import path from 'node:path';
import { runCommand } from '../proc';
import type { Befund, Sprache, TestErgebnis } from '../shared';
import { findeDateien, sqlTesten } from './sql';

const isWin = process.platform === 'win32';
const vorhanden = new Map<string, Promise<boolean>>();

export function programmDa(cmd: string, cwd: string): Promise<boolean> {
  if (!vorhanden.has(cmd)) {
    vorhanden.set(cmd, runCommand(isWin ? `where ${cmd}` : `command -v ${cmd}`, { cwd, timeoutMs: 10_000 }).then((r) => r.code === 0));
  }
  return vorhanden.get(cmd)!;
}

export async function python(cwd: string): Promise<string> {
  if (isWin) return 'python';
  return (await programmDa('python3', cwd)) ? 'python3' : 'python';
}

export interface TestPlan {
  sprache: Sprache;
  befehl: string | null; // null = eingebaute Prüfung (SQL)
  beschreibung: string;
}

/** Welche Tests/Prüfungen gibt es im Projekt? */
export async function testPlaene(dir: string): Promise<TestPlan[]> {
  const plaene: TestPlan[] = [];
  const dateien = findeDateien(dir, () => true, 4000);
  const hat = (re: RegExp) => dateien.some((d) => re.test(d));
  if (hat(/\.py$/)) {
    if (hat(/(^|\/)(test_[^/]*|[^/]*_test)\.py$/)) plaene.push({ sprache: 'python', befehl: `${await python(dir)} -m pytest -q`, beschreibung: 'pytest' });
    if (await programmDa('ruff', dir)) plaene.push({ sprache: 'python', befehl: 'ruff check .', beschreibung: 'ruff (Linter)' });
    else if (!hat(/(^|\/)(test_[^/]*|[^/]*_test)\.py$/)) plaene.push({ sprache: 'python', befehl: `${await python(dir)} -m compileall -q .`, beschreibung: 'Syntaxprüfung' });
  }
  if (hat(/\.java$/)) {
    if (fs.existsSync(path.join(dir, 'pom.xml'))) plaene.push({ sprache: 'java', befehl: 'mvn -q -B test', beschreibung: 'JUnit über Maven' });
    else if (fs.existsSync(path.join(dir, 'build.gradle')) || fs.existsSync(path.join(dir, 'build.gradle.kts'))) {
      const wrapper = fs.existsSync(path.join(dir, isWin ? 'gradlew.bat' : 'gradlew'));
      plaene.push({ sprache: 'java', befehl: wrapper ? (isWin ? 'gradlew.bat test' : './gradlew test') : 'gradle test', beschreibung: 'JUnit über Gradle' });
    } else if (await programmDa('javac', dir)) {
      const quellen = dateien.filter((d) => d.endsWith('.java') && !/Test\.java$/.test(d));
      if (quellen.length) plaene.push({ sprache: 'java', befehl: `javac -d ${isWin ? '%TEMP%' : '/tmp'}/codepartner-javac ${quellen.map((q) => `"${q}"`).join(' ')}`, beschreibung: 'Kompilieren (javac)' });
    }
  }
  if (hat(/\.lua$/)) {
    if (hat(/_spec\.lua$/)) plaene.push({ sprache: 'lua', befehl: 'busted', beschreibung: 'Busted' });
    if (await programmDa('luacheck', dir)) plaene.push({ sprache: 'lua', befehl: 'luacheck . --no-color', beschreibung: 'luacheck' });
  }
  if (hat(/\.sql$/)) plaene.push({ sprache: 'sql', befehl: null, beschreibung: 'SQL-Testlauf auf Beispieldatenbank' });
  return plaene;
}

export function zaehleErgebnis(ausgabe: string): { bestanden: number; fehlgeschlagen: number } {
  let bestanden = 0;
  let fehlgeschlagen = 0;
  const py = /(?:(\d+) failed)?[ ,]*(\d+) passed|(\d+) failed/.exec(ausgabe.split('\n').reverse().find((l) => /\d+ (passed|failed)/.test(l)) ?? '');
  if (py) {
    bestanden += Number(py[2] ?? 0);
    fehlgeschlagen += Number(py[1] ?? py[3] ?? 0);
    const f = /(\d+) failed/.exec(ausgabe.split('\n').reverse().find((l) => /\d+ (passed|failed)/.test(l)) ?? '');
    if (f) fehlgeschlagen = Number(f[1]);
  }
  const mvn = [...ausgabe.matchAll(/Tests run: (\d+), Failures: (\d+), Errors: (\d+)/g)].pop();
  if (mvn) {
    fehlgeschlagen += Number(mvn[2]) + Number(mvn[3]);
    bestanden += Number(mvn[1]) - Number(mvn[2]) - Number(mvn[3]);
  }
  const bu = /(\d+) success(?:es)? \/ (\d+) failures? \/ (\d+) errors?/.exec(ausgabe);
  if (bu) {
    bestanden += Number(bu[1]);
    fehlgeschlagen += Number(bu[2]) + Number(bu[3]);
  }
  return { bestanden, fehlgeschlagen };
}

/** Neue Tests im Diff zählen (pytest-Funktionen, @Test, busted-it). */
export function neueTestsImDiff(diff: string): number {
  return diff.split('\n').filter((l) => /^\+\s*(def test_|async def test_|@Test\b|it\s*\(\s*["'])/.test(l)).length;
}

async function sqlPruefung(dir: string): Promise<{ ok: boolean; ausgabe: string; bestanden: number; fehlgeschlagen: number }> {
  const dateien = findeDateien(dir, (n) => n.toLowerCase().endsWith('.sql'));
  const zeilen: string[] = [];
  let ok = 0;
  let fehler = 0;
  for (const d of dateien) {
    const text = fs.readFileSync(path.join(dir, d), 'utf8');
    const r = await sqlTesten(dir, text, { datei: d, bestaetigt: true });
    if (r.ok) {
      ok++;
      zeilen.push(`✔ ${d}`);
    } else {
      fehler++;
      zeilen.push(`✘ ${d}: ${r.fehler}`);
    }
  }
  return { ok: fehler === 0, ausgabe: zeilen.join('\n'), bestanden: ok, fehlgeschlagen: fehler };
}

/** Alle passenden Tests ausführen und zusammenfassen. */
export async function testsAusfuehren(dir: string, diff: string, signal?: AbortSignal, onOutput?: (s: string) => void): Promise<TestErgebnis | null> {
  const plaene = await testPlaene(dir);
  if (!plaene.length) return null;
  let ok = true;
  let bestanden = 0;
  let fehlgeschlagen = 0;
  const teile: string[] = [];
  for (const p of plaene) {
    if (p.befehl === null) {
      const r = await sqlPruefung(dir);
      ok &&= r.ok;
      bestanden += r.bestanden;
      fehlgeschlagen += r.fehlgeschlagen;
      teile.push(`## ${p.beschreibung}\n${r.ausgabe}`);
      continue;
    }
    const r = await runCommand(p.befehl, { cwd: dir, timeoutMs: 10 * 60_000, signal, onOutput, env: { PYTHONDONTWRITEBYTECODE: '1' } });
    const zahl = zaehleErgebnis(r.output);
    const nichtInstalliert = /not recognized|nicht als interner|command not found|No module named pytest/i.test(r.output);
    if (nichtInstalliert) {
      teile.push(`## ${p.beschreibung}\n(übersprungen – Werkzeug nicht installiert)\n${r.output.slice(-400)}`);
      continue;
    }
    ok &&= r.code === 0;
    bestanden += zahl.bestanden;
    fehlgeschlagen += zahl.fehlgeschlagen || (r.code !== 0 && !zahl.bestanden ? 1 : 0);
    teile.push(`## ${p.beschreibung} (${p.befehl}) → ${r.code === 0 ? 'OK' : `Fehler (Code ${r.code})`}\n${r.output.slice(-4000)}`);
  }
  return { befehl: plaene.map((p) => p.beschreibung).join(', '), ok, bestanden, fehlgeschlagen, neueTests: neueTestsImDiff(diff), ausgabe: teile.join('\n\n') };
}

/** Optionale externe Linter für eine einzelne Datei (falls installiert). */
export async function linterBefunde(root: string, rel: string, sprache: Sprache): Promise<Befund[]> {
  const out: Befund[] = [];
  if (sprache === 'python' && (await programmDa('ruff', root))) {
    const r = await runCommand(`ruff check --output-format=json --exit-zero "${rel}"`, { cwd: root, timeoutMs: 20_000 });
    try {
      for (const f of JSON.parse(r.output)) {
        out.push({ zeile: f.location.row, spalte: f.location.column, endZeile: f.end_location.row, endSpalte: f.end_location.column, schwere: /^(E9|F8[2-3])/.test(f.code) ? 'fehler' : 'hinweis', nachricht: `${f.code}: ${f.message} (ruff)`, quelle: 'linter' });
      }
    } catch {
      /* keine JSON-Ausgabe */
    }
  }
  if (sprache === 'lua' && (await programmDa('luacheck', root))) {
    const r = await runCommand(`luacheck --formatter plain --codes --ranges --no-color "${rel}"`, { cwd: root, timeoutMs: 20_000 });
    for (const l of r.output.split('\n')) {
      const m = /:(\d+):(\d+)-(\d+): \((\w)(\d+)\) (.*)$/.exec(l);
      if (m) out.push({ zeile: Number(m[1]), spalte: Number(m[2]), endZeile: Number(m[1]), endSpalte: Number(m[3]) + 1, schwere: m[4] === 'E' ? 'fehler' : 'hinweis', nachricht: `${m[6]} (luacheck ${m[4]}${m[5]})`, quelle: 'linter' });
    }
  }
  return out;
}
