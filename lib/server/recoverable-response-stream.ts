import { maxRecoverableBytes, type CompletedResponse, type SaveResponseRecovery } from './response-recovery';

const encoder = new TextEncoder();
const maxItems = 8192;
const outputIndex = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value < maxItems;
const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const outputItem = (value: unknown): value is Record<string, unknown> =>
  object(value) && typeof value.type === 'string';

function completeOutput(output: unknown): output is Record<string, unknown>[] {
  if (!Array.isArray(output) || !output.length || !output.every(outputItem)) return false;
  const ids = new Set<string>();
  for (const item of output) {
    if (item.type !== 'function_call') continue;
    if (typeof item.call_id !== 'string' || !item.call_id || ids.has(item.call_id) ||
        typeof item.name !== 'string' || !item.name || typeof item.arguments !== 'string' ||
        (item.status !== undefined && item.status !== 'completed')) return false;
    try { if (!object(JSON.parse(item.arguments))) return false; } catch { return false; }
    ids.add(item.call_id);
  }
  return true;
}

class ResponseCapture {
  private decoder = new TextDecoder('utf-8', { fatal: true });
  private buffer = '';
  private finished = false;
  private sparseInvalid = false;
  private done = new Map<number, Record<string, unknown>>();
  private pending = new Map<number, string>();
  private doneBytes = 0;
  private responseId?: string;
  result?: CompletedResponse;

  push(chunk: Uint8Array) {
    if (this.finished) return;
    try {
      this.buffer = (this.buffer + this.decoder.decode(chunk, { stream: true })).replaceAll('\r\n', '\n');
      let start = 0;
      for (let end = this.buffer.indexOf('\n\n'); end !== -1; end = this.buffer.indexOf('\n\n', start)) {
        if (end - start > maxRecoverableBytes) { this.stop(); return; }
        this.frame(this.buffer.slice(start, end));
        if (this.finished) return;
        start = end + 2;
      }
      this.buffer = this.buffer.slice(start);
      if (this.buffer.length > maxRecoverableBytes) this.stop();
    } catch { this.stop(); }
  }

  private stop() {
    this.finished = true;
    this.buffer = '';
    this.done.clear();
    this.pending.clear();
  }

  private frame(frame: string) {
    const data = frame.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
    if (!data || data === '[DONE]') return;
    const event: unknown = JSON.parse(data);
    if (!object(event) || typeof event.type !== 'string') { this.stop(); return; }
    const index = event.output_index;
    if (event.type === 'response.output_item.done' && !this.sparseInvalid) {
      if (!outputIndex(index) || !outputItem(event.item) || this.done.has(index)) this.sparseInvalid = true;
      else {
        this.doneBytes += encoder.encode(JSON.stringify(event.item)).byteLength;
        if (this.doneBytes > maxRecoverableBytes) this.sparseInvalid = true;
        else this.done.set(index, event.item);
      }
    } else if ((event.type === 'response.output_item.added' || event.type.startsWith('response.function_call_arguments.')) && !this.sparseInvalid) {
      const type = event.type === 'response.output_item.added'
        ? (object(event.item) ? event.item.type : undefined) : 'function_call';
      if (!outputIndex(index) || typeof type !== 'string' || (this.pending.has(index) && this.pending.get(index) !== type)) this.sparseInvalid = true;
      else this.pending.set(index, type);
    } else if (event.type === 'response.completed') {
      const response = event.response;
      if (object(response) && response.status === 'completed' &&
          typeof response.id === 'string' && /^resp_[A-Za-z0-9_-]{1,200}$/.test(response.id) &&
          (!this.responseId || this.responseId === response.id) &&
          (response.output === undefined || Array.isArray(response.output))) {
        let output = response.output;
        if (!output?.length && !this.sparseInvalid) {
          const entries = [...this.done].sort(([a], [b]) => a - b);
          if (entries.every(([index], position) => index === position) &&
              [...this.pending].every(([index, type]) => this.done.get(index)?.type === type)) {
            output = entries.map(([, item]) => item);
          }
        }
        if (completeOutput(output)) {
          this.result = {
            id: response.id, status: 'completed', output,
            ...(object(response.usage) ? { usage: response.usage } : {}),
          };
        }
      }
      this.stop();
    } else if (event.type === 'response.created' && object(event.response) && typeof event.response.id === 'string') {
      if (this.responseId && this.responseId !== event.response.id) this.stop();
      this.responseId = event.response.id;
    } else if (['response.failed', 'response.incomplete', 'response.cancelled', 'response.canceled', 'error'].includes(event.type)) {
      this.stop();
    }
    if (this.sparseInvalid) { this.done.clear(); this.pending.clear(); }
  }
}

// Keep the original metered stream alive after the HTTP client disconnects.
// While connected, normal backpressure applies and at most one chunk queues.
export function createRecoverableResponseStream(
  metered: ReadableStream<Uint8Array>, save: SaveResponseRecovery, upstreamSignal: AbortSignal, clientSignal: AbortSignal,
) {
  const reader = metered.getReader();
  const capture = new ResponseCapture();
  let detached = false;
  let wake: (() => void) | undefined;
  const resume = () => { const ready = wake; wake = undefined; ready?.(); };

  return new ReadableStream<Uint8Array>({
    start(controller) {
      const disconnected = () => {
        if (detached) return;
        detached = true;
        controller.close();
        resume();
      };
      upstreamSignal.addEventListener('abort', resume, { once: true });
      clientSignal.addEventListener('abort', disconnected, { once: true });
      if (clientSignal.aborted) disconnected();
      void (async () => {
        let error: unknown;
        try {
          for (;;) {
            if (!detached && !upstreamSignal.aborted && (controller.desiredSize ?? 0) <= 0) {
              await new Promise<void>(resolve => { wake = resolve; });
            }
            const chunk = await reader.read();
            if (chunk.done) break;
            capture.push(chunk.value);
            if (!detached && !upstreamSignal.aborted) controller.enqueue(chunk.value);
          }
        } catch (reason) {
          error = reason;
        } finally {
          upstreamSignal.removeEventListener('abort', resume);
          reader.releaseLock();
          try { await save(capture.result); } catch { /* The original response is still valid. */ }
          clientSignal.removeEventListener('abort', disconnected);
          if (!detached) {
            if (error !== undefined) controller.error(error);
            else controller.close();
          }
        }
      })();
    },
    pull() { resume(); },
    cancel() { detached = true; resume(); },
  });
}
