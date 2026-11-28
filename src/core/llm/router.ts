import type { ProviderConfig, Settings } from '../shared';
import { AnthropicProvider } from './anthropic';
import { OllamaProvider } from './ollama';
import { OpenAiProvider } from './openai';
import { ChatOptions, LlmError, LlmMessage, LlmProvider, LlmResponse } from './types';

export interface SecretStore {
  get(id: string): string | undefined;
  set(id: string, value: string | null): void;
  has(id: string): boolean;
}

export const DEFAULT_PROVIDERS: ProviderConfig[] = [
  { id: 'lokal', label: 'Lokal (Ollama, kostenlos)', type: 'ollama', baseUrl: 'http://127.0.0.1:11434', model: 'qwen2.5-coder:14b', enabled: true },
  { id: 'gemini', label: 'Google Gemini', type: 'openai', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: '', enabled: false },
  { id: 'openai', label: 'ChatGPT / OpenAI', type: 'openai', baseUrl: 'https://api.openai.com/v1', model: '', enabled: false },
  { id: 'claude', label: 'Claude (Anthropic)', type: 'anthropic', baseUrl: 'https://api.anthropic.com', model: '', enabled: false },
  { id: 'openrouter', label: 'OpenRouter', type: 'openai', baseUrl: 'https://openrouter.ai/api/v1', model: '', enabled: false },
  { id: 'deepseek', label: 'DeepSeek', type: 'openai', baseUrl: 'https://api.deepseek.com/v1', model: '', enabled: false },
];

/** Bevorzugte lokale Modelle, falls installiert (gut im Programmieren, können Werkzeuge nutzen). */
export const LOKALE_CHAT_MODELLE = ['qwen2.5-coder:32b', 'qwen3-coder:30b', 'qwen2.5-coder:14b', 'qwen3:14b', 'qwen2.5-coder:7b', 'qwen3:8b', 'qwen3:4b-instruct', 'qwen2.5-coder:3b', 'qwen3:4b'];
export const LOKALE_ERGAENZUNGS_MODELLE = ['qwen2.5-coder:1.5b', 'qwen2.5-coder:3b', 'qwen2.5-coder:7b', 'qwen2.5-coder:0.5b'];

export function waehleModell(installiert: string[], bevorzugt: string[]): string | undefined {
  const norm = (m: string) => (m.includes(':') ? m : `${m}:latest`);
  const set = new Set(installiert.map(norm));
  return bevorzugt.find((m) => set.has(norm(m)));
}

export function buildProvider(cfg: ProviderConfig, key: string | undefined): LlmProvider {
  if (cfg.type === 'ollama') return new OllamaProvider(cfg.id, cfg.label, cfg.baseUrl, cfg.model);
  if (!cfg.model) throw new LlmError(`Für „${cfg.label}“ ist noch kein Modell gewählt (Einstellungen → KI-Modelle).`);
  if (cfg.type === 'anthropic') return new AnthropicProvider(cfg.id, cfg.label, cfg.baseUrl, cfg.model, key ?? '');
  return new OpenAiProvider(cfg.id, cfg.label, cfg.baseUrl, cfg.model, key ?? '');
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      reject(new LlmError('Abgebrochen'));
    });
  });

/** Wählt das eingestellte KI-Modell und wiederholt bei Störungen. */
export class ModelRouter {
  /** Für Tests: eigene Anbieter einsetzen. */
  override: LlmProvider | null = null;
  overrideCompletion: ((prefix: string, suffix: string) => Promise<string>) | null = null;

  constructor(private settings: () => Settings, private secrets: SecretStore) {}

  config(id: string): ProviderConfig | undefined {
    return this.settings().providers.find((p) => p.id === id);
  }

  chatConfig(): ProviderConfig {
    const s = this.settings();
    const cfg = this.config(s.chatProvider);
    if (cfg?.enabled) return cfg;
    const any = s.providers.find((p) => p.enabled);
    if (!any) throw new LlmError('Kein KI-Modell eingeschaltet. Bitte unter Einstellungen → KI-Modelle eines einschalten.');
    return any;
  }

  provider(): LlmProvider {
    if (this.override) return this.override;
    const cfg = this.chatConfig();
    return buildProvider(cfg, this.secrets.get(cfg.id));
  }

  async chat(messages: LlmMessage[], opts: ChatOptions = {}): Promise<LlmResponse> {
    const provider = this.provider();
    let lastErr: unknown;
    for (let attempt = 0; attempt < 4; attempt++) {
      let streamed = false;
      const onToken = opts.onToken
        ? (t: string) => {
            streamed = true;
            opts.onToken!(t);
          }
        : undefined;
      try {
        const res = await provider.chat(messages, { ...opts, onToken });
        if (opts.onToken && !streamed && res.text) opts.onToken(res.text);
        return res;
      } catch (e) {
        lastErr = e;
        if (opts.signal?.aborted) throw new LlmError('Abgebrochen');
        if (!(e instanceof LlmError) || !e.retryable || streamed) throw e;
        await sleep(1500 * 2 ** attempt, opts.signal);
      }
    }
    throw lastErr;
  }

  /** Graue Vorschläge: lokal per Fill-in-the-Middle, sonst über den Chat. */
  async complete(prefix: string, suffix: string, sprache: string, signal?: AbortSignal): Promise<string> {
    if (this.overrideCompletion) return this.overrideCompletion(prefix, suffix);
    const s = this.settings();
    const cfg = this.config(s.completionProvider);
    if (cfg?.enabled && cfg.type === 'ollama') {
      const p = new OllamaProvider(cfg.id, cfg.label, cfg.baseUrl, s.completionModel || cfg.model);
      return bereinigeErgaenzung(await p.fillIn(prefix.slice(-6000), suffix.slice(0, 2000), signal), suffix);
    }
    const res = await this.chat(
      [
        {
          role: 'system',
          content: `Du bist eine Code-Autovervollständigung für ${sprache}. Antworte NUR mit dem Code, der an der Stelle <CURSOR> eingefügt werden soll – ohne Erklärung, ohne Markdown, höchstens 6 Zeilen.`,
        },
        { role: 'user', content: `${prefix.slice(-3000)}<CURSOR>${suffix.slice(0, 1000)}` },
      ],
      { temperature: 0.1, maxTokens: 120, signal },
    );
    return bereinigeErgaenzung(res.text, suffix);
  }
}

export function bereinigeErgaenzung(text: string, suffix: string): string {
  let t = text.replace(/^```[a-z]*\n?/i, '').replace(/\n?```\s*$/, '');
  t = t.replace(/<\|[a-z_]+\|>/g, '');
  const nextLine = suffix.split('\n').find((l) => l.trim())?.trim();
  if (nextLine) {
    const idx = t.split('\n').findIndex((l, i) => i > 0 && l.trim() === nextLine);
    if (idx > 0) t = t.split('\n').slice(0, idx).join('\n');
  }
  return t.replace(/\s+$/, (m) => (m.includes('\n') ? '' : m));
}
