import * as monaco from 'monaco-editor/esm/vs/editor/edcore.main.js';
import 'monaco-editor/esm/vs/basic-languages/java/java.contribution.js';
import 'monaco-editor/esm/vs/basic-languages/python/python.contribution.js';
import 'monaco-editor/esm/vs/basic-languages/lua/lua.contribution.js';
import 'monaco-editor/esm/vs/basic-languages/sql/sql.contribution.js';
import 'monaco-editor/esm/vs/basic-languages/markdown/markdown.contribution.js';
import 'monaco-editor/esm/vs/basic-languages/xml/xml.contribution.js';
import 'monaco-editor/esm/vs/basic-languages/yaml/yaml.contribution.js';
import 'monaco-editor/esm/vs/basic-languages/ini/ini.contribution.js';
import 'monaco-editor/esm/vs/basic-languages/shell/shell.contribution.js';
import 'monaco-editor/esm/vs/basic-languages/powershell/powershell.contribution.js';
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker.js?worker';

(self as unknown as { MonacoEnvironment: unknown }).MonacoEnvironment = { getWorker: () => new EditorWorker() };

export { monaco };
export type Modell = monaco.editor.ITextModel;

const modelle = new Map<string, Modell>();

export function uriFuer(datei: string) {
  return monaco.Uri.from({ scheme: 'file', path: `/${datei}` });
}

export function modellFuer(datei: string, inhalt: string): Modell {
  let m = modelle.get(datei);
  if (!m || m.isDisposed()) {
    m = monaco.editor.createModel(inhalt, undefined, uriFuer(datei));
    m.updateOptions({ tabSize: 4, insertSpaces: true });
    const zeilen = inhalt.split('\n').slice(0, 300);
    if (zeilen.some((l) => l.startsWith('\t'))) m.updateOptions({ insertSpaces: false });
    else if (zeilen.filter((l) => /^ {2}\S/.test(l)).length > zeilen.filter((l) => /^ {4}\S/.test(l)).length) m.updateOptions({ tabSize: 2 });
    modelle.set(datei, m);
  }
  return m;
}

export function modell(datei: string): Modell | undefined {
  const m = modelle.get(datei);
  return m && !m.isDisposed() ? m : undefined;
}

/** Ersetzt den Inhalt so, dass Strg+Z die Übernahme rückgängig macht. */
export function inhaltSetzen(datei: string, inhalt: string): void {
  const m = modell(datei);
  if (!m || m.getValue() === inhalt) return;
  m.pushStackElement();
  m.pushEditOperations([], [{ range: m.getFullModelRange(), text: inhalt }], () => null);
  m.pushStackElement();
}

export function modellSchliessen(datei: string): void {
  modelle.get(datei)?.dispose();
  modelle.delete(datei);
}

export function modellUmbenennen(von: string, nach: string): void {
  const m = modell(von);
  if (!m) return;
  const inhalt = m.getValue();
  modellSchliessen(von);
  modellFuer(nach, inhalt);
}
