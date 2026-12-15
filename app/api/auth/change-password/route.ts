import { changePassword } from '@/lib/server/auth';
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
    const result = await changePassword(
      request,
      readRequiredString(body.currentPassword, 'currentPassword', 128),
      readRequiredString(body.newPassword, 'newPassword', 128),
    );
    return noStoreJson({
      device_token: result.deviceToken,
      token_type: result.tokenType,
      expires_at: result.expiresAt,
    });
  } catch (error) {
    return openAiError(error);
  }
}
