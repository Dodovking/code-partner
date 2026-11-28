import { ChatOptions, LlmError, LlmMessage, LlmProvider, LlmResponse, parseTextToolCalls, postJson } from './types';

export class AnthropicProvider implements LlmProvider {
  constructor(readonly id: string, readonly label: string, private baseUrl: string, private model: string, private apiKey: string) {}

  private headers(): Record<string, string> {
    return { 'x-api-key': this.apiKey, 'anthropic-version': '2023-06-01' };
  }

  async chat(messages: LlmMessage[], opts: ChatOptions = {}): Promise<LlmResponse> {
    const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
    const out: any[] = [];
    for (const m of messages) {
      if (m.role === 'system') continue;
      let block: any;
      if (m.role === 'tool') {
        block = { role: 'user', content: [{ type: 'tool_result', tool_use_id: m.toolCallId, content: m.content }] };
      } else if (m.role === 'assistant') {
        const content: any[] = [];
        if (m.content) content.push({ type: 'text', text: m.content });
        for (const c of m.toolCalls ?? []) content.push({ type: 'tool_use', id: c.id, name: c.name, input: c.args });
        block = { role: 'assistant', content: content.length ? content : [{ type: 'text', text: '…' }] };
      } else {
        const content: any[] = (m.images ?? []).map((i) => ({ type: 'image', source: { type: 'base64', media_type: i.mime, data: i.base64 } }));
        content.push({ type: 'text', text: m.content || '…' });
        block = { role: 'user', content };
      }
      const prev = out[out.length - 1];
      if (prev && prev.role === block.role) prev.content.push(...block.content);
      else out.push(block);
    }
    const body: Record<string, unknown> = { model: this.model, max_tokens: opts.maxTokens ?? 8192, messages: out };
    if (system) body.system = opts.json ? `${system}\n\nAntworte ausschließlich mit gültigem JSON.` : system;
    if (opts.temperature !== undefined) body.temperature = opts.temperature;
    if (opts.tools?.length) body.tools = opts.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters }));
    const data = await postJson(`${this.baseUrl.replace(/\/$/, '')}/v1/messages`, body, this.headers(), opts.signal);
    if (!Array.isArray(data.content)) throw new LlmError('Leere Antwort von Claude', undefined, true);
    const text = data.content.filter((c: any) => c.type === 'text').map((c: any) => c.text).join('\n');
    let toolCalls = data.content.filter((c: any) => c.type === 'tool_use').map((c: any) => ({ id: c.id, name: c.name, args: c.input ?? {} }));
    if (toolCalls.length === 0 && opts.tools?.length) toolCalls = parseTextToolCalls(text, opts.tools.map((t) => t.name));
    return { text, toolCalls, usage: { input: data.usage?.input_tokens ?? 0, output: data.usage?.output_tokens ?? 0 } };
  }

  async listModels(): Promise<string[]> {
    const res = await fetch(`${this.baseUrl.replace(/\/$/, '')}/v1/models?limit=100`, { headers: this.headers() });
    if (!res.ok) throw new LlmError(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`, res.status);
    const data: any = await res.json();
    return (data.data ?? []).map((m: any) => m.id);
  }
}
