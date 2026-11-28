import { useEffect, useRef, useState } from 'react';
import type { Aufgabe, AufgabenStatus, DiffDatei, Konflikt, Settings } from '../core/shared';
import { STATUS_TEXT } from '../core/shared';
import { api } from './api';
import { DiffAnsicht, zeilenStatistik } from './Diff';

const SPALTEN: AufgabenStatus[] = ['wartet', 'laeuft', 'rueckfrage', 'pruefung', 'fertig'];

function zeit(t: number): string {
  return new Date(t).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
}

function Karte({ a, aktiv, onClick }: { a: Aufgabe; aktiv: boolean; onClick: () => void }) {
  const letzter = [...a.log].reverse().find((l) => l.art !== 'ausgabe');
  return (
    <button className={`karte ${a.status} ${aktiv ? 'aktiv' : ''}`} onClick={onClick}>
      <b>{a.titel}</b>
      {a.status === 'laeuft' && <span className="laeuft-punkt" />}
      {a.status === 'rueckfrage' && <div className="frage-text">{a.rueckfrage?.text}</div>}
      {a.status === 'pruefung' && a.tests && (
        <div className={`small ${a.tests.ok ? 'ok' : 'warn'}`}>
          Tests: {a.tests.ok ? 'alle bestehen' : `${a.tests.fehlgeschlagen} fehlgeschlagen`}
          {a.tests.neueTests ? ` · ${a.tests.neueTests} neu` : ''}
        </div>
      )}
      {letzter && a.status !== 'rueckfrage' && <div className="small muted einzeilig">{letzter.text}</div>}
      {a.fehler && a.status === 'wartet' && <div className="small warn einzeilig">{a.fehler}</div>}
    </button>
  );
}

function KonfliktAuswahl({ a, konflikte, theme, onFertig }: { a: Aufgabe; konflikte: Konflikt[]; theme: string; onFertig: (msg: string) => void }) {
  const [wahl, setWahl] = useState<Record<string, 'meine' | 'assistent' | 'beide'>>({});
  const [i, setI] = useState(0);
  const k = konflikte[i];
  const loesen = async () => {
    const l = konflikte.map((x) => {
      const w = wahl[x.datei] ?? 'assistent';
      const inhalt = w === 'meine' ? x.meine : w === 'assistent' ? x.assistent : `${x.meine}\n${x.assistent}`;
      return { datei: x.datei, inhalt: inhalt === '' && w !== 'beide' ? null : inhalt };
    });
    const r = await api.konfliktLoesen(a.id, l);
    onFertig(r.nachricht);
  };
  return (
    <div className="konflikt">
      <h4>Konflikt: beide Seiten haben dieselben Stellen geändert</h4>
      <div className="row wrap">
        {konflikte.map((x, n) => (
          <button key={x.datei} className={`soft ${n === i ? 'active' : ''}`} onClick={() => setI(n)}>
            {x.datei} {wahl[x.datei] ? `· ${wahl[x.datei] === 'meine' ? 'meine' : wahl[x.datei] === 'assistent' ? 'Assistent' : 'beide'}` : ''}
          </button>
        ))}
      </div>
      <div className="row small muted">
        <span className="grow">Links: deine Version · Rechts: Version des Assistenten</span>
      </div>
      <DiffAnsicht datei={k.datei} alt={k.meine} neu={k.assistent} theme={theme} />
      <div className="row">
        <span>Für {k.datei}:</span>
        <button className={wahl[k.datei] === 'meine' ? 'primary' : ''} onClick={() => setWahl({ ...wahl, [k.datei]: 'meine' })}>
          Meine behalten
        </button>
        <button className={(wahl[k.datei] ?? 'assistent') === 'assistent' ? 'primary' : ''} onClick={() => setWahl({ ...wahl, [k.datei]: 'assistent' })}>
          Assistent übernehmen
        </button>
        <button className={wahl[k.datei] === 'beide' ? 'primary' : ''} onClick={() => setWahl({ ...wahl, [k.datei]: 'beide' })}>
          Beide (zum Nachbearbeiten)
        </button>
        <span className="grow" />
        <button className="ghost" onClick={async () => (await api.konfliktAbbrechen(a.id), onFertig('Übernahme abgebrochen – dein Code ist unverändert.'))}>
          Abbrechen
        </button>
        <button className="primary" onClick={loesen}>
          Übernahme abschließen
        </button>
      </div>
    </div>
  );
}

function Detail({ a, settings, onMeldung, onDateienGeaendert }: { a: Aufgabe; settings: Settings; onMeldung: (t: string) => void; onDateienGeaendert: () => void }) {
  const [reiter, setReiter] = useState<'verlauf' | 'aenderungen'>(a.status === 'pruefung' || a.status === 'fertig' ? 'aenderungen' : 'verlauf');
  const [diff, setDiff] = useState<DiffDatei[] | null>(null);
  const [dateiIdx, setDateiIdx] = useState(0);
  const [antwort, setAntwort] = useState('');
  const [feedback, setFeedback] = useState('');
  const [konflikte, setKonflikte] = useState<Konflikt[] | null>(null);
  const [beschaeftigt, setBeschaeftigt] = useState(false);
  const logRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setReiter(a.status === 'pruefung' || a.status === 'fertig' ? 'aenderungen' : 'verlauf');
    setDiff(null);
    setKonflikte(null);
    setDateiIdx(0);
  }, [a.id]);
  useEffect(() => {
    if (reiter === 'aenderungen' && (a.status === 'pruefung' || a.status === 'fertig')) void api.diff(a.id).then(setDiff);
  }, [reiter, a.id, a.status, a.aktualisiert]);
  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight });
  }, [a.log.length, reiter]);

  const mach = async (fn: () => Promise<unknown>) => {
    setBeschaeftigt(true);
    try {
      await fn();
    } catch (e) {
      onMeldung((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
    } finally {
      setBeschaeftigt(false);
    }
  };

  const uebernehmen = () =>
    mach(async () => {
      const r = await api.uebernehmen(a.id);
      if (r.konflikte?.length) setKonflikte(r.konflikte);
      else {
        onMeldung(r.nachricht);
        onDateienGeaendert();
      }
    });

  const d = diff?.[dateiIdx];
  return (
    <div className="detail">
      <div className="detail-kopf">
        <div className="grow">
          <h3>{a.titel}</h3>
          <div className="small muted">
            {STATUS_TEXT[a.status]} · Branch <code>{a.branch}</code>
          </div>
        </div>
        {a.status === 'wartet' && (
          <button className="primary" onClick={() => mach(() => api.aufgabeStarten(a.id))}>
            Starten
          </button>
        )}
        {(a.status === 'laeuft' || a.status === 'rueckfrage') && <button onClick={() => mach(() => api.abbrechen(a.id))}>Anhalten</button>}
        {a.basis && a.status !== 'fertig' && (
          <button className="ghost" title="Arbeitskopie im Explorer öffnen" onClick={() => api.aufgabeOrdner(a.id)}>
            📁
          </button>
        )}
        <button
          className="ghost"
          title="Aufgabe entfernen"
          onClick={async () => (await api.bestaetigen(`Aufgabe „${a.titel}“ entfernen?${a.status !== 'fertig' ? ' Die Änderungen der Arbeitskopie gehen verloren.' : ''}`)) && mach(() => api.aufgabeLoeschen(a.id))}
        >
          🗑
        </button>
      </div>
      {a.beschreibung && <p className="beschreibung">{a.beschreibung}</p>}

      {a.status === 'rueckfrage' && a.rueckfrage && (
        <div className={`rueckfrage ${a.rueckfrage.art}`}>
          <b>{a.rueckfrage.art === 'bestaetigung' ? '⚠ Bestätigung nötig' : '❓ Rückfrage'}</b>
          <p>{a.rueckfrage.text}</p>
          {a.rueckfrage.befehl && <pre>{a.rueckfrage.befehl}</pre>}
          <div className="row wrap">
            {a.rueckfrage.optionen?.map((o) => (
              <button key={o} className={/^ja/i.test(o) && a.rueckfrage!.art === 'bestaetigung' ? 'danger' : 'soft'} onClick={() => mach(() => api.antworten(a.id, o))}>
                {o}
              </button>
            ))}
          </div>
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault();
              if (antwort.trim()) void mach(() => api.antworten(a.id, antwort.trim())).then(() => setAntwort(''));
            }}
          >
            <input className="grow" value={antwort} onChange={(e) => setAntwort(e.target.value)} placeholder="Eigene Antwort …" />
            <button className="primary">Antworten</button>
          </form>
        </div>
      )}

      {konflikte ? (
        <KonfliktAuswahl
          a={a}
          konflikte={konflikte}
          theme={settings.theme}
          onFertig={(m) => {
            setKonflikte(null);
            onMeldung(m);
            onDateienGeaendert();
          }}
        />
      ) : (
        <>
          <div className="reiter">
            <button className={`ghost ${reiter === 'verlauf' ? 'active' : ''}`} onClick={() => setReiter('verlauf')}>
              Live-Verlauf
            </button>
            <button className={`ghost ${reiter === 'aenderungen' ? 'active' : ''}`} disabled={a.status !== 'pruefung' && a.status !== 'fertig'} onClick={() => setReiter('aenderungen')}>
              Änderungen {a.geaenderteDateien ? `(${a.geaenderteDateien.length})` : ''}
            </button>
          </div>
          {reiter === 'verlauf' ? (
            <div className="log" ref={logRef}>
              {a.log.map((l, i) => (
                <div key={i} className={`log-${l.art}`}>
                  <span className="zeit">{zeit(l.zeit)}</span>
                  {l.art === 'ausgabe' ? <pre>{l.text}</pre> : <span>{l.text}</span>}
                </div>
              ))}
              {a.status === 'laeuft' && <div className="denkt">arbeitet …</div>}
            </div>
          ) : (
            <div className="aenderungen">
              {a.zusammenfassung && <div className="zusammenfassung">{a.zusammenfassung}</div>}
              {a.tests && (
                <details className={`tests ${a.tests.ok ? 'ok' : 'warn'}`}>
                  <summary>
                    {a.tests.ok ? '✔' : '✖'} Tests: {a.tests.bestanden} bestanden, {a.tests.fehlgeschlagen} fehlgeschlagen{a.tests.neueTests ? `, ${a.tests.neueTests} neue Tests` : ''} <span className="muted small">({a.tests.befehl})</span>
                  </summary>
                  <pre>{a.tests.ausgabe.slice(-6000)}</pre>
                </details>
              )}
              {diff === null ? (
                <p className="muted">Lade Änderungen …</p>
              ) : diff.length === 0 ? (
                <p className="muted">Keine Dateien geändert.</p>
              ) : (
                <>
                  <div className="row wrap">
                    {diff.map((x, n) => {
                      const s = zeilenStatistik(x.alt, x.neu);
                      return (
                        <button key={x.datei} className={`soft ${n === dateiIdx ? 'active' : ''}`} onClick={() => setDateiIdx(n)}>
                          {x.status === 'neu' ? '＋ ' : x.status === 'geloescht' ? '－ ' : ''}
                          {x.datei} <span className="plus">+{s.plus}</span> <span className="minus">−{s.minus}</span>
                        </button>
                      );
                    })}
                  </div>
                  {d && <DiffAnsicht datei={d.datei} alt={d.alt} neu={d.neu} theme={settings.theme} />}
                </>
              )}
              {a.status === 'pruefung' && (
                <div className="pruef-aktionen">
                  <form
                    className="row grow"
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (feedback.trim()) void mach(() => api.feedback(a.id, feedback.trim())).then(() => setFeedback(''));
                    }}
                  >
                    <input className="grow" value={feedback} onChange={(e) => setFeedback(e.target.value)} placeholder="Feedback, z. B. „Benenn die Funktion in parse_order um“" />
                    <button disabled={beschaeftigt || !feedback.trim()}>Nachbessern lassen</button>
                  </form>
                  <button className="primary big" disabled={beschaeftigt} onClick={uebernehmen}>
                    Übernehmen
                  </button>
                </div>
              )}
              {a.status === 'fertig' && a.mergeCommit && !(a as any).zurueckgenommen && (
                <div className="row">
                  <span className="ok grow">✔ Übernommen in deinen Code.</span>
                  <button onClick={async () => (await api.bestaetigen('Die Übernahme zurücknehmen? (Wird als neue Version gespeichert.)')) && mach(async () => (await api.zuruecknehmen(a.id), onDateienGeaendert()))}>Zurücknehmen</button>
                </div>
              )}
              {(a as any).zurueckgenommen && <p className="muted">Übernahme wurde zurückgenommen.</p>}
            </div>
          )}
        </>
      )}
    </div>
  );
}

export function Board({ aufgaben, settings, onMeldung, onDateienGeaendert, onPlanen }: { aufgaben: Aufgabe[]; settings: Settings; onMeldung: (t: string) => void; onDateienGeaendert: () => void; onPlanen: (w: string) => void }) {
  const [auswahl, setAuswahl] = useState<string | null>(null);
  const [titel, setTitel] = useState('');
  const [beschreibung, setBeschreibung] = useState('');
  const [neu, setNeu] = useState(false);
  const a = aufgaben.find((x) => x.id === auswahl) ?? null;
  const laufend = aufgaben.filter((x) => x.status === 'laeuft').length;

  const anlegen = async () => {
    if (!titel.trim()) return;
    const x = await api.aufgabeAnlegen(titel.trim(), beschreibung.trim());
    setTitel('');
    setBeschreibung('');
    setNeu(false);
    setAuswahl(x.id);
  };

  return (
    <div className="board-seite">
      <div className="board-kopf">
        <h2>Aufgaben</h2>
        <span className="muted small">
          {laufend} von {settings.maxParallel} Plätzen belegt · jede Aufgabe arbeitet in ihrer eigenen Kopie, dein Code bleibt unberührt
        </span>
        <span className="grow" />
        <button className="primary" onClick={() => setNeu(!neu)}>
          + Neue Aufgabe
        </button>
      </div>
      {neu && (
        <div className="neue-aufgabe">
          <input autoFocus value={titel} onChange={(e) => setTitel(e.target.value)} placeholder="Titel, z. B. „Login-Funktion mit Passwort-Hashing“" />
          <textarea rows={3} value={beschreibung} onChange={(e) => setBeschreibung(e.target.value)} placeholder="Was genau? Welche Dateien? Woran erkennt man, dass es fertig ist? (optional)" />
          <div className="row">
            <button className="ghost" onClick={() => titel.trim() && onPlanen(`${titel}\n${beschreibung}`)} title="Der Assistent zerlegt das Vorhaben in mehrere Aufgaben">
              In Teilaufgaben zerlegen lassen
            </button>
            <span className="grow" />
            <button onClick={() => setNeu(false)}>Abbrechen</button>
            <button className="primary" onClick={anlegen} disabled={!titel.trim()}>
              Anlegen{settings.autoStart ? ' & starten' : ''}
            </button>
          </div>
        </div>
      )}
      <div className="board-inhalt">
        <div className="spalten">
          {SPALTEN.map((s) => {
            const liste = aufgaben.filter((x) => x.status === s);
            return (
              <div key={s} className={`spalte ${s}`}>
                <div className="spalte-kopf">
                  {STATUS_TEXT[s]} <span className="zahl">{liste.length}</span>
                </div>
                {liste.map((x) => (
                  <Karte key={x.id} a={x} aktiv={x.id === auswahl} onClick={() => setAuswahl(x.id)} />
                ))}
              </div>
            );
          })}
        </div>
        {a && <Detail a={a} settings={settings} onMeldung={onMeldung} onDateienGeaendert={onDateienGeaendert} />}
      </div>
    </div>
  );
}
