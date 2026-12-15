import { login } from '@/lib/server/auth';
import {
  assertRecord,
  assertSameOriginMutation,
  noStoreJson,
  openAiError,
  readJson,
  readRequiredString,
} from '@/lib/server/http';
import {
  createWebSessionCookie,
  WEB_ADMIN_DEVICE,
} from '@/lib/server/web-session';

export async function POST(request: Request) {
  try {
    await assertSameOriginMutation(request);
    const body = await readJson(request);
    assertRecord(body);
    const result = await login({
      username: readRequiredString(body.username, 'username', 64),
      password: readRequiredString(body.password, 'password', 128),
      device: WEB_ADMIN_DEVICE,
      source:
        request.headers.get('cf-connecting-ip') ??
        request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ??
        'web',
      requiredRole: 'admin',
    });
    const expiresAt = Date.parse(result.expiresAt);
    const response = noStoreJson({
      account: result.account,
      expiresAt: result.expiresAt,
      quota: result.quota,
      quotas: result.quotas,
    });
    response.headers.set(
      'Set-Cookie',
      createWebSessionCookie(request, result.deviceToken, expiresAt),
    );
    return response;
  } catch (error) {
    return openAiError(error);
  }
}
