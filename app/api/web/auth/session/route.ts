import { requireAdmin } from '@/lib/server/auth';
import { noStoreJson, openAiError } from '@/lib/server/http';

export async function GET(request: Request) {
  try {
    const auth = await requireAdmin(request);
    return noStoreJson({
      account: {
        id: auth.account.id,
        username: auth.account.username,
        displayName: auth.account.displayName,
        role: auth.account.role,
        mustChangePassword: auth.account.mustChangePassword,
      },
      expiresAt: new Date(auth.session.expiresAt).toISOString(),
    });
  } catch (error) {
    return openAiError(error);
  }
}
