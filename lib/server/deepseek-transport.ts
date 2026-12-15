import { AsyncLocalStorage } from 'node:async_hooks';
import { channel } from 'node:diagnostics_channel';
import { Agent, buildConnector } from 'undici';

const transient = new Set(['EAI_AGAIN', 'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT']);

export function retryHandshake(connect: ReturnType<typeof buildConnector>): ReturnType<typeof buildConnector> {
  return (options, callback) => connect(options, (error, socket) => {
    if (!error) return callback(null, socket!);
    if (!transient.has((error as NodeJS.ErrnoException).code ?? '')) return callback(error, null);
    // Undici has not received a socket yet, so no HTTP request can have been sent.
    connect(options, callback);
  });
}

const dispatcher = new Agent({ connect: retryHandshake(buildConnector({ timeout: 10000 })) });
const clock = () => Math.round(performance.now());
export class DeepSeekTiming {
  private start = clock();
  private marks: Record<string, number> = {};
  private logged = false;
  constructor(private id: string) {}
  mark(name: string) { if (!(name in this.marks)) this.marks[name] = clock() - this.start; }
  finish(outcome: string, error?: unknown) {
    if (this.logged) return;
    this.logged = true;
    const e = error as { code?: string; cause?: { code?: string } } | undefined;
    const code = e?.cause?.code ?? e?.code;
    console.info(JSON.stringify({ event: 'deepseek_transport', request: this.id, outcome,
      networkCode: code && /^(E[A-Z0-9_]{2,40}|UND_ERR_[A-Z_]{1,40})$/.test(code) ? code : undefined,
      elapsedMs: clock() - this.start, ...this.marks }));
  }
}
const scope = new AsyncLocalStorage<DeepSeekTiming>();
const pending = new WeakMap<object, DeepSeekTiming>();
channel('undici:request:create').subscribe((event: unknown) => {
  const timing = scope.getStore();
  if (timing) pending.set((event as { request: object }).request, timing);
});
channel('undici:request:bodySent').subscribe((event: unknown) => {
  pending.get((event as { request: object }).request)?.mark('bodySentMs');
});
export function deepSeekFetch(request: Request, timing: DeepSeekTiming) {
  return scope.run(timing, () => fetch(request, { dispatcher } as RequestInit));
}
