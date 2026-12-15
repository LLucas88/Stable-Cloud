import { requireAdmin, updateMemberAccount } from '@/lib/server/auth';
import {
  AppError,
  assertRecord,
  openAiError,
  noStoreJson,
  readJson,
  readRequiredString,
  readSafeInteger,
} from '@/lib/server/http';

export async function PATCH(request: Request) {
  try {
    const actor = await requireAdmin(request);
    const accountId = decodeURIComponent(
      new URL(request.url).pathname.split('/').at(-1) ?? '',
    );
    if (!/^acc_[A-Za-z0-9_-]+$/.test(accountId)) {
      throw new AppError(400, 'invalid_account_id', '账号 ID 格式不正确。');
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
    const limitMicros =
      body.limitMicros === undefined
        ? undefined
        : readSafeInteger(body.limitMicros, 'limitMicros');
    const expectedQuotaId = body.expectedQuotaId === undefined
      ? undefined
      : readRequiredString(body.expectedQuotaId, 'expectedQuotaId', 128);
    if (expectedQuotaId !== undefined && !/^quota_[A-Za-z0-9_-]+$/.test(expectedQuotaId)) {
      throw new AppError(400, 'invalid_quota_id', 'expectedQuotaId 格式不正确。');
    }
    return noStoreJson(
      await updateMemberAccount(actor, accountId, { status, limitMicros, expectedQuotaId }),
    );
  } catch (error) {
    return openAiError(error);
  }
}
