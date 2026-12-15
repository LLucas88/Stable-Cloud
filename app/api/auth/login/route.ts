import { login } from '@/lib/server/auth';
import {
  assertRecord,
  noStoreJson,
  openAiError,
  readJson,
  readRequiredString,
} from '@/lib/server/http';

export async function POST(request: Request) {
  try {
    const body = await readJson(request);
    assertRecord(body);
    assertRecord(body.device, 'device 必须是对象。');
    const result = await login({
      username: readRequiredString(body.username, 'username', 64),
      password: readRequiredString(body.password, 'password', 128),
      device: {
        id: readRequiredString(body.device.id, 'device.id', 128),
        name: readRequiredString(body.device.name, 'device.name', 128),
        platform: readRequiredString(
          body.device.platform,
          'device.platform',
          32,
        ),
        appVersion: readRequiredString(
          body.device.appVersion ?? body.device.app_version,
          'device.appVersion',
          32,
        ),
      },
      source:
        request.headers.get('cf-connecting-ip') ??
        request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ??
        'unknown',
    });
    return noStoreJson({
      account: result.account,
      device_token: result.deviceToken,
      token_type: result.tokenType,
      expires_at: result.expiresAt,
      quota: result.quota,
      quotas: result.quotas,
    });
  } catch (error) {
    return openAiError(error);
  }
}
