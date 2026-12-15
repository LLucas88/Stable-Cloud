import { logout } from '@/lib/server/auth';
import { applyNoStore, openAiError } from '@/lib/server/http';
import { clearWebSessionCookie } from '@/lib/server/web-session';

export async function POST(request: Request) {
  try {
    await logout(request);
    return applyNoStore(
      new Response(null, {
        status: 204,
        headers: { 'Set-Cookie': clearWebSessionCookie(request) },
      }),
    );
  } catch (error) {
    const response = openAiError(error);
    response.headers.set('Set-Cookie', clearWebSessionCookie(request));
    return response;
  }
}
