import { logout } from '@/lib/server/auth';
import { applyNoStore, openAiError } from '@/lib/server/http';

export async function POST(request: Request) {
  try {
    await logout(request);
    return applyNoStore(new Response(null, { status: 204 }));
  } catch (error) {
    return openAiError(error);
  }
}
