import { authenticateRequest, getAccountSnapshot } from '@/lib/server/auth';
import { noStoreJson, openAiError } from '@/lib/server/http';

export async function GET(request: Request) {
  try {
    const auth = await authenticateRequest(request, {
      allowPasswordChangeRequired: true,
    });
    return noStoreJson(await getAccountSnapshot(auth.account.id));
  } catch (error) {
    return openAiError(error);
  }
}
