import { useEffect, useRef, useState } from 'react';
import type { ChatNachricht, Gedaechtnis, Settings, Vorschlag } from '../core/shared';
import { api, type ChatKontext } from './api';
import { DiffAnsicht, zeilenStatistik } from './Diff';
import { Markdown } from './Markdown';

interface Props {
  nachrichten: ChatNachricht[];
  laeuft: boolean;
  stream: string;
  kontext: () => ChatKontext;
  vorgabe: { text: string; k?: ChatKontext; n: number } | null;
  settings: Settings;
  gedaechtnis: Gedaechtnis | null;
  onSenden: (text: string, k: ChatKontext) => void;
  onStopp: () => void;
  onVorschlag: (n: ChatNachricht, v: Vorschlag, aktion: 'uebernehmen' | 'verwerfen', inhalt?: string) => void;
  onBefehl: (befehl: string) => void;
  onAufgabe: (titel: string, beschreibung: string) => void;
  onPlanen: (wunsch: string) => void;
  onLeeren: () => void;
  onGedaechtnis: (g: Gedaechtnis) => void;
  onStilErkennen: () => void;
}

function VorschlagKarte({ n, v, theme, onVorschlag }: { n: ChatNachricht; v: Vorschlag; theme: string; onVorschlag: Props['onVorschlag'] }) {
  const [offen, setOffen] = useState(false);
  const bearbeitet = useRef<string | undefined>(undefined);
  const st = zeilenStatistik(v.alt, v.neu);
  return (
    <div className={`vorschlag ${v.status}`}>
      <div className="vorschlag-kopf">
        <span className="dateiname">{v.datei}</span>
        {v.neueDatei && <span className="badge">neu</span>}
        <span className="plus">+{st.plus}</span>
        <span className="minus">−{st.minus}</span>
        <span className="grow" />
        {v.status === 'offen' && (
          <>
            <button className="soft" onClick={() => setOffen(!offen)}>
              {offen ? 'Vergleich schließen' : 'Vorher/Nachher'}
            </button>
            <button className="primary" onClick={() => onVorschlag(n, v, 'uebernehmen', bearbeitet.current)}>
              Übernehmen
            </button>
            <button className="ghost" onClick={() => onVorschlag(n, v, 'verwerfen')}>
              Verwerfen
            </button>
          </>
        )}
        {v.status === 'uebernommen' && <span className="ok">✔ übernommen (Strg+Z im Editor macht es rückgängig)</span>}
        {v.status === 'verworfen' && <span className="muted">verworfen</span>}
        {v.status === 'fehler' && <span className="warn">{v.fehler}</span>}
      </div>
      {offen && v.status === 'offen' && (
        <div className="vorschlag-diff">
          <DiffAnsicht datei={v.datei} alt={v.alt} neu={v.neu} bearbeitbar theme={theme} nebeneinander={false} onAenderung={(t) => (bearbeitet.current = t)} />
          <div className="small muted">Du kannst die rechte Seite vor dem Übernehmen noch anpassen.</div>
        </div>
      )}
    </div>
  );
}

function ohneBloecke(text: string): string {
  return text
    .replace(/(?:^|\n)[ \t]*(?:\*\*)?(?:DATEI|Datei|FILE)(?:\*\*)?\s*:[^\n]*\n(?:```[\w-]*\n)?<{5,9}[\s\S]*?>{5,9} ?(?:NEU|REPLACE|NEW)[^\n]*(?:\n```)?/g, '\n')
    .replace(/^\s*MERKEN:\s*(.+)$/gm, '📌 Gemerkt: $1');
}

function GedaechtnisAnsicht({ g, onGedaechtnis, onStilErkennen }: { g: Gedaechtnis; onGedaechtnis: Props['onGedaechtnis']; onStilErkennen: () => void }) {
  const [neu, setNeu] = useState('');
  const stil = g.stil;
  return (
    <div className="gedaechtnis">
      <h4>Erkannter Stil</h4>
      {stil ? (
        <table>
          <tbody>
            {['java', 'python', 'lua', 'sql']
              .filter((s) => stil.einrueckung[s] || stil.benennung[s] || stil.bibliotheken[s]?.length)
              .map((s) => (
                <tr key={s}>
                  <td className="muted">{s}</td>
                  <td>
                    {[stil.einrueckung[s], stil.benennung[s]].filter(Boolean).join(' · ')}
                    {stil.bibliotheken[s]?.length ? <div className="small muted">Bibliotheken: {stil.bibliotheken[s].join(', ')}</div> : null}
                  </td>
                </tr>
              ))}
          </tbody>
        </table>
      ) : (
        <p className="muted small">Noch nicht erkannt.</p>
      )}
      <button className="soft" onClick={onStilErkennen}>
        Stil neu erkennen
      </button>
      <h4>Merkzettel (Konventionen & Entscheidungen)</h4>
      {g.notizen.length === 0 && <p className="muted small">Leer. Schreib im Chat z. B. „Merk dir: Wir nutzen JUnit 5 und AssertJ“ – oder trag es hier ein.</p>}
      {g.notizen.map((n) => (
        <div key={n.id} className="notiz">
          <span className="grow">{n.text}</span>
          <button className="ghost icon" title="Entfernen" onClick={() => onGedaechtnis({ ...g, notizen: g.notizen.filter((x) => x.id !== n.id) })}>
            ×
          </button>
        </div>
      ))}
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          if (!neu.trim()) return;
          onGedaechtnis({ ...g, notizen: [...g.notizen, { id: Math.random().toString(36).slice(2), text: neu.trim(), datum: Date.now() }] });
          setNeu('');
        }}
      >
        <input className="grow" value={neu} onChange={(e) => setNeu(e.target.value)} placeholder="z. B. Datenbankzugriff nur über repository/" />
        <button>Merken</button>
      </form>
    </div>
  );
}

export function Chat(p: Props) {
  const [text, setText] = useState('');
  const [reiter, setReiter] = useState<'chat' | 'gedaechtnis'>('chat');
  const [anhang, setAnhang] = useState<ChatKontext | null>(null);
  const liste = useRef<HTMLDivElement>(null);
  const eingabe = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    liste.current?.scrollTo({ top: liste.current.scrollHeight });
  }, [p.nachrichten.length, p.stream]);

  useEffect(() => {
    if (!p.vorgabe) return;
    setReiter('chat');
    setText(p.vorgabe.text);
    setAnhang(p.vorgabe.k ?? null);
    setTimeout(() => eingabe.current?.focus(), 30);
  }, [p.vorgabe?.n]);

  const senden = () => {
    const t = text.trim();
    if (!t || p.laeuft) return;
    if (/^\/aufgaben?\s/i.test(t)) p.onPlanen(t.replace(/^\/aufgaben?\s/i, ''));
    else p.onSenden(t, anhang ?? p.kontext());
    setText('');
    setAnhang(null);
  };

  return (
    <div className="panel chat">
      <div className="panel-kopf">
        <button className={`ghost ${reiter === 'chat' ? 'active' : ''}`} onClick={() => setReiter('chat')}>
          Assistent
        </button>
        <button className={`ghost ${reiter === 'gedaechtnis' ? 'active' : ''}`} onClick={() => setReiter('gedaechtnis')}>
          Gedächtnis
        </button>
        <span className="grow" />
        {p.settings.lernmodus && <span className="badge lila">Lernmodus</span>}
        <button className="ghost icon" title="Chat leeren" onClick={p.onLeeren}>
          🗑
        </button>
      </div>
      {reiter === 'gedaechtnis' && p.gedaechtnis ? (
        <GedaechtnisAnsicht g={p.gedaechtnis} onGedaechtnis={p.onGedaechtnis} onStilErkennen={p.onStilErkennen} />
      ) : (
        <>
          <div className="nachrichten" ref={liste}>
            {p.nachrichten.length === 0 && !p.laeuft && (
              <div className="leer">
                <p>Frag mich etwas zu deinem Projekt – ich kenne alle Dateien, nicht nur die offene.</p>
                <div className="beispiele">
                  {['Wo wird die Datenbankverbindung aufgebaut?', 'Schreib Unit-Tests für die offene Datei', 'Finde doppelten Code im Projekt', '/aufgaben Login, Suche und Tests'].map((b) => (
                    <button key={b} className="soft" onClick={() => setText(b)}>
                      {b}
                    </button>
                  ))}
                </div>
                <p className="small muted">Tipp: Code markieren → Rechtsklick → „Erklär mir das“ oder „Mach das schneller“. Mit „/aufgaben …“ planst du Aufgaben fürs Board.</p>
              </div>
            )}
            {p.nachrichten.map((n) => (
              <div key={n.id} className={`nachricht ${n.rolle}`}>
                <Markdown text={n.rolle === 'assistent' ? ohneBloecke(n.text) : n.text} />
                {n.vorschlaege?.map((v) => <VorschlagKarte key={v.id} n={n} v={v} theme={p.settings.theme} onVorschlag={p.onVorschlag} />)}
                {n.befehle?.map((b) => (
                  <div key={b} className="befehl">
                    <code>{b}</code>
                    <button className="soft" onClick={() => p.onBefehl(b)}>
                      Im Terminal ausführen
                    </button>
                  </div>
                ))}
                {n.aufgabenPlan && n.aufgabenPlan.length > 0 && (
                  <div className="plan">
                    {n.aufgabenPlan.map((a) => (
                      <div key={a.titel} className="plan-eintrag">
                        <div className="grow">
                          <b>{a.titel}</b>
                          <div className="small muted">{a.beschreibung}</div>
                        </div>
                        <button className="soft" onClick={() => p.onAufgabe(a.titel, a.beschreibung)}>
                          Anlegen
                        </button>
                      </div>
                    ))}
                    <button className="primary" onClick={() => n.aufgabenPlan!.forEach((a) => p.onAufgabe(a.titel, a.beschreibung))}>
                      Alle aufs Board
                    </button>
                  </div>
                )}
              </div>
            ))}
            {p.laeuft && (
              <div className="nachricht assistent">
                {p.stream ? <Markdown text={ohneBloecke(p.stream)} /> : <span className="denkt">denkt nach …</span>}
              </div>
            )}
          </div>
          {anhang?.auswahl && (
            <div className="anhang">
              <span>
                Markiert: {anhang.datei}
                {anhang.auswahlZeilen ? `, Zeilen ${anhang.auswahlZeilen[0]}–${anhang.auswahlZeilen[1]}` : ''}
              </span>
              <button className="ghost icon" onClick={() => setAnhang(null)}>
                ×
              </button>
            </div>
          )}
          <div className="eingabe">
            <textarea
              ref={eingabe}
              value={text}
              rows={3}
              placeholder="Frage oder Auftrag … (Enter senden, Umschalt+Enter neue Zeile)"
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  senden();
                }
              }}
            />
            {p.laeuft ? (
              <button className="danger" onClick={p.onStopp}>
                Stopp
              </button>
            ) : (
              <button className="primary" onClick={senden} disabled={!text.trim()}>
                Senden
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}

export { api };
