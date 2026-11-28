import { useCallback, useEffect, useRef, useState } from 'react';
import { START_SPRACHEN, type Aufgabe, type Befund, type ChatNachricht, type DateiEintrag, type Gedaechtnis, type Settings, type StartSprache, type Vorschlag } from '../core/shared';
import { api, type Aktion, type ChatKontext, type ProjektInfo, type Version } from './api';
import { Board } from './Board';
import { Chat } from './Chat';
import { Editor, gruendlichPruefen, type EditorAPI } from './Editor';
import { inhaltSetzen, modell, modellSchliessen, modellUmbenennen } from './monaco';
import { Einstellungen } from './Settings';
import { Probleme, SqlTest, Terminal, type UntenReiter } from './Unten';

interface Tab {
  datei: string;
  inhalt: string;
  dirty: boolean;
}

const fehlerText = (e: unknown) => String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

function Baum({ eintraege, offen, setOffen, aktiv, onOeffnen, onUmbenennen, onLoeschen }: { eintraege: DateiEintrag[]; offen: Set<string>; setOffen: (s: Set<string>) => void; aktiv?: string; onOeffnen: (p: string) => void; onUmbenennen: (p: string) => void; onLoeschen: (p: string) => void }) {
  return (
    <>
      {eintraege.map((e) => (
        <div key={e.pfad}>
          <div
            className={`baum-eintrag ${aktiv === e.pfad ? 'aktiv' : ''}`}
            style={{ paddingLeft: 8 + (e.pfad.split('/').length - 1) * 12 }}
            onClick={() => {
              if (e.ordner) {
                const n = new Set(offen);
                if (n.has(e.pfad)) n.delete(e.pfad);
                else n.add(e.pfad);
                setOffen(n);
              } else onOeffnen(e.pfad);
            }}
          >
            <span className="baum-ico">{e.ordner ? (offen.has(e.pfad) ? '▾' : '▸') : dateiIcon(e.name)}</span>
            <span className="grow einzeilig">{e.name}</span>
            <span className="baum-aktionen">
              <button className="ghost icon" title="Umbenennen" onClick={(ev) => (ev.stopPropagation(), onUmbenennen(e.pfad))}>
                ✎
              </button>
              <button className="ghost icon" title="Löschen" onClick={(ev) => (ev.stopPropagation(), onLoeschen(e.pfad))}>
                🗑
              </button>
            </span>
          </div>
          {e.ordner && offen.has(e.pfad) && e.kinder && <Baum eintraege={e.kinder} offen={offen} setOffen={setOffen} aktiv={aktiv} onOeffnen={onOeffnen} onUmbenennen={onUmbenennen} onLoeschen={onLoeschen} />}
        </div>
      ))}
    </>
  );
}

function dateiIcon(name: string): string {
  const ext = name.split('.').pop()?.toLowerCase();
  return ({ java: '☕', py: '🐍', lua: '🌙', sql: '🗄', md: '📝', json: '{}', xml: '‹›' } as Record<string, string>)[ext ?? ''] ?? '📄';
}

function Start({ onOeffnen, onWaehlen, onDatei, onAnlegen, onMeldung }: { onOeffnen: (r: string) => void; onWaehlen: () => void; onDatei: () => void; onAnlegen: (name: string, sprache: StartSprache) => Promise<void>; onMeldung: (t: string) => void }) {
  const [liste, setListe] = useState<{ ordner: string; projekte: { root: string; name: string; geaendert: number }[] } | null>(null);
  const [neu, setNeu] = useState(false);
  const [name, setName] = useState('');
  const [sprache, setSprache] = useState<StartSprache>('python');
  const [laeuft, setLaeuft] = useState(false);

  useEffect(() => {
    void api.projekteListe().then(setListe).catch((e) => onMeldung(fehlerText(e)));
  }, []);

  const anlegen = async () => {
    setLaeuft(true);
    try {
      await onAnlegen(name, sprache);
    } catch (e) {
      onMeldung(fehlerText(e));
    } finally {
      setLaeuft(false);
    }
  };

  return (
    <div className="start">
      <div className="start-karte">
        <div className="logo gross">CP</div>
        <h1>CodePartner</h1>
        <p className="muted">Code schreiben, starten und mit der KI verbessern: Java, Python, Lua und SQL.</p>
        {neu ? (
          <form
            className="neu-form"
            onSubmit={(e) => {
              e.preventDefault();
              void anlegen();
            }}
          >
            <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Name des Projekts, z. B. Taschenrechner" />
            <div className="row sprachen">
              {START_SPRACHEN.map((s) => (
                <button type="button" key={s.id} className={`soft ${sprache === s.id ? 'active' : ''}`} onClick={() => setSprache(s.id)}>
                  {s.label}
                </button>
              ))}
            </div>
            <div className="row">
              <button className="primary big grow" disabled={!name.trim() || laeuft}>
                Projekt anlegen
              </button>
              <button type="button" className="big" onClick={() => setNeu(false)}>
                Abbrechen
              </button>
            </div>
            {liste && <p className="small muted">Wird gespeichert in {liste.ordner}</p>}
          </form>
        ) : (
          <>
            <button className="primary big" onClick={() => setNeu(true)}>
              + Neues Projekt
            </button>
            <div className="row">
              <button className="big grow" onClick={onDatei}>
                Datei öffnen …
              </button>
              <button className="big grow" onClick={onWaehlen}>
                Ordner öffnen …
              </button>
            </div>
          </>
        )}
        <div className="zuletzt">
          <div className="row">
            <div className="side-label grow">Meine Projekte</div>
            <button className="link small" onClick={() => api.projekteOrdnerZeigen()}>
              Im Explorer zeigen
            </button>
          </div>
          {liste && !liste.projekte.length && <p className="small muted">Noch keine Projekte. Leg oben eins an.</p>}
          {liste?.projekte.map((p) => (
            <button key={p.root} className="ghost wide projekt-zeile" onClick={() => onOeffnen(p.root)}>
              <b>{p.name}</b> <span className="muted small einzeilig">{p.root}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

export function App() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [projekt, setProjekt] = useState<ProjektInfo | null>(null);
  const [baum, setBaum] = useState<DateiEintrag[]>([]);
  const [offen, setOffen] = useState<Set<string>>(new Set());
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [aktiv, setAktiv] = useState<string | null>(null);
  const [befunde, setBefunde] = useState<Record<string, Befund[]>>({});
  const [chat, setChat] = useState<ChatNachricht[]>([]);
  const [chatLaeuft, setChatLaeuft] = useState(false);
  const [stream, setStream] = useState('');
  const [vorgabe, setVorgabe] = useState<{ text: string; k?: ChatKontext; n: number } | null>(null);
  const [gedaechtnis, setGedaechtnis] = useState<Gedaechtnis | null>(null);
  const [aufgaben, setAufgaben] = useState<Aufgabe[]>([]);
  const [ansicht, setAnsicht] = useState<'editor' | 'board'>('editor');
  const [unten, setUnten] = useState<UntenReiter | null>('probleme');
  const [terminalVorgabe, setTerminalVorgabe] = useState<{ befehl: string; n: number } | null>(null);
  const [sqlVorgabe, setSqlVorgabe] = useState<{ sql: string; n: number } | null>(null);
  const [meldungen, setMeldungen] = useState<{ id: number; text: string }[]>([]);
  const [einstellungen, setEinstellungen] = useState(false);
  const [seite, setSeite] = useState<'dateien' | 'suche' | 'versionen'>('dateien');
  const [suche, setSuche] = useState('');
  const [treffer, setTreffer] = useState<{ datei: string; zeile: number; text: string }[]>([]);
  const [versionen, setVersionen] = useState<Version[]>([]);
  const [delegieren, setDelegieren] = useState<{ titel: string; beschreibung: string } | null>(null);
  const editorRef = useRef<EditorAPI | null>(null);
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;

  const melden = useCallback((text: string) => {
    const id = Date.now() + Math.random();
    setMeldungen((m) => [...m, { id, text }]);
    setTimeout(() => setMeldungen((m) => m.filter((x) => x.id !== id)), 6000);
  }, []);

  const baumLaden = useCallback(() => api.baum().then(setBaum).catch(() => undefined), []);

  const [eingabeDlg, setEingabeDlg] = useState<{ titel: string; wert: string; fertig: (w: string | null) => void } | null>(null);
  const eingabe = (titel: string, wert = '') => new Promise<string | null>((fertig) => setEingabeDlg({ titel, wert, fertig }));

  /** Nach Übernahme/Rücknahme: Dateibaum und offene Tabs vom Datenträger neu laden. */
  const dateienNeuLaden = useCallback(async () => {
    await baumLaden();
    void api.versionen().then(setVersionen).catch(() => undefined);
    for (const t of tabsRef.current) {
      const neu = await api.lesen(t.datei).catch(() => null);
      if (neu === null || neu === modell(t.datei)?.getValue()) continue;
      if (t.dirty) melden(`${t.datei} wurde geändert, du hast dort aber ungespeicherte Änderungen. Beim Speichern überschreibst du die neue Version.`);
      else inhaltSetzen(t.datei, neu);
    }
  }, [baumLaden]);

  const projektWechseln = async () => {
    if (tabsRef.current.some((t) => t.dirty) && !(await api.bestaetigen('Es gibt ungespeicherte Änderungen. Trotzdem zur Projektübersicht wechseln? Die Änderungen gehen verloren.'))) return;
    setProjekt(null);
  };

  const projektLaden = useCallback(
    async (p: ProjektInfo | null) => {
      if (!p) return;
      setEingabeDlg((d) => (d?.fertig(null), null));
      for (const t of tabsRef.current) modellSchliessen(t.datei);
      setProjekt(p);
      setTabs([]);
      setTerminalVorgabe(null);
      setSqlVorgabe(null);
      setAktiv(null);
      setBefunde({});
      setAnsicht('editor');
      const [b, c, g, a, s] = await Promise.all([api.baum(), api.chatVerlauf(), api.gedaechtnis(), api.aufgaben(), api.settings()]);
      setBaum(b);
      setChat(c);
      setGedaechtnis(g);
      setAufgaben(a);
      setSettings(s);
    },
    [],
  );

  useEffect(() => {
    void api.settings().then(setSettings);
    void api.projektAktuell().then(projektLaden);
    void api.gitDa().then((ok) => !ok && melden('Git wurde nicht gefunden. Für Aufgaben und Versionen bitte Git installieren (install.ps1 erledigt das).'));
    return api.on(({ typ, daten }) => {
      if (typ === 'chat-start') setStream('');
      else if (typ === 'chat-token') setStream((s) => s + daten.text);
      else if (typ === 'aufgabe') {
        if (daten.geloescht) setAufgaben((l) => l.filter((x) => x.id !== daten.id));
        else setAufgaben((l) => (l.some((x) => x.id === daten.id) ? l.map((x) => (x.id === daten.id ? daten : x)) : [...l, daten]));
      } else if (typ === 'aufgabe-log') setAufgaben((l) => l.map((x) => (x.id === daten.id && x.log[x.log.length - 1]?.zeit !== daten.eintrag.zeit ? { ...x, log: [...x.log, daten.eintrag] } : x)));
      else if (typ === 'meldung') melden(`${daten.titel}: ${daten.text}`);
      else if (typ === 'gedaechtnis') setGedaechtnis(daten);
      else if (typ === 'datei-geaendert') {
        if (modell(daten.datei)) {
          inhaltSetzen(daten.datei, daten.inhalt);
          setTabs((t) => t.map((x) => (x.datei === daten.datei ? { ...x, dirty: false } : x)));
        }
      }
    });
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = settings?.theme ?? 'dunkel';
  }, [settings?.theme]);

  const oeffnen = async (datei: string, zeile?: number) => {
    setAnsicht('editor');
    if (!tabsRef.current.some((t) => t.datei === datei)) {
      try {
        const inhalt = await api.lesen(datei);
        setTabs((t) => (t.some((x) => x.datei === datei) ? t : [...t, { datei, inhalt, dirty: false }]));
      } catch (e) {
        melden(fehlerText(e));
        return;
      }
    }
    setAktiv(datei);
    if (zeile) setTimeout(() => editorRef.current?.springe(zeile), 60);
  };

  const speichern = async (datei: string) => {
    const m = modell(datei);
    if (!m) return;
    await api.schreiben(datei, m.getValue());
    setTabs((t) => t.map((x) => (x.datei === datei ? { ...x, dirty: false } : x)));
    const b = await gruendlichPruefen(datei, settings?.kiPruefungBeimSpeichern ?? false);
    if (b.length) setBefunde((x) => ({ ...x, [datei]: b }));
  };

  const starten = async () => {
    if (!projekt || ansicht !== 'editor') return;
    try {
      for (const t of tabsRef.current) {
        const m = modell(t.datei);
        if (!t.dirty || !m) continue;
        const inhalt = m.getValue();
        await api.schreiben(t.datei, inhalt);
        if (m.getValue() === inhalt) setTabs((l) => l.map((x) => (x.datei === t.datei ? { ...x, dirty: false } : x)));
      }
      const plan = await api.startPlan(aktiv ?? undefined);
      if (plan.art === 'sql') {
        const sql = modell(plan.datei)?.getValue() ?? (await api.lesen(plan.datei));
        setUnten('sql');
        setSqlVorgabe({ sql, n: Date.now() });
      } else {
        setUnten('terminal');
        setTerminalVorgabe({ befehl: plan.befehl, n: Date.now() });
      }
    } catch (e) {
      melden(fehlerText(e));
    }
  };
  const startenRef = useRef(starten);
  startenRef.current = starten;
  useEffect(() => {
    const taste = (e: KeyboardEvent) => {
      if (e.key !== 'F5') return;
      e.preventDefault();
      void startenRef.current();
    };
    window.addEventListener('keydown', taste);
    return () => window.removeEventListener('keydown', taste);
  }, []);

  const schliessen = async (datei: string) => {
    const t = tabs.find((x) => x.datei === datei);
    if (t?.dirty && !(await api.bestaetigen(`${datei} hat ungespeicherte Änderungen. Trotzdem schließen?`))) return;
    modellSchliessen(datei);
    const rest = tabs.filter((x) => x.datei !== datei);
    setTabs(rest);
    setBefunde(({ [datei]: _w, ...b }) => b);
    if (aktiv === datei) setAktiv(rest[rest.length - 1]?.datei ?? null);
  };

  const kontext = (): ChatKontext => (ansicht === 'editor' && aktiv && editorRef.current ? editorRef.current.kontext() : {});

  const nachChat = async (p: Promise<ChatNachricht>) => {
    setChatLaeuft(true);
    setStream('');
    try {
      await p;
    } catch (e) {
      melden(fehlerText(e));
    } finally {
      setChat(await api.chatVerlauf());
      setChatLaeuft(false);
      setStream('');
    }
  };

  const fragen = (text: string, k: ChatKontext) => {
    setChat((c) => [...c, { id: `tmp${Date.now()}`, rolle: 'nutzer', text, datum: Date.now() }]);
    void nachChat(api.fragen(text, k));
  };

  const aktion = (art: Aktion, k: ChatKontext) => {
    const titel = { erklaeren: 'Erklär mir das', schneller: 'Mach das schneller', verbessern: 'Verbessern', tests: 'Tests schreiben', kommentieren: 'Kommentieren', fehler: 'Fehler finden' }[art];
    setChat((c) => [...c, { id: `tmp${Date.now()}`, rolle: 'nutzer', text: titel, datum: Date.now() }]);
    void nachChat(api.aktion(art, k));
  };

  const vorschlag = async (n: ChatNachricht, v: Vorschlag, was: 'uebernehmen' | 'verwerfen', inhalt?: string) => {
    try {
      if (was === 'verwerfen') await api.vorschlagVerwerfen(n.id, v.id);
      else {
        const aktuell = modell(v.datei);
        if (aktuell && aktuell.getValue().replace(/\r\n/g, '\n') !== v.alt && !v.neueDatei && !(await api.bestaetigen(`${v.datei} wurde seit dem Vorschlag verändert. Trotzdem übernehmen (deine neueren Änderungen werden überschrieben, Strg+Z stellt sie wieder her)?`))) return;
        await api.vorschlagUebernehmen(n.id, v.id, inhalt);
        if (v.neueDatei) void baumLaden();
        await oeffnen(v.datei);
        melden(`Übernommen in ${v.datei}`);
      }
      setChat(await api.chatVerlauf());
    } catch (e) {
      melden(fehlerText(e));
    }
  };

  const planen = (wunsch: string) => {
    setChat((c) => [...c, { id: `tmp${Date.now()}`, rolle: 'nutzer', text: `Aufgaben planen: ${wunsch}`, datum: Date.now() }]);
    void nachChat(api.planen(wunsch));
  };

  const aufgabeAnlegen = async (titel: string, beschreibung: string) => {
    try {
      await api.aufgabeAnlegen(titel, beschreibung);
      melden(`Aufgabe „${titel}“ angelegt.`);
    } catch (e) {
      melden(fehlerText(e));
    }
  };

  const neueDatei = async (ordner: boolean) => {
    const name = await eingabe(ordner ? 'Name des neuen Ordners (z. B. src/util):' : 'Name der neuen Datei (z. B. src/main.py):');
    if (!name) return;
    try {
      await api.neu(name.trim(), ordner);
      await baumLaden();
      if (!ordner) await oeffnen(name.trim().replace(/\\/g, '/'));
    } catch (e) {
      melden(fehlerText(e));
    }
  };

  const umbenennen = async (pfad: string) => {
    const nach = (await eingabe('Neuer Name/Pfad:', pfad))?.replace(/\\/g, '/');
    if (!nach || nach === pfad) return;
    try {
      await api.umbenennen(pfad, nach);
      const neu = (d: string) => (d === pfad ? nach : d.startsWith(`${pfad}/`) ? nach + d.slice(pfad.length) : d);
      for (const t of tabsRef.current) if (neu(t.datei) !== t.datei) modellUmbenennen(t.datei, neu(t.datei));
      setTabs((t) => t.map((x) => ({ ...x, datei: neu(x.datei) })));
      if (aktiv) setAktiv(neu(aktiv));
      await baumLaden();
    } catch (e) {
      melden(fehlerText(e));
    }
  };

  const loeschen = async (pfad: string) => {
    try {
      if (await api.loeschen(pfad)) {
        const weg = (d: string) => d === pfad || d.startsWith(`${pfad}/`);
        for (const t of tabsRef.current) if (weg(t.datei)) modellSchliessen(t.datei);
        setTabs((t) => t.filter((x) => !weg(x.datei)));
        if (aktiv && weg(aktiv)) setAktiv(null);
        await baumLaden();
      }
    } catch (e) {
      melden(fehlerText(e));
    }
  };

  useEffect(() => {
    if (seite === 'versionen' && projekt) void api.versionen().then(setVersionen);
  }, [seite, projekt, aufgaben.filter((a) => a.status === 'fertig').length]);

  const meldungsListe = (
    <div className="meldungen">
      {meldungen.map((m) => (
        <div key={m.id} className="meldung" onClick={() => setMeldungen((x) => x.filter((y) => y.id !== m.id))}>
          {m.text}
        </div>
      ))}
    </div>
  );

  if (!settings) return <div className="laden">CodePartner startet …</div>;
  if (!projekt)
    return (
      <>
      <Start
        onWaehlen={() => api.projektWaehlen().then(projektLaden).catch((e) => melden(fehlerText(e)))}
        onDatei={() =>
          api
            .dateiWaehlen()
            .then(async (r) => {
              if (!r) return;
              await projektLaden(r.projekt);
              await oeffnen(r.datei);
            })
            .catch((e) => melden(fehlerText(e)))
        }
        onAnlegen={async (name, sprache) => {
          const r = await api.projektAnlegen(name, sprache);
          await projektLaden(r.projekt);
          await oeffnen(r.datei);
        }}
        onMeldung={melden}
        onOeffnen={(r) =>
          api
            .projektOeffnen(r)
            .then(async (p) => {
              await projektLaden(p);
              const plan = await api.startPlan().catch(() => null);
              if (plan) await oeffnen(plan.datei);
            })
            .catch((e) => melden(fehlerText(e)))
        }
      />
      {meldungsListe}
      </>
    );

  const aktivTab = tabs.find((t) => t.datei === aktiv);
  const offeneFragen = aufgaben.filter((a) => a.status === 'rueckfrage' || a.status === 'pruefung').length;
  const anzahlProbleme = Object.values(befunde).reduce((n, l) => n + l.length, 0);

  return (
    <div className={`app ${settings.fokusmodus ? 'fokus' : ''}`}>
      <header className="kopf">
        <div className="brand">
          <span className="logo">CP</span> CodePartner
        </div>
        <button className="ghost projektname" title={`${projekt.root}\nKlicken: zur Projektübersicht`} onClick={projektWechseln}>
          📂 {projekt.name}
        </button>
        <div className="umschalter">
          <button className={ansicht === 'editor' ? 'active' : ''} onClick={() => setAnsicht('editor')}>
            Editor
          </button>
          <button className={ansicht === 'board' ? 'active' : ''} onClick={() => setAnsicht('board')}>
            Aufgaben {offeneFragen > 0 && <span className="zahl rot">{offeneFragen}</span>}
            {aufgaben.some((a) => a.status === 'laeuft') && <span className="laeuft-punkt" />}
          </button>
        </div>
        <button className="primary" title="Programm ausführen (F5). Startet die offene Datei oder die Hauptdatei des Projekts." onClick={() => void starten()}>
          ▶ Starten
        </button>
        <span className="grow" />
        <label className="mini-schalter" title="Der Assistent erklärt seine Vorschläge">
          <input type="checkbox" checked={settings.lernmodus} onChange={async (e) => setSettings(await api.settingsSetzen({ lernmodus: e.target.checked }))} /> Lernmodus
        </label>
        <label className="mini-schalter" title="Nur wichtige Hinweise">
          <input type="checkbox" checked={settings.fokusmodus} onChange={async (e) => setSettings(await api.settingsSetzen({ fokusmodus: e.target.checked }))} /> Fokusmodus
        </label>
        <button
          className="soft"
          title="Aktuellen Stand als Version speichern (Git)"
          onClick={async () => {
            const n = await eingabe('Beschreibung der Version:', 'Zwischenstand');
            if (n === null) return;
            const r = await api.sichern(n).catch((e) => (melden(fehlerText(e)), undefined));
            if (r !== undefined) melden(r ? 'Version gespeichert.' : 'Keine Änderungen seit der letzten Version.');
          }}
        >
          Version speichern
        </button>
        <button className="ghost icon" title="Einstellungen" onClick={() => setEinstellungen(true)}>
          ⚙
        </button>
      </header>

      <div className="koerper">
        {ansicht === 'editor' ? (
          <>
            <aside className="seite">
              <div className="seite-reiter">
                <button className={`ghost ${seite === 'dateien' ? 'active' : ''}`} onClick={() => setSeite('dateien')}>
                  Dateien
                </button>
                <button className={`ghost ${seite === 'suche' ? 'active' : ''}`} onClick={() => setSeite('suche')}>
                  Suche
                </button>
                <button className={`ghost ${seite === 'versionen' ? 'active' : ''}`} onClick={() => setSeite('versionen')}>
                  Versionen
                </button>
              </div>
              {seite === 'dateien' && (
                <>
                  <div className="row seite-aktionen">
                    <button className="ghost icon" title="Neue Datei" onClick={() => neueDatei(false)}>
                      ＋📄
                    </button>
                    <button className="ghost icon" title="Neuer Ordner" onClick={() => neueDatei(true)}>
                      ＋📁
                    </button>
                    <button className="ghost icon" title="Aktualisieren" onClick={baumLaden}>
                      ⟳
                    </button>
                    <button className="ghost icon" title="Im Explorer öffnen" onClick={() => api.imExplorer()}>
                      ↗
                    </button>
                  </div>
                  <div className="baum">
                    {baum.length === 0 && <p className="muted small">Leerer Ordner. Leg eine Datei an oder lass den Assistenten etwas bauen.</p>}
                    <Baum eintraege={baum} offen={offen} setOffen={setOffen} aktiv={aktiv ?? undefined} onOeffnen={oeffnen} onUmbenennen={umbenennen} onLoeschen={loeschen} />
                  </div>
                </>
              )}
              {seite === 'suche' && (
                <div className="suche">
                  <form
                    onSubmit={async (e) => {
                      e.preventDefault();
                      setTreffer(suche.trim() ? await api.suche(suche) : []);
                    }}
                  >
                    <input autoFocus value={suche} onChange={(e) => setSuche(e.target.value)} placeholder="Im Projekt suchen (Regex) …" />
                  </form>
                  {treffer.map((t, i) => (
                    <button key={i} className="treffer" onClick={() => oeffnen(t.datei, t.zeile)}>
                      <span className="small muted">
                        {t.datei}:{t.zeile}
                      </span>
                      <span className="mono einzeilig">{t.text}</span>
                    </button>
                  ))}
                </div>
              )}
              {seite === 'versionen' && (
                <div className="versionen">
                  {versionen.length === 0 && <p className="muted small">Noch keine Versionen. „Version speichern“ oben legt eine an.</p>}
                  {versionen.map((v) => (
                    <div key={v.hash} className="version">
                      <div className="einzeilig">{v.text}</div>
                      <div className="small muted">
                        {new Date(v.datum).toLocaleString('de-DE')} · {v.autor} · <code>{v.hash}</code>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </aside>

            <main className="mitte">
              <div className="tabs">
                {tabs.map((t) => (
                  <div key={t.datei} className={`tab ${t.datei === aktiv ? 'aktiv' : ''}`} onClick={() => setAktiv(t.datei)} onAuxClick={(e) => e.button === 1 && schliessen(t.datei)} title={t.datei}>
                    <span>{dateiIcon(t.datei)}</span>
                    <span>{t.datei.split('/').pop()}</span>
                    {(befunde[t.datei] ?? []).some((b) => b.schwere === 'fehler') && <span className="tab-fehler">●</span>}
                    <button className="ghost icon" onClick={(e) => (e.stopPropagation(), schliessen(t.datei))}>
                      {t.dirty ? '●' : '×'}
                    </button>
                  </div>
                ))}
              </div>
              <div className="editor-bereich">
                {aktivTab ? (
                  <Editor
                    datei={aktivTab.datei}
                    inhalt={aktivTab.inhalt}
                    settings={settings}
                    editorRef={editorRef}
                    onGeaendert={(d) => setTabs((t) => t.map((x) => (x.datei === d && !x.dirty ? { ...x, dirty: true } : x)))}
                    onSpeichern={speichern}
                    onAktion={aktion}
                    onFrage={(text, k) => (text ? fragen(text, k) : setVorgabe({ text: '', k, n: Date.now() }))}
                    onBefunde={(d, b) => setBefunde((x) => ({ ...x, [d]: b }))}
                    onSql={(sql) => (setUnten('sql'), setSqlVorgabe({ sql, n: Date.now() }))}
                    onDelegieren={(k) =>
                      setDelegieren({ titel: '', beschreibung: k.datei ? `In ${k.datei}${k.auswahlZeilen ? ` (Zeilen ${k.auswahlZeilen[0]}–${k.auswahlZeilen[1]})` : ''}:\n\n${k.auswahl ? `\`\`\`\n${k.auswahl.slice(0, 3000)}\n\`\`\`\n` : ''}` : '' })
                    }
                  />
                ) : (
                  <div className="editor-leer">
                    {baum.length ? <p>Öffne links eine Datei.</p> : <p>Der Ordner ist noch leer.</p>}
                    <button className="primary" onClick={() => void neueDatei(false)}>
                      Neue Datei anlegen …
                    </button>
                    <p className="small muted">F5 startet das Programm · Strg+S speichern · Tab übernimmt graue Vorschläge · Strg+I Frage zur Auswahl · Strg+Umschalt+E erklären · Strg+. Schnellkorrektur</p>
                  </div>
                )}
              </div>
              <div className={`unten ${unten ? 'offen' : ''}`}>
                <div className="unten-reiter">
                  {(['probleme', 'terminal', 'sql'] as UntenReiter[]).map((r) => (
                    <button key={r} className={`ghost ${unten === r ? 'active' : ''}`} onClick={() => setUnten(unten === r ? null : r)}>
                      {r === 'probleme' ? `Probleme${anzahlProbleme ? ` (${anzahlProbleme})` : ''}` : r === 'terminal' ? 'Ausgabe / Terminal' : 'SQL-Test'}
                    </button>
                  ))}
                </div>
                <div className="unten-inhalt" hidden={!unten}>
                  <div hidden={unten !== 'probleme'}>
                    <Probleme befunde={befunde} fokus={settings.fokusmodus} onSpringe={(d, b) => oeffnen(d, b.zeile)} />
                  </div>
                  <div hidden={unten !== 'terminal'}>
                    <Terminal vorgabe={terminalVorgabe} />
                  </div>
                  <div hidden={unten !== 'sql'}>
                    <SqlTest vorgabe={sqlVorgabe} datei={aktiv ?? undefined} />
                  </div>
                </div>
              </div>
            </main>
          </>
        ) : (
          <main className="mitte">
            <Board aufgaben={aufgaben} settings={settings} onMeldung={melden} onDateienGeaendert={dateienNeuLaden} onPlanen={planen} />
          </main>
        )}

        <Chat
          nachrichten={chat}
          laeuft={chatLaeuft}
          stream={stream}
          kontext={kontext}
          vorgabe={vorgabe}
          settings={settings}
          gedaechtnis={gedaechtnis}
          onSenden={fragen}
          onStopp={() => api.chatStopp()}
          onVorschlag={vorschlag}
          onBefehl={(b) => (setAnsicht('editor'), setUnten('terminal'), setTerminalVorgabe({ befehl: b, n: Date.now() }))}
          onAufgabe={aufgabeAnlegen}
          onPlanen={planen}
          onLeeren={async () => (await api.chatLeeren(), setChat([]))}
          onGedaechtnis={async (g) => setGedaechtnis(await api.gedaechtnisSetzen(g))}
          onStilErkennen={async () => setGedaechtnis(await api.stilErkennen())}
        />
      </div>

      {delegieren && (
        <div className="modal-hintergrund" onClick={() => setDelegieren(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3>Als Aufgabe delegieren</h3>
            <p className="small muted">Der Assistent arbeitet in einer eigenen Kopie. Du prüfst das Ergebnis und übernimmst es per Klick.</p>
            <input autoFocus value={delegieren.titel} onChange={(e) => setDelegieren({ ...delegieren, titel: e.target.value })} placeholder="Was soll erledigt werden?" />
            <textarea rows={8} className="mono" value={delegieren.beschreibung} onChange={(e) => setDelegieren({ ...delegieren, beschreibung: e.target.value })} />
            <div className="row">
              <span className="grow" />
              <button onClick={() => setDelegieren(null)}>Abbrechen</button>
              <button className="primary" disabled={!delegieren.titel.trim()} onClick={() => (void aufgabeAnlegen(delegieren.titel.trim(), delegieren.beschreibung), setDelegieren(null))}>
                Aufgabe anlegen
              </button>
            </div>
          </div>
        </div>
      )}
      {eingabeDlg && (
        <div className="modal-hintergrund" onClick={() => (eingabeDlg.fertig(null), setEingabeDlg(null))}>
          <form
            className="modal"
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => {
              e.preventDefault();
              eingabeDlg.fertig(eingabeDlg.wert);
              setEingabeDlg(null);
            }}
          >
            <h3>{eingabeDlg.titel}</h3>
            <input autoFocus value={eingabeDlg.wert} onChange={(e) => setEingabeDlg({ ...eingabeDlg, wert: e.target.value })} onKeyDown={(e) => e.key === 'Escape' && (eingabeDlg.fertig(null), setEingabeDlg(null))} />
            <div className="row">
              <span className="grow" />
              <button type="button" onClick={() => (eingabeDlg.fertig(null), setEingabeDlg(null))}>
                Abbrechen
              </button>
              <button className="primary" type="submit">
                OK
              </button>
            </div>
          </form>
        </div>
      )}
      {einstellungen && <Einstellungen settings={settings} onSettings={setSettings} onSchliessen={() => setEinstellungen(false)} />}
      {meldungsListe}
    </div>
  );
}
