import { requireAdmin } from '@/lib/server/auth';
import { noStoreJson, openAiError, readSafeInteger } from '@/lib/server/http';
import { listUncertainRequests } from '@/lib/server/quota';

export async function GET(request: Request) {
  try {
    await requireAdmin(request);
    const rawLimit = new URL(request.url).searchParams.get('limit');
    const limit =
      rawLimit === null
        ? 100
        : readSafeInteger(Number(rawLimit), 'limit', 1, 200);
    return noStoreJson({ requests: await listUncertainRequests(limit) });
  } catch (error) {
    return openAiError(error);
  }
}
