// Ende-zu-Ende-Lauf ohne Oberfläche mit dem lokalen Modell:
// Chat-Vorschlag als Diff + delegierte Aufgabe im eigenen Worktree bis zur Übernahme.
// Aufruf: npx tsx scripts/e2e-headless.ts [modell]
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_PROVIDERS, ModelRouter } from '../src/core/llm/router';
import type { Settings } from '../src/core/shared';
import { Arbeitsplatz } from '../src/core/workspace';

const model = process.argv[2] ?? 'qwen3:4b-instruct';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'codepartner-e2e-'));
const root = path.join(tmp, 'shop');
fs.mkdirSync(path.join(root, 'src'), { recursive: true });
fs.mkdirSync(path.join(root, 'tests'));
fs.writeFileSync(path.join(root, 'src', '__init__.py'), '');
fs.writeFileSync(path.join(root, 'src', 'rechnen.py'), 'def summe(werte):\n    gesamt = 0\n    for i in range(len(werte)):\n        gesamt = gesamt + werte[i]\n    return gesamt\n');
fs.writeFileSync(path.join(root, 'tests', 'test_rechnen.py'), 'from src.rechnen import summe\n\n\ndef test_summe():\n    assert summe([1, 2, 3]) == 6\n');
const g = (...a: string[]) => execFileSync('git', a, { cwd: root });
g('init', '-q');
g('-c', 'user.name=E2E', '-c', 'user.email=e2e@example.com', 'add', '-A');
g('-c', 'user.name=E2E', '-c', 'user.email=e2e@example.com', 'commit', '-qm', 'Start');

const settings: Settings = {
  providers: DEFAULT_PROVIDERS.map((p) => (p.id === 'lokal' ? { ...p, model } : { ...p })),
  chatProvider: 'lokal',
  completionProvider: 'lokal',
  completionModel: 'qwen2.5-coder:1.5b',
  ghostText: true,
  lernmodus: false,
  fokusmodus: false,
  kiPruefungBeimSpeichern: false,
  maxParallel: 1,
  autoStart: false,
  letzteProjekte: [],
  theme: 'dunkel',
};
const router = new ModelRouter(() => settings, { get: () => undefined, set: () => {}, has: () => false });
const fehler: string[] = [];
const check = (ok: boolean, text: string) => (console.log(`${ok ? '✔' : '✘'} ${text}`), ok || fehler.push(text));

(async () => {
  const t0 = Date.now();
  const w = new Arbeitsplatz(root, path.join(tmp, 'daten'), {
    router,
    settings: () => settings,
    melden: (typ, d: any) => typ === 'aufgabe-log' && console.log(`  · [${d.eintrag.art}] ${String(d.eintrag.text).slice(0, 160).replace(/\n/g, ' ')}`),
    benachrichtigen: (t, x) => console.log(`  ! ${t}: ${x}`),
  });
  await w.vorbereiten();

  console.log('\n1) Prüfung');
  const datei = 'src/rechnen.py';
  const inhalt = fs.readFileSync(path.join(root, datei), 'utf8');
  const befunde = await w.pruefen(datei, inhalt);
  check(befunde.some((b) => /enumerate|direkt/.test(b.nachricht)), `Randhinweis zu range(len(...)) (${befunde.length} Befunde)`);

  console.log('\n2) „Mach das schneller“ im Chat');
  const n = await w.aktion('schneller', { datei, inhalt, auswahl: inhalt, auswahlZeilen: [1, 5] });
  console.log(n.text.slice(0, 500));
  const v = n.vorschlaege?.[0];
  check(Boolean(v && v.datei === datei && v.neu !== v.alt), 'Vorschlag als Vorher/Nachher-Diff');
  check(fs.readFileSync(path.join(root, datei), 'utf8') === inhalt, 'Datei bleibt bis zur Freigabe unverändert');
  if (v) {
    const neu = w.vorschlagUebernehmen(n.id, v.id);
    check(fs.readFileSync(path.join(root, datei), 'utf8') === neu, 'Übernehmen schreibt die Datei');
  }
  await w.sichern('Chat-Vorschlag');

  console.log('\n3) Delegierte Aufgabe');
  const a = w.board.anlegen('Funktion durchschnitt ergänzen', 'Ergänze in src/rechnen.py eine Funktion durchschnitt(werte), die den Mittelwert zurückgibt und bei leerer Liste 0 liefert. Schreibe dazu einen pytest-Test in tests/test_rechnen.py.');
  const lauf = w.board.starten(a.id);
  for (let i = 0; i < 900; i++) {
    const x = w.board.aufgaben.find((y) => y.id === a.id)!;
    if (x.status === 'rueckfrage') {
      console.log(`  ? Rückfrage: ${x.rueckfrage?.text}`);
      w.board.antworten(a.id, x.rueckfrage?.art === 'bestaetigung' ? 'ja' : x.rueckfrage?.optionen?.[0] ?? 'Ja, bitte so umsetzen.');
    }
    if (x.status === 'pruefung' || x.status === 'fertig') break;
    await new Promise((r) => setTimeout(r, 1000));
  }
  await lauf.catch((e) => console.log('Lauf-Fehler:', e));
  const x = w.board.aufgaben.find((y) => y.id === a.id)!;
  check(x.status === 'pruefung', `Status „Bereit zur Prüfung“ (ist: ${x.status})`);
  check(!fs.readFileSync(path.join(root, datei), 'utf8').includes('durchschnitt'), 'Hauptkopie unberührt, solange nicht übernommen');
  const diff = await w.board.diff(a.id);
  check(diff.some((d) => d.datei === datei), `Diff enthält ${diff.map((d) => d.datei).join(', ')}`);
  console.log(`  Tests: ${x.tests ? `${x.tests.bestanden} bestanden, ${x.tests.fehlgeschlagen} fehlgeschlagen` : 'keine'}`);
  const u = await w.board.uebernehmen(a.id);
  check(u.ok && fs.readFileSync(path.join(root, datei), 'utf8').includes('durchschnitt'), `Übernahme: ${u.nachricht}`);
  await w.board.zuruecknehmen(a.id);
  check(!fs.readFileSync(path.join(root, datei), 'utf8').includes('durchschnitt'), 'Zurücknehmen stellt den alten Stand her');

  console.log(`\nDauer ${Math.round((Date.now() - t0) / 1000)} s, Modell ${model}, Ordner ${root}`);
  w.schliessen();
  process.exit(fehler.length ? 1 : 0);
})();
