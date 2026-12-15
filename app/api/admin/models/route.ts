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
import { createModel, listAdminModels } from '@/lib/server/model-catalog';

export async function GET(request: Request) {
  try {
    await requireAdmin(request);
    return noStoreJson({ models: await listAdminModels() });
  } catch (error) {
    return openAiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const actor = await requireAdmin(request);
    const body = await readJson(request);
    assertRecord(body);
    const status = body.status ?? 'disabled';
    if (status !== 'active' && status !== 'disabled') {
      throw new AppError(
        400,
        'invalid_status',
        'status 只能是 active 或 disabled。',
      );
    }
    const result = await createModel(actor, {
      id: readRequiredString(body.id, 'id', 128),
      displayName: readRequiredString(body.displayName, 'displayName', 80),
      provider: readRequiredString(body.provider, 'provider', 64),
      upstreamModel: readRequiredString(
        body.upstreamModel,
        'upstreamModel',
        128,
      ),
      upstreamBaseUrl: readRequiredString(
        body.upstreamBaseUrl,
        'upstreamBaseUrl',
        512,
      ),
      secretName: readRequiredString(body.secretName, 'secretName', 128),
      contextWindow: readSafeInteger(
        body.contextWindow,
        'contextWindow',
        1,
        4_000_000,
      ),
      maxOutputTokens: readSafeInteger(
        body.maxOutputTokens,
        'maxOutputTokens',
        1,
        1_000_000,
      ),
      status,
      currency: readCurrency(body.currency),
      inputMicrosPerMillion: readSafeInteger(
        body.inputMicrosPerMillion,
        'inputMicrosPerMillion',
      ),
      outputMicrosPerMillion: readSafeInteger(
        body.outputMicrosPerMillion,
        'outputMicrosPerMillion',
      ),
    });
    return noStoreJson(result, { status: 201 });
  } catch (error) {
    return openAiError(error);
  }
}

function readCurrency(value: unknown) {
  const currency = readRequiredString(
    value ?? 'CNY',
    'currency',
    3,
  ).toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) {
    throw new AppError(
      400,
      'invalid_currency',
      'currency 必须是三位币种代码。',
    );
  }
  return currency;
}
