import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { leseBefehle, leseEditBloecke, leseMerken, wendeBlockAn } from '../src/core/assistant';
import { PathGuard } from '../src/core/guard';
import { regelHinweise } from '../src/core/lang/hints';
import { luaGlobale, symbole, syntaxFehler } from '../src/core/lang/parse';
import { sqlSyntax, sqlTesten } from '../src/core/lang/sql';
import { zaehleErgebnis } from '../src/core/lang/tests';
import { waehleModell } from '../src/core/llm/router';
import { kritischerBefehl, kritischesSql } from '../src/core/safety';
import { spracheVonDatei } from '../src/core/shared';
import { fehltHinweis, projektAnlegen, projekteAuflisten, projektZuDatei, startDatei, startPlan } from '../src/core/starten';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cp-'));

describe('Sicherheit', () => {
  it('erkennt kritische Befehle', () => {
    expect(kritischerBefehl('rm -rf build')).toBeTruthy();
    expect(kritischerBefehl('git push --force')).toBeTruthy();
    expect(kritischerBefehl('Remove-Item -Recurse x')).toBeTruthy();
    expect(kritischerBefehl('python -m pytest')).toBeNull();
  });
  it('erkennt kritisches SQL, ignoriert Texte', () => {
    expect(kritischesSql('DROP TABLE kunden;').length).toBe(1);
    expect(kritischesSql('DELETE FROM t').length).toBe(1);
    expect(kritischesSql("SELECT 'drop table x' FROM t WHERE id = 1")).toEqual([]);
  });
  it('Pfadschutz blockt Ausbruch', () => {
    const g = new PathGuard(tmp());
    expect(() => g.resolve('../geheim.txt')).toThrow();
    expect(g.resolve('src/a.py').startsWith(g.root)).toBe(true);
    fs.symlinkSync(path.join(os.tmpdir(), `fehlt-${Date.now()}`), path.join(g.root, 'link.txt'));
    expect(() => g.resolve('link.txt')).toThrow();
  });
  it('Sprache aus Endung', () => {
    expect(spracheVonDatei('a/B.java')).toBe('java');
    expect(spracheVonDatei('x.py')).toBe('python');
    expect(spracheVonDatei('x.lua')).toBe('lua');
    expect(spracheVonDatei('x.sql')).toBe('sql');
  });
});

describe('Sprachprüfung', () => {
  it('Syntaxfehler in Python, Java, Lua', async () => {
    expect((await syntaxFehler('def f(:\n  pass\n', 'python')).length).toBeGreaterThan(0);
    expect(await syntaxFehler('def f(x):\n    return x\n', 'python')).toEqual([]);
    expect((await syntaxFehler('class A { void f() { int x = ; } }', 'java')).length).toBeGreaterThan(0);
    expect((await syntaxFehler('function f() return 1', 'lua')).length).toBeGreaterThan(0);
    expect(await syntaxFehler('local function f() return 1 end', 'lua')).toEqual([]);
  });
  it('SQL-Syntax', async () => {
    expect((await sqlSyntax('SELEC * FROM t;')).length).toBeGreaterThan(0);
    expect(await sqlSyntax('CREATE TABLE t (id INTEGER); SELECT * FROM t;')).toEqual([]);
  });
  it('Randhinweise: SQL-Injection und doppelte Funktionen', async () => {
    const py = 'def a(db, k):\n    db.execute(f"SELECT * FROM t WHERE k = \'{k}\'")\n\ndef b(x):\n    y = x + 1\n    z = y * 2\n    return z\n\ndef c(x):\n    y = x + 1\n    z = y * 2\n    return z\n';
    const b = await regelHinweise(py, 'python', { fremdeFunktionen: new Map([['berechne_rabatt', 'src/preise.py']]), eigeneFunktionen: [{ name: 'berechne_rabatt', zeile: 4 }] });
    expect(b.some((x) => /Injection/i.test(x.nachricht))).toBe(true);
    expect(b.some((x) => x.regel === 'doppelt' && /preise\.py/.test(x.nachricht))).toBe(true);
  });
  it('Lua: Symbole und versehentliche Globale', async () => {
    const lua = 'local M = {}\nfunction M.rechne(a)\n  summe = a + 1\n  local x = 2\n  for i = 1, 3 do x = x + i end\n  return summe\nend\nlocal function hilfe() return 1 end\nreturn M\n';
    expect(await syntaxFehler(lua, 'lua')).toEqual([]);
    expect((await symbole(lua, 'lua')).map((s) => s.name)).toEqual(['rechne', 'hilfe']);
    expect((await luaGlobale(lua)).map((g) => g.name)).toEqual(['summe']);
  });
});

describe('SQL-Test-Kopie', () => {
  it('führt auf Kopie aus, echte DB bleibt unberührt, DROP braucht Bestätigung', async () => {
    const root = tmp();
    fs.writeFileSync(path.join(root, 'schema.sql'), "CREATE TABLE k (id INTEGER PRIMARY KEY, n TEXT); INSERT INTO k (n) VALUES ('a'),('b');");
    const r = await sqlTesten(root, 'SELECT count(*) AS anzahl FROM k;');
    expect(r.ok).toBe(true);
    expect(r.ergebnisse[0].zeilen[0][0]).toBe(2);
    const d = await sqlTesten(root, 'DROP TABLE k;');
    expect(d.ok).toBe(false);
    expect(d.kritisch.length).toBe(1);
  });
});

describe('Assistent-Antworten', () => {
  const antwort = 'Hier:\nDATEI: src/a.py\n<<<<<<< ALT\nx = 1\n=======\nx = 2\n>>>>>>> NEU\n```bash\npython -m pytest\n```\nMERKEN: Wir nutzen pytest\n';
  it('liest Edit-Blöcke, Befehle und Merk-Notizen', () => {
    expect(leseEditBloecke(antwort)).toEqual([{ datei: 'src/a.py', alt: 'x = 1', neu: 'x = 2' }]);
    expect(leseBefehle(antwort)).toContain('python -m pytest');
    expect(leseMerken(antwort)).toEqual(['Wir nutzen pytest']);
  });
  it('wendet Blöcke tolerant gegenüber Einrückung an', () => {
    expect(wendeBlockAn('a\nx = 1\nb\n', 'x = 1', 'x = 2')).toBe('a\nx = 2\nb\n');
    expect(wendeBlockAn('a\n', 'gibt es nicht', 'y')).toBeNull();
  });
});

describe('Sonstiges', () => {
  it('zählt Testergebnisse', () => {
    expect(zaehleErgebnis('==== 3 passed, 1 failed in 0.1s ====')).toEqual({ bestanden: 3, fehlgeschlagen: 1 });
  });
  it('wählt bevorzugtes lokales Modell', () => {
    expect(waehleModell(['qwen3:4b', 'qwen2.5-coder:7b'], ['qwen2.5-coder:7b', 'qwen3:4b'])).toBe('qwen2.5-coder:7b');
    expect(waehleModell(['llama3'], ['llama3:latest'])).toBe('llama3:latest');
  });
});

describe('Starten und Projekte', () => {
  it('wählt den passenden Startbefehl', () => {
    expect(startPlan('src/main.py', 'win32')).toEqual({ art: 'befehl', datei: 'src/main.py', befehl: 'python -u "src\\main.py"' });
    expect(startPlan('main.py', 'linux')).toMatchObject({ befehl: 'python3 -u "main.py"' });
    expect(startPlan('Main.java', 'win32')).toMatchObject({ befehl: 'java "Main.java"' });
    expect(startPlan('a.lua', 'linux')).toMatchObject({ befehl: 'lua "a.lua"' });
    expect(startPlan('schema.sql')).toEqual({ art: 'sql', datei: 'schema.sql' });
    expect(startPlan('Schema [lokal].sql')).toEqual({ art: 'sql', datei: 'Schema [lokal].sql' });
    expect(() => startPlan('notizen.md')).toThrow();
    expect(() => startPlan('a" & del x.py')).toThrow();
    expect(() => startPlan('$(touch x).py', 'linux')).toThrow();
    expect(() => startPlan('`id`.py', 'linux')).toThrow();
    expect(startPlan('U\u0308bung.py', 'linux')).toMatchObject({ art: 'befehl' });
    expect(startPlan('Übung (1)/mein-spiel_2.py', 'linux')).toMatchObject({ befehl: 'python3 -u "Übung (1)/mein-spiel_2.py"' });
  });

  it('findet die Startdatei', () => {
    expect(startDatei('lib/x.py', ['main.py', 'lib/x.py'])).toBe('lib/x.py');
    expect(startDatei('README.md', ['README.md', 'main.py'])).toBe('main.py');
    expect(startDatei(undefined, ['tool/skript.lua'])).toBe('tool/skript.lua');
    expect(startDatei(undefined, ['a.py', 'b.py'])).toBeUndefined();
  });

  it('gibt Installationshinweise', () => {
    expect(fehltHinweis('python -u "main.py"', 9009)).toContain('winget install Python.Python.3.12');
    expect(fehltHinweis('python -u "main.py"', 1)).toBeNull();
  });

  it('legt Projekte an und listet sie', () => {
    const ordner = tmp();
    const r = projektAnlegen(ordner, ' Rechner ', 'java');
    expect(r.datei).toBe('Main.java');
    expect(fs.readFileSync(path.join(r.root, 'Main.java'), 'utf8')).toContain('class Main');
    expect(() => projektAnlegen(ordner, 'Rechner', 'python')).toThrow(/schon/);
    expect(() => projektAnlegen(ordner, '../raus', 'python')).toThrow();
    const alt = tmp();
    const l = projekteAuflisten(ordner, [alt, path.join(ordner, 'gibtsnicht')]);
    expect(l.map((p) => p.root)).toEqual([alt, r.root]);
    expect(projektZuDatei(path.join(r.root, 'src', 'a.py'), [r.root])).toEqual({ root: path.resolve(r.root), rel: 'src/a.py' });
    expect(projektZuDatei(path.join(alt, 'b.py'), [])).toEqual({ root: path.resolve(alt), rel: 'b.py' });
  });
});
