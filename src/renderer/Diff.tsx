import { useEffect, useRef } from 'react';
import { monaco, uriFuer } from './monaco';

let zaehler = 0;

/** Vorher/Nachher-Ansicht. Wenn `bearbeitbar`, kann der Nutzer die rechte Seite vor dem Übernehmen anpassen. */
export function DiffAnsicht({ datei, alt, neu, bearbeitbar, theme, onAenderung, nebeneinander = true }: { datei: string; alt: string; neu: string; bearbeitbar?: boolean; theme: string; onAenderung?: (t: string) => void; nebeneinander?: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const cb = useRef(onAenderung);
  cb.current = onAenderung;
  useEffect(() => {
    const n = ++zaehler;
    const sprache = monaco.languages.getLanguages().find((l) => l.extensions?.some((e) => datei.toLowerCase().endsWith(e)))?.id ?? 'plaintext';
    const links = monaco.editor.createModel(alt, sprache, monaco.Uri.parse(`diff-alt://${n}${uriFuer(datei).path}`));
    const rechts = monaco.editor.createModel(neu, sprache, monaco.Uri.parse(`diff-neu://${n}${uriFuer(datei).path}`));
    const d = monaco.editor.createDiffEditor(host.current!, {
      automaticLayout: true,
      readOnly: !bearbeitbar,
      originalEditable: false,
      renderSideBySide: nebeneinander,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      fontSize: 13,
      hideUnchangedRegions: { enabled: true },
    });
    d.setModel({ original: links, modified: rechts });
    monaco.editor.setTheme(theme === 'hell' ? 'vs' : 'vs-dark');
    const sub = rechts.onDidChangeContent(() => cb.current?.(rechts.getValue()));
    return () => {
      sub.dispose();
      d.dispose();
      links.dispose();
      rechts.dispose();
    };
  }, [datei, alt, neu, bearbeitbar, nebeneinander]);
  return <div className="diff" ref={host} />;
}

export function zeilenStatistik(alt: string, neu: string): { plus: number; minus: number } {
  const a = alt.split('\n');
  const b = neu.split('\n');
  const setA = new Map<string, number>();
  for (const l of a) setA.set(l, (setA.get(l) ?? 0) + 1);
  let gleich = 0;
  for (const l of b) {
    const c = setA.get(l) ?? 0;
    if (c > 0) {
      gleich++;
      setA.set(l, c - 1);
    }
  }
  return { plus: (neu ? b.length : 0) - gleich, minus: (alt ? a.length : 0) - gleich };
}
