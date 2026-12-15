import { requireAdmin, revealMemberPassword } from '@/lib/server/auth';
import { AppError, assertRecord, readJson, noStoreJson, openAiError } from '@/lib/server/http';

export async function POST(request: Request) {
  try {
    // Consume the bounded request body even when authentication is rejected.
    const body = await readJson(request, 2048);
    assertRecord(body);
    const actor = await requireAdmin(request);
    const accountId = decodeURIComponent(new URL(request.url).pathname.split('/').at(-2) ?? '');
    if (!/^acc_[A-Za-z0-9_-]+$/.test(accountId)) throw new AppError(400, 'invalid_account_id', '账号 ID 格式不正确。');
    if (typeof body.adminPassword !== 'string' || body.adminPassword.length < 1 || body.adminPassword.length > 128) throw new AppError(400, 'invalid_password', '请输入管理员当前密码。');
    return noStoreJson(await revealMemberPassword(actor, accountId, body.adminPassword));
  } catch (error) { return openAiError(error); }
}
