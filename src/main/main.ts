import { app, BrowserWindow, dialog, ipcMain, Notification, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { Arbeitsplatz, type Aktion } from '../core/workspace';
import { DEFAULT_PROVIDERS, LOKALE_CHAT_MODELLE, LOKALE_ERGAENZUNGS_MODELLE, ModelRouter, buildProvider, waehleModell } from '../core/llm/router';
import { OllamaProvider } from '../core/llm/ollama';
import { projektSchluessel } from '../core/project';
import { gitVorhanden } from '../core/git';
import { projektAnlegen, projekteAuflisten, projektZuDatei, type StartSprache } from '../core/starten';
import type { ChatKontext } from '../core/assistant';
import type { Gedaechtnis, ProviderConfig, Settings } from '../core/shared';
import { FileSecretStore } from './secrets';

let win: BrowserWindow | null = null;
let secrets: FileSecretStore;
let settings: Settings;
let router: ModelRouter;
let platz: Arbeitsplatz | null = null;
const ergaenzungen = new Map<number, AbortController>();

const settingsDatei = () => path.join(app.getPath('userData'), 'einstellungen.json');
const projekteOrdner = () => path.join(app.getPath('documents'), 'CodePartner-Projekte');

function standard(): Settings {
  return {
    providers: DEFAULT_PROVIDERS.map((p) => ({ ...p })),
    chatProvider: 'lokal',
    completionProvider: 'lokal',
    completionModel: '',
    ghostText: true,
    lernmodus: false,
    fokusmodus: false,
    kiPruefungBeimSpeichern: false,
    maxParallel: 2,
    autoStart: true,
    letzteProjekte: [],
    theme: 'dunkel',
  };
}

function ladeSettings(): Settings {
  let gespeichert: Partial<Settings> = {};
  try {
    gespeichert = JSON.parse(fs.readFileSync(settingsDatei(), 'utf8'));
  } catch {
    /* erster Start */
  }
  const s = { ...standard(), ...gespeichert } as Settings;
  const ids = new Set(s.providers.map((p) => p.id));
  for (const p of DEFAULT_PROVIDERS) if (!ids.has(p.id)) s.providers.push({ ...p });
  return s;
}

function speichereSettings(): void {
  fs.writeFileSync(settingsDatei(), JSON.stringify(settings, null, 1));
}

/** Erster Start / fehlende Modelle: bestes installiertes lokales Modell wählen. */
async function lokaleModelleWaehlen(): Promise<void> {
  const lokal = settings.providers.find((p) => p.type === 'ollama');
  if (!lokal) return;
  const installiert = await new OllamaProvider(lokal.id, lokal.label, lokal.baseUrl, lokal.model).listModels().catch(() => [] as string[]);
  if (!installiert.length) return;
  if (!installiert.includes(lokal.model)) lokal.model = waehleModell(installiert, LOKALE_CHAT_MODELLE) ?? installiert[0];
  if (!settings.completionModel || !installiert.includes(settings.completionModel)) settings.completionModel = waehleModell(installiert, LOKALE_ERGAENZUNGS_MODELLE) ?? lokal.model;
  speichereSettings();
}

function oeffentlich(): Settings {
  return { ...settings, providers: settings.providers.map((p) => ({ ...p, hasKey: secrets.has(p.id) })) };
}

function senden(kanal: string, daten: unknown): void {
  win?.webContents.send('ereignis', { typ: kanal, daten });
}

function benachrichtigen(titel: string, text: string): void {
  senden('meldung', { titel, text });
  if (Notification.isSupported() && !win?.isFocused()) new Notification({ title: titel, body: text, silent: false }).show();
}

async function projektOeffnen(root: string): Promise<{ root: string; name: string }> {
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) throw new Error(`Ordner nicht gefunden: ${root}`);
  platz?.schliessen();
  platz = new Arbeitsplatz(root, path.join(app.getPath('userData'), 'projekte', projektSchluessel(root)), {
    router,
    settings: () => settings,
    melden: senden,
    benachrichtigen,
  });
  await platz.vorbereiten();
  settings.letzteProjekte = [root, ...settings.letzteProjekte.filter((p) => p !== root)].slice(0, 10);
  speichereSettings();
  platz.board.weiter();
  return { root, name: path.basename(root) };
}

const p = (): Arbeitsplatz => {
  if (!platz) throw new Error('Kein Projekt geöffnet.');
  return platz;
};

function fenster(): void {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1000,
    minHeight: 640,
    title: 'CodePartner',
    backgroundColor: settings.theme === 'hell' ? '#f5f6fa' : '#1b1d23',
    icon: path.join(__dirname, '..', '..', 'build', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.removeMenu();
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  const logDatei = path.join(app.getPath('userData'), 'fehler.log');
  win.webContents.on('console-message', (_e, level, message, line, source) => {
    if (level >= 3) fs.appendFileSync(logDatei, `[${new Date().toISOString()}] ${message} (${source}:${line})\n`);
  });
  if (process.env.CODEPARTNER_DEV_URL) void win.loadURL(process.env.CODEPARTNER_DEV_URL);
  else void win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
}

function ipc(): void {
  const h = (ch: string, fn: (...a: any[]) => unknown) => ipcMain.handle(ch, (_e, ...a) => fn(...a));

  h('bestaetigen', async (frage: string) => {
    const r = await dialog.showMessageBox(win!, { type: 'question', buttons: ['OK', 'Abbrechen'], defaultId: 0, cancelId: 1, title: 'CodePartner', message: String(frage) });
    return r.response === 0;
  });

  // Projekt & Dateien
  h('projekt:waehlen', async () => {
    const r = await dialog.showOpenDialog(win!, { title: 'Projektordner öffnen', properties: ['openDirectory', 'createDirectory'] });
    return r.canceled ? null : projektOeffnen(r.filePaths[0]);
  });
  h('projekte:liste', () => ({ ordner: projekteOrdner(), projekte: projekteAuflisten(projekteOrdner(), settings.letzteProjekte) }));
  h('projekte:anlegen', async (name: string, sprache: StartSprache) => {
    const { root, datei } = projektAnlegen(projekteOrdner(), name, sprache);
    return { projekt: await projektOeffnen(root), datei };
  });
  h('projekte:ordnerZeigen', () => (fs.mkdirSync(projekteOrdner(), { recursive: true }), shell.openPath(projekteOrdner())));
  h('datei:waehlen', async () => {
    const r = await dialog.showOpenDialog(win!, {
      title: 'Datei öffnen',
      properties: ['openFile'],
      filters: [
        { name: 'Code', extensions: ['py', 'lua', 'java', 'sql', 'txt', 'md', 'json'] },
        { name: 'Alle Dateien', extensions: ['*'] },
      ],
    });
    if (r.canceled) return null;
    const { root, rel } = projektZuDatei(r.filePaths[0], settings.letzteProjekte);
    return { projekt: await projektOeffnen(root), datei: rel };
  });
  h('projekt:oeffnen', (root: string) => projektOeffnen(root));
  h('projekt:aktuell', () => (platz ? { root: platz.root, name: path.basename(platz.root) } : null));
  h('projekt:imExplorer', () => shell.openPath(p().root));
  h('dateien:baum', () => p().projekt.baum());
  h('dateien:alle', () => p().projekt.dateien());
  h('datei:lesen', (rel: string) => p().projekt.lesen(rel));
  h('datei:schreiben', (rel: string, text: string) => {
    p().projekt.schreiben(rel, text);
    return true;
  });
  h('datei:neu', (rel: string, ordner: boolean) => {
    if (ordner) p().projekt.ordnerAnlegen(rel);
    else if (!p().projekt.existiert(rel)) p().projekt.schreiben(rel, '');
    return true;
  });
  h('datei:loeschen', async (rel: string) => {
    const r = await dialog.showMessageBox(win!, { type: 'warning', buttons: ['Löschen', 'Abbrechen'], defaultId: 1, cancelId: 1, title: 'Löschen bestätigen', message: `„${rel}“ wirklich löschen?`, detail: 'Gesicherte Versionen lassen sich über Git wiederherstellen.' });
    if (r.response !== 0) return false;
    p().projekt.loeschen(rel);
    return true;
  });
  h('datei:umbenennen', (von: string, nach: string) => {
    p().projekt.umbenennen(von, nach);
    return true;
  });
  h('suche', (begriff: string) => p().projekt.suche(begriff, 200));

  // Prüfungen & Ergänzung
  h('pruefen', (datei: string, inhalt: string) => p().pruefen(datei, inhalt));
  h('pruefen:gruendlich', (datei: string, inhalt: string, mitKi: boolean) => p().gruendlichPruefen(datei, inhalt, mitKi));
  h('ergaenzen', async (nr: number, prefix: string, suffix: string, sprache: string) => {
    for (const [k, c] of ergaenzungen) if (k < nr) (c.abort(), ergaenzungen.delete(k));
    const ctrl = new AbortController();
    ergaenzungen.set(nr, ctrl);
    try {
      return await router.complete(prefix, suffix, sprache, ctrl.signal);
    } catch {
      return '';
    } finally {
      ergaenzungen.delete(nr);
    }
  });

  // Assistent
  h('chat:verlauf', () => p().chat);
  h('chat:fragen', (frage: string, k: ChatKontext) => p().fragen(frage, k));
  h('chat:aktion', (art: Aktion, k: ChatKontext) => p().aktion(art, k));
  h('chat:stopp', () => p().chatStoppen());
  h('chat:leeren', () => p().chatLeeren());
  h('chat:planen', (wunsch: string) => p().planen(wunsch));
  h('vorschlag:uebernehmen', (n: string, v: string, inhalt?: string) => p().vorschlagUebernehmen(n, v, inhalt));
  h('vorschlag:verwerfen', (n: string, v: string) => p().vorschlagVerwerfen(n, v));
  h('gedaechtnis:get', () => p().gedaechtnis);
  h('gedaechtnis:set', (gd: Gedaechtnis) => p().gedaechtnisSpeichern(gd));
  h('gedaechtnis:stil', () => p().stilNeuErkennen());

  // Aufgaben
  h('aufgaben:liste', () => p().board.aufgaben);
  h('aufgabe:anlegen', (titel: string, beschreibung: string) => p().board.anlegen(titel, beschreibung));
  h('aufgabe:starten', (id: string) => void p().board.starten(id));
  h('aufgabe:antworten', (id: string, antwort: string) => p().board.antworten(id, antwort));
  h('aufgabe:feedback', (id: string, text: string) => p().board.feedback(id, text));
  h('aufgabe:diff', (id: string) => p().board.diff(id));
  h('aufgabe:uebernehmen', (id: string) => p().board.uebernehmen(id));
  h('aufgabe:konflikt', (id: string, l: { datei: string; inhalt: string | null }[]) => p().board.konfliktLoesen(id, l));
  h('aufgabe:konfliktAbbrechen', (id: string) => p().board.uebernahmeAbbrechen(id));
  h('aufgabe:zuruecknehmen', (id: string) => p().board.zuruecknehmen(id));
  h('aufgabe:abbrechen', (id: string) => p().board.abbrechen(id));
  h('aufgabe:loeschen', (id: string) => p().board.loeschen(id));
  h('aufgabe:ordner', (id: string) => shell.openPath(p().board.get(id).ordner));

  // Terminal, SQL, Versionen
  h('terminal:ausfuehren', (befehl: string, bestaetigt: boolean) => p().befehl(befehl, bestaetigt));
  h('terminal:stopp', () => p().befehlStoppen());
  h('terminal:eingabe', (text: string) => p().eingabe(text));
  h('programm:plan', (aktiv?: string) => p().startPlan(aktiv));
  h('sql:testen', (sql: string, datei?: string, db?: string, bestaetigt?: boolean) => p().sqlTesten(sql, datei, db, bestaetigt));
  h('sql:datenbanken', () => p().datenbanken());
  h('sql:echt', async (sql: string, db: string) => {
    const r = await dialog.showMessageBox(win!, {
      type: 'warning',
      buttons: ['Auf echter Datenbank ausführen', 'Abbrechen'],
      defaultId: 1,
      cancelId: 1,
      title: 'Echte Daten ändern?',
      message: `SQL wirklich auf „${db}“ ausführen?`,
      detail: 'Vorher wird automatisch eine Sicherungskopie der Datenbankdatei angelegt.',
    });
    if (r.response !== 0) return { ok: false, nachricht: 'Abgebrochen.' };
    return p().sqlEcht(sql, db);
  });
  h('versionen', () => p().versionen());
  h('sichern', (nachricht: string) => p().sichern(nachricht));

  // Einstellungen & Modelle
  h('settings:get', () => oeffentlich());
  h('settings:set', (patch: Partial<Settings>) => {
    settings = { ...settings, ...patch, providers: (patch.providers ?? settings.providers).map(({ hasKey: _h, ...x }) => x as ProviderConfig) };
    speichereSettings();
    return oeffentlich();
  });
  h('secrets:set', (providerId: string, key: string | null) => {
    secrets.set(providerId, key ? key.trim() : null);
    if (key) settings.providers = settings.providers.map((x) => (x.id === providerId ? { ...x, enabled: true } : x));
    speichereSettings();
    return oeffentlich();
  });
  h('modelle:liste', async (providerId: string) => {
    const cfg = settings.providers.find((x) => x.id === providerId);
    return cfg ? buildProvider({ ...cfg, model: cfg.model || 'x' }, secrets.get(cfg.id)).listModels() : [];
  });
  h('modelle:testen', async (providerId: string) => {
    const cfg = settings.providers.find((x) => x.id === providerId);
    if (!cfg) return 'Unbekannter Anbieter';
    try {
      const r = await buildProvider(cfg, secrets.get(cfg.id)).chat([{ role: 'user', content: 'Antworte nur mit: OK' }], { maxTokens: 20 });
      return `Verbindung klappt ✔ (${r.text.trim().slice(0, 40)})`;
    } catch (e) {
      return `Fehler: ${(e as Error).message}`;
    }
  });
  h('ollama:laden', async (model: string) => {
    const cfg = settings.providers.find((x) => x.type === 'ollama');
    if (!cfg) return false;
    try {
      await new OllamaProvider(cfg.id, cfg.label, cfg.baseUrl, model).pull(model, (t) => senden('modell-download', { model, text: t }));
      senden('modell-download', { model, text: 'fertig', fertig: true });
      await lokaleModelleWaehlen();
      return true;
    } catch (e) {
      senden('modell-download', { model, text: `Fehler: ${(e as Error).message}`, fertig: true });
      return false;
    }
  });
  h('system:git', () => gitVorhanden());
  h('extern:oeffnen', (url: string) => /^https?:/.test(url) && shell.openExternal(url));
  h('log:oeffnen', () => shell.openPath(app.getPath('userData')));
}

app.whenReady().then(async () => {
  secrets = new FileSecretStore(path.join(app.getPath('userData'), 'schluessel.json'));
  settings = ladeSettings();
  router = new ModelRouter(() => settings, secrets);
  await lokaleModelleWaehlen();
  ipc();
  fenster();
  const start = process.env.CODEPARTNER_PROJEKT ?? process.argv.slice(app.isPackaged ? 1 : 2).find((a) => !a.startsWith('-') && fs.existsSync(a));
  if (start) await projektOeffnen(path.resolve(start)).catch(() => undefined);
});

app.on('before-quit', () => platz?.schliessen());
app.on('window-all-closed', () => app.quit());
