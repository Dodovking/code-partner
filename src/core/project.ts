import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { symbole, Symbol } from './lang/parse';
import { PathGuard } from './guard';
import type { DateiEintrag, Gedaechtnis, StilProfil } from './shared';
import { spracheVonDatei } from './shared';

export const IGNORIERT = new Set(['.git', 'node_modules', 'target', 'build', 'out', '.venv', 'venv', 'env', '__pycache__', '.gradle', 'dist', '.idea', '.vscode', '.pytest_cache', '.ruff_cache', '.mypy_cache', 'bin', 'obj']);
const TEXT_ENDUNGEN = /\.(java|py|pyw|lua|sql|txt|md|json|xml|ya?ml|toml|ini|cfg|gradle|kts|properties|csv|html|css|js|ts|sh|bat|ps1|rockspec)$/i;

export function istTextDatei(name: string): boolean {
  return TEXT_ENDUNGEN.test(name) || /^(Makefile|Dockerfile|\.gitignore|\.luacheckrc|\.busted|README)$/i.test(name);
}

export function projektSchluessel(root: string): string {
  return crypto.createHash('sha1').update(path.resolve(root).toLowerCase()).digest('hex').slice(0, 12);
}

/** Ein geöffnetes Projekt (oder eine Arbeitskopie davon). */
export class Projekt {
  readonly guard: PathGuard;
  private symbolCache = new Map<string, { mtime: number; symbole: Symbol[] }>();

  constructor(readonly root: string) {
    this.guard = new PathGuard(root);
  }

  baum(max = 4000): DateiEintrag[] {
    let anzahl = 0;
    const lesen = (rel: string): DateiEintrag[] => {
      let entries: fs.Dirent[] = [];
      try {
        entries = fs.readdirSync(path.join(this.root, rel), { withFileTypes: true });
      } catch {
        return [];
      }
      entries.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
      const out: DateiEintrag[] = [];
      for (const e of entries) {
        if (anzahl++ > max) break;
        if (IGNORIERT.has(e.name) || (e.name.startsWith('.') && e.name !== '.gitignore' && e.name !== '.luacheckrc')) continue;
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) out.push({ name: e.name, pfad: r, ordner: true, kinder: lesen(r) });
        else out.push({ name: e.name, pfad: r, ordner: false });
      }
      return out;
    };
    return lesen('');
  }

  dateien(max = 3000): string[] {
    const out: string[] = [];
    const flach = (es: DateiEintrag[]) => {
      for (const e of es) {
        if (out.length >= max) return;
        if (e.ordner) flach(e.kinder ?? []);
        else out.push(e.pfad);
      }
    };
    flach(this.baum());
    return out;
  }

  lesen(rel: string): string {
    const abs = this.guard.resolve(rel);
    const st = fs.statSync(abs);
    if (st.size > 2_000_000) throw new Error(`${rel} ist zu groß zum Öffnen (${Math.round(st.size / 1e6)} MB).`);
    const roh = fs.readFileSync(abs);
    if (roh.subarray(0, 8000).includes(0)) throw new Error(`${rel} ist keine Textdatei (z. B. eine Datenbank) und kann nicht im Editor geöffnet werden. Datenbanken prüfst du unten im Reiter „SQL-Test“.`);
    return roh.toString('utf8');
  }

  existiert(rel: string): boolean {
    try {
      return fs.existsSync(this.guard.resolve(rel));
    } catch {
      return false;
    }
  }

  schreiben(rel: string, text: string): void {
    const abs = this.guard.resolve(rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text);
    this.symbolCache.delete(rel);
  }

  loeschen(rel: string): void {
    fs.rmSync(this.guard.resolve(rel), { recursive: true, force: true });
  }

  umbenennen(von: string, nach: string): void {
    const ziel = this.guard.resolve(nach);
    fs.mkdirSync(path.dirname(ziel), { recursive: true });
    fs.renameSync(this.guard.resolve(von), ziel);
  }

  ordnerAnlegen(rel: string): void {
    fs.mkdirSync(this.guard.resolve(rel), { recursive: true });
  }

  suche(begriff: string, max = 80): { datei: string; zeile: number; text: string }[] {
    const out: { datei: string; zeile: number; text: string }[] = [];
    if (!begriff.trim()) return out;
    let re: RegExp;
    try {
      re = new RegExp(begriff, 'i');
    } catch {
      re = new RegExp(begriff.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    }
    for (const d of this.dateien()) {
      if (!istTextDatei(d)) continue;
      let text = '';
      try {
        text = this.lesen(d);
      } catch {
        continue;
      }
      const lines = text.split('\n');
      for (let i = 0; i < lines.length; i++) {
        if (re.test(lines[i])) {
          out.push({ datei: d, zeile: i + 1, text: lines[i].trim().slice(0, 200) });
          if (out.length >= max) return out;
        }
      }
    }
    return out;
  }

  async symbole(rel: string): Promise<Symbol[]> {
    const abs = this.guard.resolve(rel);
    const mtime = fs.statSync(abs).mtimeMs;
    const c = this.symbolCache.get(rel);
    if (c && c.mtime === mtime) return c.symbole;
    const s = await symbole(fs.readFileSync(abs, 'utf8'), spracheVonDatei(rel));
    this.symbolCache.set(rel, { mtime, symbole: s });
    return s;
  }

  /** Alle Funktionen im Projekt: Name → erste Datei. */
  async funktionsIndex(ohne?: string): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    for (const d of this.dateien().filter((f) => spracheVonDatei(f) !== 'andere' && spracheVonDatei(f) !== 'sql').slice(0, 600)) {
      if (d === ohne) continue;
      try {
        for (const s of await this.symbole(d)) if (s.art === 'funktion' && !map.has(s.name)) map.set(s.name, d);
      } catch {
        /* Datei nicht lesbar */
      }
    }
    return map;
  }

  /** Kurzer Überblick: Dateien mit ihren Funktionen/Klassen. */
  async ueberblick(maxZeichen = 6000): Promise<string> {
    const zeilen: string[] = [];
    for (const d of this.dateien()) {
      let syms = '';
      if (spracheVonDatei(d) !== 'andere' && spracheVonDatei(d) !== 'sql') {
        try {
          const s = await this.symbole(d);
          syms = s.length ? `  — ${s.map((x) => (x.art === 'klasse' ? `class ${x.name}` : `${x.name}()`)).slice(0, 15).join(', ')}` : '';
        } catch {
          /* egal */
        }
      }
      zeilen.push(`${d}${syms}`);
      if (zeilen.join('\n').length > maxZeichen) {
        zeilen.push('…');
        break;
      }
    }
    return zeilen.join('\n');
  }

  /** Relevante Dateien zu einer Frage: Treffer der Suchbegriffe in Pfad und Inhalt. */
  relevanteDateien(frage: string, ausser: string[] = [], max = 4): string[] {
    const woerter = [...new Set((frage.toLowerCase().match(/[a-zäöüß_][a-z0-9äöüß_]{2,}/g) ?? []).filter((w) => !STOPP.has(w)))];
    if (!woerter.length) return [];
    const punkte: { d: string; p: number }[] = [];
    for (const d of this.dateien()) {
      if (ausser.includes(d) || !istTextDatei(d)) continue;
      let text = '';
      try {
        text = this.lesen(d).toLowerCase();
      } catch {
        continue;
      }
      let p = 0;
      const pfad = d.toLowerCase();
      for (const w of woerter) {
        if (pfad.includes(w)) p += 5;
        const n = text.split(w).length - 1;
        p += Math.min(n, 5);
      }
      if (p > 0) punkte.push({ d, p });
    }
    return punkte.sort((a, b) => b.p - a.p).slice(0, max).map((x) => x.d);
  }
}

const STOPP = new Set('und oder der die das ein eine einen mit für von zu ist sind wie was wir ich du mach mache bitte mal hier auch nicht noch nur kann soll the and for with this that from code datei funktion'.split(' '));

/** Erkennt den Stil des Projekts: Einrückung, Benennung, Bibliotheken. */
export async function stilErkennen(p: Projekt): Promise<StilProfil> {
  const profil: StilProfil = { einrueckung: {}, benennung: {}, bibliotheken: {} };
  const zaehler: Record<string, { tabs: number; breiten: Map<number, number>; snake: number; camel: number; libs: Map<string, number>; einfach: number; doppelt: number }> = {};
  for (const d of p.dateien().slice(0, 400)) {
    const sp = spracheVonDatei(d);
    if (sp === 'andere') continue;
    let text = '';
    try {
      text = p.lesen(d);
    } catch {
      continue;
    }
    const z = (zaehler[sp] ??= { tabs: 0, breiten: new Map(), snake: 0, camel: 0, libs: new Map(), einfach: 0, doppelt: 0 });
    let vorher = 0;
    for (const l of text.split('\n')) {
      if (!l.trim()) continue;
      if (l.startsWith('\t')) z.tabs++;
      const e = l.length - l.trimStart().length;
      if (!l.startsWith('\t') && e > vorher) z.breiten.set(e - vorher, (z.breiten.get(e - vorher) ?? 0) + 1);
      vorher = l.startsWith('\t') ? vorher : e;
      const fn = /\b(?:def|function|void|int|String|boolean|public|private|static)\s+(?:[\w<>[\],]+\s+)?([a-zA-Z_]\w*)\s*\(/.exec(l)?.[1];
      if (fn && !/^(if|for|while|switch|catch|return|new)$/.test(fn)) {
        if (/_/.test(fn) && fn === fn.toLowerCase()) z.snake++;
        else if (/[a-z][A-Z]/.test(fn)) z.camel++;
      }
      let m: RegExpExecArray | null;
      if (sp === 'python' && (m = /^\s*(?:from\s+([\w.]+)\s+import|import\s+([\w.]+))/.exec(l))) inc(z.libs, (m[1] ?? m[2]).split('.')[0]);
      if (sp === 'java' && (m = /^\s*import\s+(?:static\s+)?([\w]+\.[\w]+)/.exec(l))) inc(z.libs, m[1]);
      if (sp === 'lua' && (m = /\brequire\s*\(?\s*["']([\w.]+)["']/.exec(l))) inc(z.libs, m[1]);
      if (sp === 'python') {
        z.einfach += (l.match(/'[^'\n]*'/g) ?? []).length;
        z.doppelt += (l.match(/"[^"\n]*"/g) ?? []).length;
      }
    }
  }
  for (const [sp, z] of Object.entries(zaehler)) {
    const breite = [...z.breiten.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
    profil.einrueckung[sp] = z.tabs > (breite ? z.breiten.get(breite)! : 0) ? 'Tabs' : `${breite ?? 4} Leerzeichen`;
    if (z.snake + z.camel > 0) profil.benennung[sp] = z.snake >= z.camel ? 'snake_case' : 'camelCase';
    const libs = [...z.libs.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map((x) => x[0]);
    if (libs.length) profil.bibliotheken[sp] = libs;
    if (sp === 'python' && z.einfach + z.doppelt > 10) profil.anfuehrungszeichen = z.einfach > z.doppelt ? 'einfache Anführungszeichen' : 'doppelte Anführungszeichen';
  }
  return profil;
}

function inc(m: Map<string, number>, k: string) {
  m.set(k, (m.get(k) ?? 0) + 1);
}

export function stilText(g: Gedaechtnis): string {
  const teile: string[] = [];
  const s = g.stil;
  if (s) {
    for (const [sp, e] of Object.entries(s.einrueckung)) teile.push(`${sp}: Einrückung ${e}${s.benennung[sp] ? `, Namen in ${s.benennung[sp]}` : ''}${s.bibliotheken[sp]?.length ? `, nutzt ${s.bibliotheken[sp].join(', ')}` : ''}`);
    if (s.anfuehrungszeichen) teile.push(`Python-Strings: ${s.anfuehrungszeichen}`);
  }
  for (const n of g.notizen) teile.push(`Merke: ${n.text}`);
  return teile.join('\n');
}

/** Speicherort für Daten eines Projekts außerhalb des Projektordners. */
export class ProjektDaten {
  constructor(readonly ordner: string) {
    fs.mkdirSync(ordner, { recursive: true });
  }

  lade<T>(name: string, standard: T): T {
    try {
      return JSON.parse(fs.readFileSync(path.join(this.ordner, `${name}.json`), 'utf8')) as T;
    } catch {
      return standard;
    }
  }

  speichere(name: string, daten: unknown): void {
    const ziel = path.join(this.ordner, `${name}.json`);
    fs.writeFileSync(`${ziel}.tmp`, JSON.stringify(daten, null, 1));
    fs.renameSync(`${ziel}.tmp`, ziel);
  }
}
