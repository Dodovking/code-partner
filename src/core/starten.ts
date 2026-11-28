import fs from 'node:fs';
import path from 'node:path';

import type { StartPlan, StartSprache } from './shared';

export type { StartPlan, StartSprache };

export const VORLAGEN: Record<StartSprache, { label: string; datei: string; inhalt: string }> = {
  python: {
    label: 'Python',
    datei: 'main.py',
    inhalt: 'def begruessen(name):\n    return f"Hallo, {name}!"\n\n\nif __name__ == "__main__":\n    name = input("Wie heißt du? ")\n    print(begruessen(name))\n',
  },
  lua: {
    label: 'Lua',
    datei: 'main.lua',
    inhalt: 'local function begruessen(name)\n  return "Hallo, " .. name .. "!"\nend\n\nio.write("Wie heißt du? ")\nlocal name = io.read()\nprint(begruessen(name))\n',
  },
  java: {
    label: 'Java',
    datei: 'Main.java',
    inhalt:
      'import java.util.Scanner;\n\npublic class Main {\n    static String begruessen(String name) {\n        return "Hallo, " + name + "!";\n    }\n\n    public static void main(String[] args) {\n        Scanner eingabe = new Scanner(System.in);\n        System.out.print("Wie heißt du? ");\n        System.out.println(begruessen(eingabe.nextLine()));\n    }\n}\n',
  },
  sql: {
    label: 'SQL',
    datei: 'main.sql',
    inhalt: "CREATE TABLE kunden (id INTEGER PRIMARY KEY, name TEXT NOT NULL);\nINSERT INTO kunden (name) VALUES ('Anna'), ('Ben');\n\nSELECT * FROM kunden;\n",
  },
};

const STARTDATEIEN = ['main.py', 'app.py', 'main.lua', 'Main.java', 'src/main.py', 'src/main.lua', 'src/Main.java', 'main.sql'];

/** Datei, die „Starten“ ausführt: die offene, wenn sie startbar ist, sonst eine typische Hauptdatei. */
export function startDatei(aktiv: string | undefined, dateien: string[]): string | undefined {
  const startbar = (d: string) => /\.(py|lua|java|sql)$/i.test(d);
  if (aktiv && startbar(aktiv)) return aktiv;
  const gefunden = STARTDATEIEN.find((d) => dateien.includes(d));
  if (gefunden) return gefunden;
  const nurEine = dateien.filter(startbar);
  return nurEine.length === 1 ? nurEine[0] : undefined;
}

export function startPlan(datei: string, plattform: NodeJS.Platform = process.platform): StartPlan {
  if (path.extname(datei).toLowerCase() === '.sql') return { art: 'sql', datei };
  if (!/^[\p{L}\p{M}\p{N} ._\-/()+,]+$/u.test(datei)) throw new Error(`Der Dateiname „${datei}“ enthält Zeichen, mit denen sie nicht gestartet werden kann.`);
  const pfad = plattform === 'win32' ? datei.replace(/\//g, '\\') : datei;
  const ext = path.extname(datei).toLowerCase();
  if (ext === '.py') return { art: 'befehl', datei, befehl: `${plattform === 'win32' ? 'python' : 'python3'} -u "${pfad}"` };
  if (ext === '.lua') return { art: 'befehl', datei, befehl: `lua "${pfad}"` };
  if (ext === '.java') return { art: 'befehl', datei, befehl: `java "${pfad}"` };
  throw new Error(`${datei} kann nicht gestartet werden. Starten geht mit Python-, Lua-, Java- und SQL-Dateien.`);
}

/** Installationshinweis, wenn der Befehl nicht gefunden wurde (Exit-Code 127 bzw. 9009 unter Windows). */
export function fehltHinweis(befehl: string, code: number | null): string | null {
  if (code !== 127 && code !== 9009) return null;
  const prog = befehl.trim().split(/\s+/)[0];
  const paket: Record<string, [string, string]> = {
    python: ['Python', 'Python.Python.3.12'],
    python3: ['Python', 'Python.Python.3.12'],
    lua: ['Lua', 'DEVCOM.Lua'],
    java: ['Java', 'EclipseAdoptium.Temurin.21.JDK'],
  };
  const p = paket[prog];
  if (!p) return null;
  return `${p[0]} ist auf diesem PC nicht installiert. Installiere es in PowerShell mit:  winget install ${p[1]}\nDanach CodePartner neu starten.`;
}

export function projektName(name: string): string {
  const n = name.trim();
  if (!n) throw new Error('Bitte gib dem Projekt einen Namen.');
  if (/[<>:"/\\|?*\x00-\x1f]/.test(n) || /^\.+$/.test(n) || /[. ]$/.test(n) || /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(n))
    throw new Error('Der Projektname darf keine Zeichen wie / \\ : * ? " < > | enthalten.');
  return n;
}

export function projektAnlegen(ordner: string, name: string, sprache: StartSprache): { root: string; datei: string } {
  const root = path.join(ordner, projektName(name));
  if (fs.existsSync(root) && fs.readdirSync(root).some((n) => !n.startsWith('.'))) throw new Error(`Es gibt schon ein Projekt „${name.trim()}“.`);
  fs.mkdirSync(root, { recursive: true });
  const v = VORLAGEN[sprache];
  fs.writeFileSync(path.join(root, v.datei), v.inhalt);
  return { root, datei: v.datei };
}

export interface ProjektEintrag {
  root: string;
  name: string;
  geaendert: number;
}

/** Zuletzt geöffnete Projekte zuerst, danach alle Ordner im Projektordner. */
export function projekteAuflisten(ordner: string, zuletzt: string[]): ProjektEintrag[] {
  const kandidaten = [...zuletzt];
  try {
    for (const e of fs.readdirSync(ordner, { withFileTypes: true })) if (e.isDirectory() && !e.name.startsWith('.')) kandidaten.push(path.join(ordner, e.name));
  } catch {
    /* Ordner gibt es noch nicht */
  }
  const gesehen = new Set<string>();
  const liste: ProjektEintrag[] = [];
  for (const root of kandidaten) {
    const schluessel = path.resolve(root).toLowerCase();
    if (gesehen.has(schluessel)) continue;
    gesehen.add(schluessel);
    try {
      const st = fs.statSync(root);
      if (st.isDirectory()) liste.push({ root, name: path.basename(root), geaendert: st.mtimeMs });
    } catch {
      /* gelöscht */
    }
  }
  return liste;
}

/** Zu einer einzeln gewählten Datei das passende Projekt finden (bekanntes Projekt oder ihr Ordner). */
export function projektZuDatei(datei: string, projekte: string[]): { root: string; rel: string } {
  const abs = path.resolve(datei);
  const passend = projekte
    .map((p) => path.resolve(p))
    .filter((p) => abs.toLowerCase().startsWith(p.toLowerCase() + path.sep))
    .sort((a, b) => b.length - a.length)[0];
  const root = passend ?? path.dirname(abs);
  return { root, rel: path.relative(root, abs).split(path.sep).join('/') };
}
