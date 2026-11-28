import { ChatOptions, LlmError, LlmMessage, LlmProvider, LlmResponse, newCallId, parseTextToolCalls, postJson } from './types';

export class OllamaProvider implements LlmProvider {
  constructor(readonly id: string, readonly label: string, private baseUrl: string, private model: string, private numCtx = 32768) {}

  async chat(messages: LlmMessage[], opts: ChatOptions = {}): Promise<LlmResponse> {
    const body: Record<string, unknown> = {
      model: this.model,
      stream: false,
      think: false,
      messages: messages.map((m) => ({
        role: m.role,
        content: m.content,
        ...(m.images?.length ? { images: m.images.map((i) => i.base64) } : {}),
        ...(m.toolCalls?.length ? { tool_calls: m.toolCalls.map((c) => ({ function: { name: c.name, arguments: c.args } })) } : {}),
        ...(m.role === 'tool' && m.toolName ? { tool_name: m.toolName } : {}),
      })),
      options: { num_ctx: this.numCtx, temperature: opts.temperature ?? 0.2, num_predict: opts.maxTokens ?? (opts.json ? 4096 : 8192) },
    };
    if (opts.tools?.length) {
      body.tools = opts.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }));
    }
    if (opts.json) body.format = 'json';
    if (/qwen3/i.test(this.model)) {
      const msgs = body.messages as { role: string; content: string }[];
      const last = [...msgs].reverse().find((m) => m.role === 'user');
      if (last && !last.content.includes('/no_think')) last.content += '\n/no_think';
    }
    let data: any;
    const stream = Boolean(opts.onToken && !opts.tools?.length);
    try {
      data = stream ? await this.stream(body, opts) : await postJson(`${this.baseUrl.replace(/\/$/, '')}/api/chat`, body, {}, opts.signal);
    } catch (e) {
      if (e instanceof LlmError && /does not support thinking/i.test(e.message)) {
        delete body.think;
        data = stream ? await this.stream(body, opts) : await postJson(`${this.baseUrl.replace(/\/$/, '')}/api/chat`, body, {}, opts.signal);
      } else if (e instanceof LlmError && e.status === 404) {
        throw new LlmError(`Das lokale Modell „${this.model}“ ist nicht installiert. Lade es unter Einstellungen → KI-Modelle herunter.`, 404);
      } else if (e instanceof LlmError && e.status === undefined && !/Abgebrochen/.test(e.message)) {
        throw new LlmError('Ollama läuft nicht. Bitte Ollama starten (oder unter Einstellungen installieren).', undefined, true);
      } else throw e;
    }
    if (process.env.CODEPARTNER_DEBUG) {
      console.error(`[ollama] ${this.model}: ${data.eval_count ?? '?'} Tokens in ${((data.total_duration ?? 0) / 1e9).toFixed(1)} s (${data.done_reason ?? '?'})`);
    }
    const msg = data.message ?? {};
    const text: string = (msg.content ?? '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
    let toolCalls = (msg.tool_calls ?? []).map((c: any) => ({
      id: newCallId(),
      name: c.function?.name,
      args: typeof c.function?.arguments === 'string' ? JSON.parse(c.function.arguments || '{}') : c.function?.arguments ?? {},
    }));
    if (toolCalls.length === 0 && opts.tools?.length) toolCalls = parseTextToolCalls(text, opts.tools.map((t) => t.name));
    return { text, toolCalls, usage: { input: data.prompt_eval_count ?? 0, output: data.eval_count ?? 0 } };
  }

  private async stream(body: Record<string, unknown>, opts: ChatOptions): Promise<any> {
    const res = await fetch(`${this.baseUrl.replace(/\/$/, '')}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...body, stream: true }),
      signal: opts.signal,
    }).catch((e) => {
      if (opts.signal?.aborted) throw new LlmError('Abgebrochen');
      throw new LlmError(`Verbindung fehlgeschlagen: ${(e as Error).message}`);
    });
    if (!res.ok || !res.body) {
      const text = await res.text();
      throw new LlmError(`HTTP ${res.status}: ${text.slice(0, 400)}`, res.status, res.status >= 500);
    }
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    let content = '';
    let gesendet = 0;
    let last: any = {};
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        const ev = JSON.parse(line);
        if (ev.error) throw new LlmError(ev.error);
        const piece: string = ev.message?.content ?? '';
        if (piece) {
          content += piece;
          const sichtbar = content.replace(/<think>[\s\S]*?(<\/think>\s*|$)/g, '');
          if (sichtbar.length > gesendet && !/^\s*<t?h?i?n?k?$/.test(sichtbar)) {
            opts.onToken?.(sichtbar.slice(gesendet));
            gesendet = sichtbar.length;
          }
        }
        last = ev;
      }
    }
    return { ...last, message: { role: 'assistant', content } };
  }

  /** Ergänzung mitten im Code (Fill-in-the-Middle) für die grauen Vorschläge. */
  async fillIn(prefix: string, suffix: string, signal?: AbortSignal, model = this.model): Promise<string> {
    const data = await postJson(
      `${this.baseUrl.replace(/\/$/, '')}/api/generate`,
      { model, prompt: prefix, suffix, stream: false, options: { temperature: 0.1, num_predict: 96, stop: ['\n\n\n'] }, keep_alive: '30m' },
      {},
      signal,
      30_000,
    );
    return String(data.response ?? '');
  }

  async listModels(): Promise<string[]> {
    const res = await fetch(`${this.baseUrl.replace(/\/$/, '')}/api/tags`);
    if (!res.ok) throw new LlmError(`HTTP ${res.status}`);
    const data: any = await res.json();
    return (data.models ?? []).map((m: any) => m.name);
  }

  async pull(model: string, onProgress: (text: string) => void, signal?: AbortSignal): Promise<void> {
    const res = await fetch(`${this.baseUrl.replace(/\/$/, '')}/api/pull`, {
      method: 'POST',
      body: JSON.stringify({ model, stream: true }),
      signal,
    });
    if (!res.ok || !res.body) throw new LlmError(`Download fehlgeschlagen: HTTP ${res.status}`);
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        const ev = JSON.parse(line);
        if (ev.error) throw new LlmError(ev.error);
        const pct = ev.total ? ` ${Math.round((ev.completed / ev.total) * 100)} %` : '';
        onProgress(`${ev.status}${pct}`);
      }
    }
  }
}
