import { normalizeUsage, type Usage } from './gateway.ts';

export class OpenAiSseMeter {
  private readonly decoder = new TextDecoder();
  private buffer = '';
  private discardingFrame = false;

  constructor(private readonly maxFrameCharacters = Infinity, private readonly mark?: (name: string) => void) {}
  private observedUsage: Usage | null = null;
  private observedRequestId: string | undefined;

  push(chunk: Uint8Array) {
    this.inspectText(this.decoder.decode(chunk, { stream: true }), false);
  }

  finish() {
    this.inspectText(this.decoder.decode(), true);
    return this.result();
  }

  result() {
    return {
      usage: this.observedUsage,
      upstreamRequestId: this.observedRequestId,
    };
  }

  private inspectText(text: string, flush: boolean) {
    this.buffer += text;
    this.buffer = this.buffer.replaceAll('\r\n', '\n');
    const events = this.buffer.split('\n\n');
    this.buffer = flush ? '' : (events.pop() ?? '');
    if (this.discardingFrame && events.length) { events.shift(); this.discardingFrame = false; }
    if (this.buffer.length > this.maxFrameCharacters) {
      this.buffer = this.buffer.slice(-3);
      this.discardingFrame = true;
    }
    for (const event of events) if (event.length <= this.maxFrameCharacters) this.inspectEvent(event);
  }

  private inspectEvent(event: string) {
    for (const line of event.split('\n')) {
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (!data || data === '[DONE]') continue;
      try {
        const payload = JSON.parse(data) as Record<string, unknown>;
        if (this.mark && Array.isArray(payload.choices)) {
          const delta = payload.choices[0]?.delta;
          if (typeof delta?.reasoning_content === 'string' && delta.reasoning_content) this.mark('firstReasoningMs');
          if (typeof delta?.content === 'string' && delta.content) this.mark('firstTextMs');
          if (delta?.tool_calls?.length) this.mark('firstToolMs');
        }
        if (typeof payload.id === 'string') {
          this.observedRequestId = payload.id;
        }
        if (payload.usage != null) this.observedUsage = normalizeUsage(payload.usage);
        if (['response.completed','response.incomplete','response.failed'].includes(String(payload.type)) && payload.response && typeof payload.response === 'object') {
          const r = payload.response as Record<string, unknown>;
          if (typeof r.id === 'string') this.observedRequestId = r.id;
          if (r.usage != null) this.observedUsage = normalizeUsage(r.usage);
        }
      } catch {
        // Forward-compatible: ignore comments and provider-specific non-JSON data.
      }
    }
  }
}
