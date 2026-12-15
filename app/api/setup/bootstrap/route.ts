import { bootstrapAdmin } from '@/lib/server/auth';
import { timingSafeStringEqual } from '@/lib/server/crypto';
import { getRequiredSecret } from '@/lib/server/env';
import {
  AppError,
  assertRecord,
  openAiError,
  noStoreJson,
  readJson,
  readRequiredString,
  readSafeInteger,
} from '@/lib/server/http';

export async function POST(request: Request) {
  try {
    const provided = request.headers.get('x-stable-bootstrap-token') ?? '';
    const configured = getRequiredSecret('STABLE_BOOTSTRAP_TOKEN');
    if (!(await timingSafeStringEqual(provided, configured))) {
      throw new AppError(404, 'not_found', '接口不存在。');
    }
    const body = await readJson(request);
    assertRecord(body);
    const result = await bootstrapAdmin({
      username: readRequiredString(body.username, 'username', 64),
      displayName: readRequiredString(body.displayName, 'displayName', 80),
      password: readRequiredString(body.password, 'password', 128),
      limitMicros: readSafeInteger(body.limitMicros, 'limitMicros'),
      currency: readCurrency(body.currency),
      periodDays:
        body.periodDays === undefined
          ? 30
          : readSafeInteger(body.periodDays, 'periodDays', 1, 3_650),
    });
    return noStoreJson(result, { status: 201 });
  } catch (error) {
    return openAiError(error);
  }
}

function readCurrency(value: unknown) {
  if (value === undefined) return 'CNY';
  const currency = readRequiredString(value, 'currency', 3).toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) {
    throw new AppError(
      400,
      'invalid_currency',
      'currency 必须是三位币种代码。',
    );
  }
  return currency;
}
