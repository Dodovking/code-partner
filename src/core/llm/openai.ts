import { ChatOptions, LlmError, LlmMessage, LlmProvider, LlmResponse, parseTextToolCalls, postJson, safeJson } from './types';

/** OpenAI-kompatible Schnittstelle: OpenAI, DeepSeek, Gemini (OpenAI-Modus), OpenRouter, LM Studio … */
export class OpenAiProvider implements LlmProvider {
  constructor(readonly id: string, readonly label: string, private baseUrl: string, private model: string, private apiKey: string) {}

  private headers(): Record<string, string> {
    return this.apiKey ? { authorization: `Bearer ${this.apiKey}` } : {};
  }

  async chat(messages: LlmMessage[], opts: ChatOptions = {}): Promise<LlmResponse> {
    const body: Record<string, unknown> = {
      model: this.model,
      messages: messages.map((m) => {
        if (m.role === 'tool') return { role: 'tool', tool_call_id: m.toolCallId, content: m.content };
        if (m.role === 'assistant' && m.toolCalls?.length) {
          return {
            role: 'assistant',
            content: m.content || null,
            tool_calls: m.toolCalls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args) } })),
          };
        }
        if (m.images?.length) {
          return {
            role: m.role,
            content: [
              { type: 'text', text: m.content },
              ...m.images.map((i) => ({ type: 'image_url', image_url: { url: `data:${i.mime};base64,${i.base64}` } })),
            ],
          };
        }
        return { role: m.role, content: m.content };
      }),
    };
    if (opts.temperature !== undefined) body.temperature = opts.temperature;
    if (opts.maxTokens) body.max_tokens = opts.maxTokens;
    if (opts.tools?.length) {
      body.tools = opts.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }));
    }
    if (opts.json) body.response_format = { type: 'json_object' };
    const data = await postJson(`${this.baseUrl.replace(/\/$/, '')}/chat/completions`, body, this.headers(), opts.signal);
    const msg = data.choices?.[0]?.message;
    if (!msg) throw new LlmError('Leere Antwort vom KI-Dienst', undefined, true);
    const text: string = typeof msg.content === 'string' ? msg.content : '';
    let toolCalls = (msg.tool_calls ?? []).map((c: any) => ({ id: c.id, name: c.function?.name, args: safeJson(c.function?.arguments ?? '{}') }));
    if (toolCalls.length === 0 && opts.tools?.length) toolCalls = parseTextToolCalls(text, opts.tools.map((t) => t.name));
    return { text, toolCalls, usage: { input: data.usage?.prompt_tokens ?? 0, output: data.usage?.completion_tokens ?? 0 } };
  }

  async listModels(): Promise<string[]> {
    const res = await fetch(`${this.baseUrl.replace(/\/$/, '')}/models`, { headers: this.headers() });
    if (!res.ok) throw new LlmError(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`, res.status);
    const data: any = await res.json();
    return (data.data ?? []).map((m: any) => String(m.id).replace(/^models\//, '')).sort();
  }
}
