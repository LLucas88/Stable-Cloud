import type { DeepSeekTiming } from './deepseek-transport';
import { OpenAiSseMeter } from '@/lib/core/sse';

import { markUncertain, settleRequest, type ReservedRequest } from './quota';

export function createMeteredSseStream(
  upstreamBody: ReadableStream<Uint8Array>,
  reservation: ReservedRequest,
  maxFrameCharacters?: number,
  timing?: DeepSeekTiming,
) {
  const reader = upstreamBody.getReader();
  const meter = new OpenAiSseMeter(maxFrameCharacters, timing ? name => timing.mark(name) : undefined);
  let finalized = false;

  async function finalize() {
    if (finalized) return;
    finalized = true;
    const { usage, upstreamRequestId } = meter.finish();
    if (usage) {
      try {
        await settleRequest(reservation, usage, upstreamRequestId);
        return;
      } catch {
        // If a provider reports usage outside the reserved upper bound, keep the
        // request conservative and flag it for reconciliation.
      }
    }
    await markUncertain(
      reservation,
      usage ? 'settlement_failed' : 'usage_missing',
    );
  }

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const chunk = await reader.read();
        if (chunk.done) {
          await finalize();
          timing?.finish('stream_end');
          controller.close();
          return;
        }
        meter.push(chunk.value);
        controller.enqueue(chunk.value);
      } catch (error) {
        timing?.finish('stream_error', error);
        try {
          await finalize();
        } finally {
          controller.error(error);
        }
      }
    },
    async cancel(reason) {
      timing?.finish('downstream_cancel');
      try {
        await reader.cancel(reason);
      } finally {
        await finalize();
      }
    },
  });
}
