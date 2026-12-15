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
import { updateModel } from '@/lib/server/model-catalog';

export async function PATCH(request: Request) {
  try {
    const actor = await requireAdmin(request);
    const modelId = decodeURIComponent(
      new URL(request.url).pathname.split('/').at(-1) ?? '',
    );
    if (!/^[a-z0-9][a-z0-9._:-]{1,127}$/.test(modelId)) {
      throw new AppError(400, 'invalid_model_id', '模型 ID 格式不正确。');
    }
    const body = await readJson(request);
    assertRecord(body);
    let status: 'active' | 'disabled' | undefined;
    if (body.status !== undefined) {
      if (body.status !== 'active' && body.status !== 'disabled') {
        throw new AppError(
          400,
          'invalid_status',
          'status 只能是 active 或 disabled。',
        );
      }
      status = body.status;
    }
    let price:
      | {
          currency: string;
          inputMicrosPerMillion: number;
          outputMicrosPerMillion: number;
        }
      | undefined;
    if (body.price !== undefined) {
      assertRecord(body.price, 'price 必须是对象。');
      const currency = readRequiredString(
        body.price.currency,
        'price.currency',
        3,
      ).toUpperCase();
      if (!/^[A-Z]{3}$/.test(currency)) {
        throw new AppError(
          400,
          'invalid_currency',
          'price.currency 格式不正确。',
        );
      }
      price = {
        currency,
        inputMicrosPerMillion: readSafeInteger(
          body.price.inputMicrosPerMillion,
          'price.inputMicrosPerMillion',
        ),
        outputMicrosPerMillion: readSafeInteger(
          body.price.outputMicrosPerMillion,
          'price.outputMicrosPerMillion',
        ),
      };
    }
    const displayName =
      body.displayName === undefined
        ? undefined
        : readRequiredString(body.displayName, 'displayName', 80);
    const upstreamModel =
      body.upstreamModel === undefined
        ? undefined
        : readRequiredString(body.upstreamModel, 'upstreamModel', 128);
    return noStoreJson(
      await updateModel(actor, modelId, { displayName, upstreamModel, status, price }),
    );
  } catch (error) {
    return openAiError(error);
  }
}
