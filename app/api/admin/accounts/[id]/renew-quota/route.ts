import { renewMemberQuota, requireAdmin } from '@/lib/server/auth';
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
    const actor = await requireAdmin(request);
    const accountId = readAccountId(request);
    const body = await readJson(request);
    assertRecord(body);
    const currency = readRequiredString(
      body.currency ?? 'CNY',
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
    return noStoreJson(
      await renewMemberQuota(actor, accountId, {
        expectedQuotaId: readQuotaId(body.expectedQuotaId),
        limitMicros: readSafeInteger(body.limitMicros, 'limitMicros'),
        currency,
        periodDays: readSafeInteger(
          body.periodDays ?? 30,
          'periodDays',
          1,
          3_650,
        ),
      }),
    );
  } catch (error) {
    return openAiError(error);
  }
}

function readQuotaId(value: unknown) {
  const quotaId = readRequiredString(value, 'expectedQuotaId', 128);
  if (!/^quota_[A-Za-z0-9_-]+$/.test(quotaId)) {
    throw new AppError(400, 'invalid_quota_id', 'expectedQuotaId 格式不正确。');
  }
  return quotaId;
}

function readAccountId(request: Request) {
  const parts = new URL(request.url).pathname.split('/');
  const accountId = decodeURIComponent(parts.at(-2) ?? '');
  if (!/^acc_[A-Za-z0-9_-]+$/.test(accountId)) {
    throw new AppError(400, 'invalid_account_id', '账号 ID 格式不正确。');
  }
  return accountId;
}
