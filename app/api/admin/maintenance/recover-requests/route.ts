import { requireAdmin } from '@/lib/server/auth';
import { getIntegerSetting } from '@/lib/server/env';
import { noStoreJson, openAiError } from '@/lib/server/http';
import { recoverStaleRequests } from '@/lib/server/quota';

export async function POST(request: Request) {
  try {
    await requireAdmin(request);
    const now = Date.now();
    const upstreamTimeoutMs = getIntegerSetting(
      'UPSTREAM_TIMEOUT_MS',
      600_000,
      10_000,
      900_000,
    );
    return noStoreJson(
      await recoverStaleRequests({
        reservedBefore: now - 5 * 60_000,
        // The recovery lease must outlive the longest permitted upstream call.
        inflightBefore: now - upstreamTimeoutMs - 5 * 60_000,
      }),
    );
  } catch (error) {
    return openAiError(error);
  }
}
