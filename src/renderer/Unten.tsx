import { useEffect, useRef, useState } from 'react';
import type { Befund, SqlErgebnis } from '../core/shared';
import { api } from './api';

export type UntenReiter = 'probleme' | 'terminal' | 'sql';

export function Probleme({ befunde, onSpringe, fokus }: { befunde: Record<string, Befund[]>; onSpringe: (datei: string, b: Befund) => void; fokus: boolean }) {
  const eintraege = Object.entries(befunde).flatMap(([d, l]) => l.map((b) => ({ d, b })));
  const reihenfolge = { fehler: 0, warnung: 1, hinweis: 2 };
  eintraege.sort((x, y) => reihenfolge[x.b.schwere] - reihenfolge[y.b.schwere] || x.d.localeCompare(y.d) || x.b.zeile - y.b.zeile);
  if (!eintraege.length) return <div className="unten-leer muted">Keine Probleme in den offenen Dateien{fokus ? ' (Fokusmodus: nur wichtige Hinweise)' : ''}.</div>;
  return (
    <div className="probleme">
      {eintraege.map(({ d, b }, i) => (
        <button key={i} className="problem" onClick={() => onSpringe(d, b)}>
          <span className={`sym ${b.schwere}`}>{b.schwere === 'fehler' ? '●' : b.schwere === 'warnung' ? '▲' : 'ℹ'}</span>
          <span className="grow">{b.nachricht}</span>
          <span className="muted small">
            {d}:{b.zeile}
          </span>
        </button>
      ))}
    </div>
  );
}

// Vorgaben überleben ein Neu-Einhängen der Panels (z. B. nach Aufgaben → Editor) und dürfen nur einmal laufen.
const erledigt = { terminal: 0, sql: 0 };

export function Terminal({ vorgabe }: { vorgabe: { befehl: string; n: number } | null }) {
  const [ausgabe, setAusgabe] = useState('');
  const [befehl, setBefehl] = useState('');
  const [laeuft, setLaeuft] = useState(false);
  const [verlauf, setVerlauf] = useState<string[]>([]);
  const [vi, setVi] = useState(-1);
  const pre = useRef<HTMLPreElement>(null);
  const eingabeFeld = useRef<HTMLInputElement>(null);
  const lauf = useRef<Promise<void> | null>(null);

  useEffect(
    () =>
      api.on((e) => {
        if (e.typ === 'terminal') setAusgabe((a) => (a + e.daten.text).slice(-200_000));
      }),
    [],
  );
  useEffect(() => {
    pre.current?.scrollTo({ top: pre.current.scrollHeight });
  }, [ausgabe]);

  const ausfuehren = async (b: string) => {
    if (!b.trim() || lauf.current) return;
    const p = ausfuehrenIntern(b);
    lauf.current = p;
    await p.finally(() => (lauf.current = null));
  };

  const ausfuehrenIntern = async (b: string) => {
    setVerlauf((v) => [b, ...v.filter((x) => x !== b)].slice(0, 50));
    setVi(-1);
    setBefehl('');
    setAusgabe((a) => `${a}\n> ${b}\n`);
    setLaeuft(true);
    try {
      let r = await api.befehl(b, false);
      if (r.abgelehnt) {
        if (!(await api.bestaetigen(`Achtung: ${r.grund}\n\n${b}\n\nWirklich ausführen?`))) {
          setAusgabe((a) => `${a}(nicht ausgeführt)\n`);
          return;
        }
        r = await api.befehl(b, true);
      }
      setAusgabe((a) => `${a}${r.code === 0 ? '' : `(Exit-Code ${r.code})\n`}`);
    } finally {
      setLaeuft(false);
    }
  };

  const senden = async (text: string) => {
    setBefehl('');
    setAusgabe((a) => `${a}${text}\n`);
    if (!(await api.eingabe(text))) setAusgabe((a) => `${a}(Das Programm nimmt keine Eingaben mehr an.)\n`);
  };

  useEffect(() => {
    if (!vorgabe || vorgabe.n === erledigt.terminal) return;
    erledigt.terminal = vorgabe.n;
    void (async () => {
      if (lauf.current) {
        await api.befehlStopp();
        await lauf.current;
      }
      await ausfuehren(vorgabe.befehl);
    })();
    eingabeFeld.current?.focus();
  }, [vorgabe?.n]);

  return (
    <div className="terminal">
      <pre ref={pre}>{ausgabe || '„▶ Starten“ oben (oder F5) führt dein Programm aus, die Ausgabe erscheint hier. Du kannst auch eigene Befehle eingeben, sie laufen im Projektordner. Kritische Befehle (Löschen, Installieren, git push …) fragen vorher nach.'}</pre>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          if (laeuft) void senden(befehl);
          else void ausfuehren(befehl);
        }}
      >
        <span className="prompt">{laeuft ? '⌨' : '>'}</span>
        <input
          ref={eingabeFeld}
          className="grow mono"
          value={befehl}
          onChange={(e) => setBefehl(e.target.value)}
          onKeyDown={(e) => {
            if (laeuft) return;
            if (e.key === 'ArrowUp' && verlauf.length) {
              const n = Math.min(vi + 1, verlauf.length - 1);
              setVi(n);
              setBefehl(verlauf[n]);
            } else if (e.key === 'ArrowDown') {
              const n = vi - 1;
              setVi(Math.max(-1, n));
              setBefehl(n >= 0 ? verlauf[n] : '');
            }
          }}
          placeholder={laeuft ? 'Eingabe für das laufende Programm, Enter sendet' : 'z. B. python main.py · mvn test · lua script.lua'}
        />
        {laeuft ? (
          <>
            <button>Senden</button>
            <button type="button" className="danger" onClick={() => api.befehlStopp()}>
              Stopp
            </button>
          </>
        ) : (
          <button>Ausführen</button>
        )}
        <button type="button" className="ghost" onClick={() => setAusgabe('')}>
          Leeren
        </button>
      </form>
    </div>
  );
}

export function SqlTest({ vorgabe, datei }: { vorgabe: { sql: string; n: number } | null; datei?: string }) {
  const [sql, setSql] = useState('');
  const [dbs, setDbs] = useState<string[]>([]);
  const [db, setDb] = useState('');
  const [erg, setErg] = useState<SqlErgebnis | null>(null);
  const [meldung, setMeldung] = useState('');
  const [laeuft, setLaeuft] = useState(false);

  useEffect(() => {
    void api.datenbanken().then(setDbs);
  }, []);

  const testen = async (text = sql, bestaetigt = false) => {
    if (!text.trim()) return;
    setLaeuft(true);
    setMeldung('');
    try {
      const r = await api.sqlTesten(text, datei, db || undefined, bestaetigt);
      if (!r.ok && r.kritisch.length && !bestaetigt) {
        if (await api.bestaetigen(`Diese Anweisungen sind kritisch:\n${r.kritisch.join('\n')}\n\nAuf der Test-Kopie ausführen? (Echte Daten bleiben unberührt.)`)) return testen(text, true);
      }
      setErg(r);
    } finally {
      setLaeuft(false);
    }
  };

  useEffect(() => {
    if (vorgabe && vorgabe.n !== erledigt.sql) {
      erledigt.sql = vorgabe.n;
      setSql(vorgabe.sql);
      void testen(vorgabe.sql);
    }
  }, [vorgabe?.n]);

  return (
    <div className="sqltest">
      <div className="sql-links">
        <textarea className="mono" value={sql} onChange={(e) => setSql(e.target.value)} placeholder="SQL hier eingeben – oder im Editor markieren und Strg+Enter" />
        <div className="row">
          <select value={db} onChange={(e) => setDb(e.target.value)} title="Datenbank, von der eine Test-Kopie gemacht wird">
            <option value="">Test-DB aus Schema-Dateien</option>
            {dbs.map((d) => (
              <option key={d} value={d}>
                Kopie von {d}
              </option>
            ))}
          </select>
          <button className="primary" disabled={laeuft || !sql.trim()} onClick={() => testen()}>
            Auf Test-Kopie ausführen
          </button>
          {db && erg?.ok && (
            <button
              className="danger ghost"
              onClick={async () => {
                const r = await api.sqlEcht(sql, db);
                setMeldung(r.nachricht + (r.sicherung ? ` Sicherung: ${r.sicherung}` : ''));
              }}
            >
              Auf echter DB ausführen …
            </button>
          )}
        </div>
        {meldung && <div className="small">{meldung}</div>}
      </div>
      <div className="sql-rechts">
        {!erg ? (
          <p className="muted small">SQL läuft hier nie auf echten Daten, sondern auf einer Kopie im Speicher. Du siehst Ergebnis, Abfrageplan und Index-Tipps.</p>
        ) : (
          <>
            <div className={`small ${erg.ok ? 'ok' : 'warn'}`}>
              {erg.ok ? '✔' : '✖'} {erg.quelle}
              {erg.geaenderteZeilen ? ` · ${erg.geaenderteZeilen} Zeilen geändert (nur in der Kopie)` : ''}
            </div>
            {erg.fehler && <pre className="warn">{erg.fehler}</pre>}
            {erg.ergebnisse.map((r, i) => (
              <div key={i} className="sql-ergebnis">
                <div className="small muted mono einzeilig">{r.anweisung}</div>
                <table>
                  <thead>
                    <tr>
                      {r.spalten.map((s) => (
                        <th key={s}>{s}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {r.zeilen.slice(0, 200).map((z, j) => (
                      <tr key={j}>
                        {z.map((v, k) => (
                          <td key={k}>{v === null ? <i className="muted">NULL</i> : String(v)}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ))}
            {erg.plan.map((p, i) => (
              <div key={i} className="sql-plan">
                <b className="small">Abfrageplan</b>
                <pre>{p.schritte.join('\n')}</pre>
                {p.tipps.map((t) => (
                  <div key={t} className="tipp">
                    💡 {t}
                  </div>
                ))}
              </div>
            ))}
          </>
        )}
      </div>
    </div>
  );
}
