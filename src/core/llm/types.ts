export interface LlmToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

export interface LlmMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  images?: { mime: string; base64: string }[];
  toolCalls?: LlmToolCall[];
  toolCallId?: string;
  toolName?: string;
}

export interface LlmTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface LlmResponse {
  text: string;
  toolCalls: LlmToolCall[];
  usage: { input: number; output: number };
}

export interface ChatOptions {
  tools?: LlmTool[];
  json?: boolean;
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
  /** Antwort Stück für Stück (nur ohne Werkzeuge). */
  onToken?: (text: string) => void;
}

export interface LlmProvider {
  readonly id: string;
  readonly label: string;
  chat(messages: LlmMessage[], opts?: ChatOptions): Promise<LlmResponse>;
  listModels(): Promise<string[]>;
}

export class LlmError extends Error {
  constructor(message: string, readonly status?: number, readonly retryable = false) {
    super(message);
  }
}

let counter = 0;
export function newCallId(): string {
  counter += 1;
  return `call_${Date.now().toString(36)}_${counter}`;
}

/** Holt Tool-Aufrufe aus Freitext, falls ein Modell keine echten Tool-Calls liefert. */
export function parseTextToolCalls(text: string, toolNames: string[]): LlmToolCall[] {
  const calls: LlmToolCall[] = [];
  const candidates: string[] = [];
  const fence = /```(?:json|tool)?\s*([\s\S]*?)```/g;
  let m: RegExpExecArray | null;
  while ((m = fence.exec(text))) candidates.push(m[1]);
  const tagged = /<tool_call>([\s\S]*?)<\/tool_call>/g;
  while ((m = tagged.exec(text))) candidates.push(m[1]);
  if (candidates.length === 0 && text.trim().startsWith('{')) candidates.push(text.trim());
  for (const c of candidates) {
    try {
      const parsed = JSON.parse(c.trim());
      const list = Array.isArray(parsed) ? parsed : [parsed];
      for (const p of list) {
        const name = p?.name ?? p?.tool ?? p?.function?.name;
        const args = p?.arguments ?? p?.args ?? p?.parameters ?? p?.function?.arguments ?? {};
        if (typeof name === 'string' && toolNames.includes(name)) {
          calls.push({ id: newCallId(), name, args: typeof args === 'string' ? safeJson(args) : args });
        }
      }
    } catch {
      /* kein JSON */
    }
  }
  return calls;
}

export function safeJson(s: string): Record<string, unknown> {
  try {
    const v = JSON.parse(s);
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}

/** Erstes JSON-Objekt aus einer Modellantwort lesen (auch wenn Text drumherum steht). */
export function extractJson<T = unknown>(text: string): T | null {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
  const body = fenced ? fenced[1] : text;
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(body.slice(start, end + 1)) as T;
  } catch {
    return null;
  }
}

export async function postJson(url: string, body: unknown, headers: Record<string, string>, signal?: AbortSignal, timeoutMs = 600_000): Promise<any> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error('Zeitüberschreitung')), timeoutMs);
  const onAbort = () => ctrl.abort(signal?.reason);
  signal?.addEventListener('abort', onAbort);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    const text = await res.text();
    if (!res.ok) {
      const retryable = res.status === 429 || res.status >= 500;
      throw new LlmError(`HTTP ${res.status}: ${text.slice(0, 400)}`, res.status, retryable);
    }
    return JSON.parse(text);
  } catch (e) {
    if (e instanceof LlmError) throw e;
    if (signal?.aborted) throw new LlmError('Abgebrochen');
    throw new LlmError(`Verbindung fehlgeschlagen: ${(e as Error).message}`, undefined, true);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}
