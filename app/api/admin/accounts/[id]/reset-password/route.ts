import { requireAdmin, resetMemberPassword } from '@/lib/server/auth';
import {
  AppError,
  assertRecord,
  openAiError,
  noStoreJson,
  readJson,
  readSafeInteger,
} from '@/lib/server/http';

export async function POST(request: Request) {
  try {
    const actor = await requireAdmin(request);
    const accountId = readAccountId(request);
    const body = await readJson(request);
    assertRecord(body);
    const expectedAuthVersion = readSafeInteger(
      body.expectedAuthVersion,
      'expectedAuthVersion',
      1,
    );
    return noStoreJson(
      await resetMemberPassword(actor, accountId, expectedAuthVersion),
    );
  } catch (error) {
    return openAiError(error);
  }
}

function readAccountId(request: Request) {
  const parts = new URL(request.url).pathname.split('/');
  const accountId = decodeURIComponent(parts.at(-2) ?? '');
  if (!/^acc_[A-Za-z0-9_-]+$/.test(accountId)) {
    throw new AppError(400, 'invalid_account_id', '账号 ID 格式不正确。');
  }
  return accountId;
}
