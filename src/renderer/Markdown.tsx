import { Fragment, type ReactNode } from 'react';

function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const t = m[0];
    out.push(t.startsWith('**') ? <b key={m.index}>{t.slice(2, -2)}</b> : <code key={m.index}>{t.slice(1, -1)}</code>);
    last = m.index + t.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** Kleiner, sicherer Markdown-Renderer (kein HTML aus der KI). */
export function Markdown({ text }: { text: string }) {
  const parts = text.split(/```[a-zA-Z0-9]*\n?/);
  return (
    <div className="md">
      {parts.map((part, i) =>
        i % 2 === 1 ? (
          <pre key={i}>{part.replace(/\n$/, '')}</pre>
        ) : (
          <Fragment key={i}>
            {part.split('\n').map((line, j) => {
              const h = /^(#{1,4})\s+(.*)/.exec(line);
              if (h) return <div key={j} className={`h h${h[1].length}`}>{inline(h[2])}</div>;
              const li = /^\s*([-*]|\d+\.)\s+(.*)/.exec(line);
              if (li) return <div key={j} className="li">{/\d/.test(li[1]) ? `${li[1]} ` : '• '}{inline(li[2])}</div>;
              if (!line.trim()) return <div key={j} className="gap" />;
              return <div key={j}>{inline(line)}</div>;
            })}
          </Fragment>
        ),
      )}
    </div>
  );
}
