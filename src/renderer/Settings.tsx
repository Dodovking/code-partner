import { useEffect, useState } from 'react';
import type { ProviderConfig, Settings } from '../core/shared';
import { api } from './api';

const EMPFOHLEN = [
  { model: 'qwen2.5-coder:1.5b', text: 'für graue Vorschläge (klein, schnell, ~1 GB)' },
  { model: 'qwen2.5-coder:7b', text: 'Chat & Aufgaben, ab 8 GB Grafikspeicher (~5 GB)' },
  { model: 'qwen2.5-coder:14b', text: 'Chat & Aufgaben, ab 12–16 GB Grafikspeicher (~9 GB)' },
  { model: 'qwen3:4b-instruct', text: 'Chat & Aufgaben für schwächere Rechner (~2,5 GB)' },
];

const KEY_LINKS: Record<string, string> = {
  gemini: 'https://aistudio.google.com/app/apikey',
  openai: 'https://platform.openai.com/api-keys',
  claude: 'https://console.anthropic.com/settings/keys',
  openrouter: 'https://openrouter.ai/keys',
  deepseek: 'https://platform.deepseek.com/api_keys',
};

function Anbieter({ p, onSettings }: { p: ProviderConfig; onSettings: (s: Settings) => void }) {
  const [key, setKey] = useState('');
  const [modelle, setModelle] = useState<string[]>([]);
  const [test, setTest] = useState('');
  const laden = () => api.modelle(p.id).then(setModelle).catch(() => setModelle([]));
  useEffect(() => {
    if (p.type === 'ollama' || p.hasKey) void laden();
  }, [p.id, p.hasKey]);
  const setzen = async (patch: Partial<ProviderConfig>) => {
    const s = await api.settings();
    onSettings(await api.settingsSetzen({ providers: s.providers.map((x) => (x.id === p.id ? { ...x, ...patch } : x)) }));
  };
  return (
    <div className="anbieter">
      <div className="row">
        <label className="row grow">
          <input type="checkbox" checked={p.enabled} onChange={(e) => setzen({ enabled: e.target.checked })} />
          <b>{p.label}</b>
          {p.type === 'ollama' && <span className="badge mint">kostenlos, lokal</span>}
          {p.hasKey && <span className="badge">Schlüssel gespeichert</span>}
        </label>
        <button className="soft" onClick={async () => setTest(await api.modellTesten(p.id))}>
          Testen
        </button>
      </div>
      {test && <div className="small">{test}</div>}
      {p.type !== 'ollama' && (
        <div className="row">
          <input className="grow" type="password" value={key} onChange={(e) => setKey(e.target.value)} placeholder={p.hasKey ? '•••••••• (neu eingeben zum Ersetzen)' : 'API-Schlüssel'} />
          <button disabled={!key.trim()} onClick={async () => (onSettings(await api.schluessel(p.id, key)), setKey(''))}>
            Speichern
          </button>
          {p.hasKey && (
            <button className="ghost" onClick={async () => onSettings(await api.schluessel(p.id, null))}>
              Entfernen
            </button>
          )}
          {KEY_LINKS[p.id] && (
            <button className="link" onClick={() => api.extern(KEY_LINKS[p.id])}>
              Schlüssel holen
            </button>
          )}
        </div>
      )}
      <div className="row">
        <span className="small muted">Modell</span>
        <input className="grow" list={`m-${p.id}`} value={p.model} onChange={(e) => setzen({ model: e.target.value })} />
        <datalist id={`m-${p.id}`}>
          {modelle.map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>
      </div>
    </div>
  );
}

export function Einstellungen({ settings, onSettings, onSchliessen }: { settings: Settings; onSettings: (s: Settings) => void; onSchliessen: () => void }) {
  const [download, setDownload] = useState<Record<string, string>>({});
  const [lokal, setLokal] = useState<string[]>([]);
  const setzen = async (patch: Partial<Settings>) => onSettings(await api.settingsSetzen(patch));
  const aktiv = settings.providers.filter((p) => p.enabled);
  const ollama = settings.providers.find((p) => p.type === 'ollama');

  useEffect(() => {
    if (ollama) void api.modelle(ollama.id).then(setLokal).catch(() => setLokal([]));
    return api.on((e) => {
      if (e.typ === 'modell-download') {
        setDownload((d) => ({ ...d, [e.daten.model]: e.daten.text }));
        if (e.daten.fertig && ollama) void api.modelle(ollama.id).then(setLokal);
      }
    });
  }, []);

  return (
    <div className="modal-hintergrund" onClick={onSchliessen}>
      <div className="modal einstellungen" onClick={(e) => e.stopPropagation()}>
        <div className="row">
          <h2 className="grow">Einstellungen</h2>
          <button className="ghost icon" onClick={onSchliessen}>
            ×
          </button>
        </div>

        <h3>Arbeitsweise</h3>
        <label className="schalter">
          <input type="checkbox" checked={settings.ghostText} onChange={(e) => setzen({ ghostText: e.target.checked })} />
          <span>
            <b>Graue Vorschläge beim Tippen</b>
            <span className="small muted"> – mit Tab übernehmen</span>
          </span>
        </label>
        <label className="schalter">
          <input type="checkbox" checked={settings.lernmodus} onChange={(e) => setzen({ lernmodus: e.target.checked })} />
          <span>
            <b>Lernmodus</b>
            <span className="small muted"> – der Assistent erklärt zu jedem Vorschlag das Warum</span>
          </span>
        </label>
        <label className="schalter">
          <input type="checkbox" checked={settings.fokusmodus} onChange={(e) => setzen({ fokusmodus: e.target.checked })} />
          <span>
            <b>Fokusmodus</b>
            <span className="small muted"> – nur wichtige Hinweise, keine Stil-Tipps</span>
          </span>
        </label>
        <label className="schalter">
          <input type="checkbox" checked={settings.kiPruefungBeimSpeichern} onChange={(e) => setzen({ kiPruefungBeimSpeichern: e.target.checked })} />
          <span>
            <b>KI-Prüfung beim Speichern</b>
            <span className="small muted"> – zusätzliche Randhinweise vom Modell (kostet Rechenzeit)</span>
          </span>
        </label>
        <label className="schalter">
          <input type="checkbox" checked={settings.autoStart} onChange={(e) => setzen({ autoStart: e.target.checked })} />
          <span>
            <b>Aufgaben automatisch starten</b>
          </span>
        </label>
        <div className="row">
          <span>Gleichzeitig laufende Aufgaben</span>
          <input type="number" min={1} max={8} value={settings.maxParallel} onChange={(e) => setzen({ maxParallel: Math.max(1, Math.min(8, Number(e.target.value) || 1)) })} style={{ width: 70 }} />
          <span className="grow" />
          <span>Design</span>
          <select value={settings.theme} onChange={(e) => setzen({ theme: e.target.value as Settings['theme'] })}>
            <option value="dunkel">Dunkel</option>
            <option value="hell">Hell</option>
          </select>
        </div>

        <h3>KI-Modelle</h3>
        <div className="row">
          <span>Chat & Aufgaben</span>
          <select value={settings.chatProvider} onChange={(e) => setzen({ chatProvider: e.target.value })}>
            {aktiv.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label} ({p.model || '–'})
              </option>
            ))}
          </select>
          <span>Graue Vorschläge</span>
          <select value={settings.completionProvider} onChange={(e) => setzen({ completionProvider: e.target.value })}>
            {aktiv.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
          {settings.completionProvider === ollama?.id && (
            <input list="lokale" value={settings.completionModel} onChange={(e) => setzen({ completionModel: e.target.value })} placeholder="Modell" />
          )}
          <datalist id="lokale">
            {lokal.map((m) => (
              <option key={m} value={m} />
            ))}
          </datalist>
        </div>
        {ollama && (
          <div className="empfohlen">
            <div className="small muted">Lokale Modelle (Ollama) – {lokal.length ? `installiert: ${lokal.join(', ')}` : 'noch keine installiert oder Ollama läuft nicht'}</div>
            {EMPFOHLEN.map((e) => (
              <div key={e.model} className="row">
                <code>{e.model}</code>
                <span className="small muted grow">{e.text}</span>
                {lokal.includes(e.model) ? (
                  <span className="ok small">✔ installiert</span>
                ) : download[e.model] && download[e.model] !== 'fertig' && !download[e.model].startsWith('Fehler') ? (
                  <span className="small">{download[e.model]}</span>
                ) : (
                  <button className="soft" onClick={() => api.modellLaden(e.model)}>
                    Herunterladen
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
        {settings.providers.map((p) => (
          <Anbieter key={p.id} p={p} onSettings={onSettings} />
        ))}
        <div className="row small muted">
          <span className="grow">API-Schlüssel werden verschlüsselt auf diesem Rechner gespeichert.</span>
          <button className="link" onClick={() => api.logOeffnen()}>
            Datenordner öffnen
          </button>
        </div>
      </div>
    </div>
  );
}
