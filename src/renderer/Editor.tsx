import { useEffect, useRef } from 'react';
import type { Befund, Settings } from '../core/shared';
import { spracheVonDatei } from '../core/shared';
import { api, type Aktion, type ChatKontext } from './api';
import { modell, modellFuer, monaco } from './monaco';

export interface EditorAPI {
  kontext(): ChatKontext;
  springe(zeile: number, spalte?: number): void;
  ersetzeAuswahl(text: string): void;
}

interface Props {
  datei: string;
  inhalt: string;
  settings: Settings;
  onGeaendert: (datei: string, inhalt: string) => void;
  onSpeichern: (datei: string) => void;
  onAktion: (art: Aktion, k: ChatKontext) => void;
  onFrage: (frage: string, k: ChatKontext) => void;
  onBefunde: (datei: string, befunde: Befund[]) => void;
  onSql: (sql: string) => void;
  onDelegieren: (k: ChatKontext) => void;
  editorRef: React.MutableRefObject<EditorAPI | null>;
}

const SCHWERE = { fehler: monaco.MarkerSeverity.Error, warnung: monaco.MarkerSeverity.Warning, hinweis: monaco.MarkerSeverity.Info };
const befundeProModell = new Map<string, Befund[]>();
let ergaenzungNr = 0;
let einstellungen: Settings | null = null;
let fragenFn: ((frage: string, k: ChatKontext) => void) | null = null;

function befundeSetzen(m: monaco.editor.ITextModel, quelle: string, befunde: Befund[]): Befund[] {
  const key = m.uri.toString();
  const alle = [...(befundeProModell.get(key) ?? []).filter((b) => (quelle === 'schnell' ? b.quelle === 'linter' || b.quelle === 'ki' : b.quelle !== 'linter' && b.quelle !== 'ki')), ...befunde];
  befundeProModell.set(key, alle);
  monaco.editor.setModelMarkers(
    m,
    'codepartner',
    alle.map((b) => ({ startLineNumber: b.zeile, startColumn: b.spalte, endLineNumber: b.endZeile, endColumn: Math.max(b.endSpalte, b.spalte + 1), severity: SCHWERE[b.schwere], message: b.nachricht, source: b.quelle === 'ki' ? 'KI' : 'CodePartner' })),
  );
  return alle;
}

let registriert = false;
function einmalRegistrieren(): void {
  if (registriert) return;
  registriert = true;
  const sprachen = ['java', 'python', 'lua', 'sql', 'plaintext', 'markdown', 'xml', 'yaml', 'ini', 'shell', 'powershell'];

  // Graue Vorschläge beim Tippen (Tab übernimmt)
  monaco.languages.registerInlineCompletionsProvider(sprachen, {
    async provideInlineCompletions(model, position, _ctx, token) {
      if (!einstellungen?.ghostText) return { items: [] };
      const nr = ++ergaenzungNr;
      await new Promise((r) => setTimeout(r, 350));
      if (token.isCancellationRequested || nr !== ergaenzungNr) return { items: [] };
      const voll = model.getValue();
      const offset = model.getOffsetAt(position);
      const zeile = model.getLineContent(position.lineNumber);
      if (zeile.slice(position.column - 1).trim().length > 0 && !/^[)\]}"'\s;,]*$/.test(zeile.slice(position.column - 1))) return { items: [] };
      const text = await api.ergaenzen(nr, voll.slice(Math.max(0, offset - 4000), offset), voll.slice(offset, offset + 1500), spracheVonDatei(model.uri.path));
      if (!text || token.isCancellationRequested) return { items: [] };
      return { items: [{ insertText: text, range: new monaco.Range(position.lineNumber, position.column, position.lineNumber, position.column) }] };
    },
    disposeInlineCompletions() {},
    freeInlineCompletions() {},
  } as monaco.languages.InlineCompletionsProvider);

  monaco.editor.registerCommand('codepartner.befundFragen', (_acc, datei: string, b: Befund, code: string) => {
    fragenFn?.(`Zu Zeile ${b.zeile}: „${b.nachricht}“ – was ist das Problem und wie behebe ich es?`, { datei, auswahl: code, auswahlZeilen: [b.zeile, b.endZeile] });
  });

  // Schnellkorrekturen aus Randhinweisen
  monaco.languages.registerCodeActionProvider(sprachen, {
    provideCodeActions(model, range) {
      const befunde = (befundeProModell.get(model.uri.toString()) ?? []).filter((b) => b.zeile <= range.endLineNumber && b.endZeile >= range.startLineNumber);
      const actions: monaco.languages.CodeAction[] = [];
      for (const b of befunde) {
        const r = new monaco.Range(b.zeile, b.spalte, b.endZeile, b.endSpalte);
        if (b.ersatz !== undefined) actions.push({ title: `Korrigieren: ${b.nachricht.split(/[.–]/)[0]}`, kind: 'quickfix', isPreferred: true, edit: { edits: [{ resource: model.uri, textEdit: { range: r, text: b.ersatz }, versionId: model.getVersionId() }] } });
        actions.push({ title: 'Assistent fragen …', kind: 'quickfix', command: { id: 'codepartner.befundFragen', title: 'Assistent fragen', arguments: [model.uri.path.slice(1), b, model.getValueInRange(new monaco.Range(Math.max(1, b.zeile - 3), 1, Math.min(model.getLineCount(), b.endZeile + 3), 1e6))] } });
      }
      return { actions, dispose() {} };
    },
  });
}

export function Editor(p: Props) {
  const host = useRef<HTMLDivElement>(null);
  const ed = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const props = useRef(p);
  props.current = p;
  einstellungen = p.settings;
  fragenFn = p.onFrage;

  useEffect(() => {
    einmalRegistrieren();
    const e = monaco.editor.create(host.current!, {
      automaticLayout: true,
      glyphMargin: true,
      fontSize: 14,
      fontFamily: "'Cascadia Code', Consolas, 'Courier New', monospace",
      minimap: { enabled: true },
      inlineSuggest: { enabled: true, showToolbar: 'onHover' },
      lightbulb: { enabled: monaco.editor.ShowLightbulbIconMode.OnCode },
      renderWhitespace: 'selection',
      scrollBeyondLastLine: false,
      smoothScrolling: true,
      tabCompletion: 'off',
      'semanticHighlighting.enabled': false,
    });
    ed.current = e;
    const kontext = (): ChatKontext => {
      const m = e.getModel();
      const s = e.getSelection();
      const datei = props.current.datei;
      if (!m) return { datei };
      if (s && !s.isEmpty()) {
        const start = s.startLineNumber;
        const ende = s.endColumn === 1 && s.endLineNumber > start ? s.endLineNumber - 1 : s.endLineNumber;
        return { datei, inhalt: m.getValue(), auswahl: m.getValueInRange(new monaco.Range(start, 1, ende, m.getLineMaxColumn(ende))), auswahlZeilen: [start, ende] };
      }
      // ohne Auswahl: die aktuelle Funktion / Umgebung
      const z = e.getPosition()?.lineNumber ?? 1;
      const von = Math.max(1, z - 15);
      const bis = Math.min(m.getLineCount(), z + 15);
      return { datei, inhalt: m.getValue(), auswahl: m.getValueInRange(new monaco.Range(von, 1, bis, m.getLineMaxColumn(bis))), auswahlZeilen: [von, bis] };
    };
    p.editorRef.current = {
      kontext,
      springe(zeile, spalte = 1) {
        e.revealLineInCenter(zeile);
        e.setPosition({ lineNumber: zeile, column: spalte });
        e.focus();
      },
      ersetzeAuswahl(text) {
        const s = e.getSelection();
        if (s) e.executeEdits('codepartner', [{ range: s, text, forceMoveMarkers: true }]);
      },
    };
    const aktionen: [Aktion, string, number?][] = [
      ['erklaeren', 'Erklär mir das', monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyE],
      ['schneller', 'Mach das schneller'],
      ['verbessern', 'Verbessern'],
      ['fehler', 'Fehler finden'],
      ['tests', 'Tests dafür schreiben'],
      ['kommentieren', 'Kommentieren'],
    ];
    aktionen.forEach(([art, label, key], i) =>
      e.addAction({ id: `cp.${art}`, label: `CodePartner: ${label}`, contextMenuGroupId: '0_codepartner', contextMenuOrder: i, keybindings: key ? [key] : undefined, run: () => props.current.onAktion(art, kontext()) }),
    );
    e.addAction({ id: 'cp.fragen', label: 'CodePartner: Frage zur Auswahl …', contextMenuGroupId: '0_codepartner', contextMenuOrder: 10, keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyI], run: () => props.current.onFrage('', kontext()) });
    e.addAction({ id: 'cp.delegieren', label: 'CodePartner: Als Aufgabe delegieren …', contextMenuGroupId: '0_codepartner', contextMenuOrder: 11, run: () => props.current.onDelegieren(kontext()) });
    e.addAction({
      id: 'cp.sql',
      label: 'CodePartner: SQL auf Test-Kopie ausführen',
      contextMenuGroupId: '0_codepartner',
      contextMenuOrder: 12,
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter],
      precondition: 'editorLangId == sql',
      run: () => {
        const s = e.getSelection();
        const m = e.getModel()!;
        props.current.onSql(s && !s.isEmpty() ? m.getValueInRange(s) : m.getValue());
      },
    });
    e.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => props.current.onSpeichern(props.current.datei));
    return () => e.dispose();
  }, []);

  useEffect(() => {
    monaco.editor.setTheme(p.settings.theme === 'hell' ? 'vs' : 'vs-dark');
  }, [p.settings.theme]);

  // Datei wechseln & Prüfen beim Tippen
  useEffect(() => {
    const e = ed.current!;
    const m = modellFuer(p.datei, p.inhalt);
    e.setModel(m);
    let timer: ReturnType<typeof setTimeout>;
    let deko = e.createDecorationsCollection();
    const pruefe = async () => {
      if (m.isDisposed()) return;
      const text = m.getValue();
      const befunde = await api.pruefen(p.datei, text).catch(() => [] as Befund[]);
      if (m.isDisposed() || m.getValue() !== text) return;
      const alle = befundeSetzen(m, 'schnell', befunde);
      deko.set(
        alle
          .filter((b) => b.schwere !== 'fehler' || b.quelle !== 'syntax')
          .map((b) => ({ range: new monaco.Range(b.zeile, 1, b.zeile, 1), options: { glyphMarginClassName: `glyph glyph-${b.schwere}`, glyphMarginHoverMessage: { value: `**CodePartner:** ${b.nachricht}${b.ersatz !== undefined ? '\n\n_Strg+. zeigt die Korrektur._' : ''}` } } })),
      );
      props.current.onBefunde(p.datei, alle);
    };
    void pruefe();
    const sub = m.onDidChangeContent(() => {
      props.current.onGeaendert(p.datei, m.getValue());
      clearTimeout(timer);
      timer = setTimeout(pruefe, 450);
    });
    const markerSub = monaco.editor.onDidChangeMarkers(() => undefined);
    return () => {
      clearTimeout(timer);
      sub.dispose();
      markerSub.dispose();
      deko.clear();
    };
  }, [p.datei]);

  return <div className="editor" ref={host} />;
}

/** Nach dem Speichern: Linter und (optional) KI-Prüfung als zusätzliche Randhinweise. */
export async function gruendlichPruefen(datei: string, mitKi: boolean): Promise<Befund[]> {
  const m = modell(datei);
  if (!m) return [];
  const text = m.getValue();
  const befunde = await api.gruendlich(datei, text, mitKi).catch(() => [] as Befund[]);
  if (m.isDisposed() || m.getValue() !== text) return [];
  return befundeSetzen(m, 'gruendlich', befunde);
}
