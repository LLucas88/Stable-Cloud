import { requireAdmin } from '@/lib/server/auth';
import {
  AppError,
  assertRecord,
  openAiError,
  noStoreJson,
  readJson,
  readRequiredString,
  readSafeInteger,
} from '@/lib/server/http';
import { reconcileUncertainRequest } from '@/lib/server/quota';

export async function POST(request: Request) {
  try {
    const actor = await requireAdmin(request);
    const requestId = decodeURIComponent(
      new URL(request.url).pathname.split('/').at(-1) ?? '',
    );
    if (!/^req_[A-Za-z0-9_-]+$/.test(requestId)) {
      throw new AppError(400, 'invalid_request_id', '网关请求 ID 格式不正确。');
    }
    const body = await readJson(request);
    assertRecord(body);
    return noStoreJson(
      await reconcileUncertainRequest(actor, requestId, {
        actualMicros: readSafeInteger(body.actualMicros, 'actualMicros'),
        promptTokens:
          body.promptTokens === undefined
            ? undefined
            : readSafeInteger(body.promptTokens, 'promptTokens'),
        completionTokens:
          body.completionTokens === undefined
            ? undefined
            : readSafeInteger(body.completionTokens, 'completionTokens'),
        note: readRequiredString(body.note, 'note', 500),
      }),
    );
  } catch (error) {
    return openAiError(error);
  }
}
