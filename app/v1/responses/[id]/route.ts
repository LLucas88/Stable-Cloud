import { openAiError } from '@/lib/server/http';
import { recoverResponse } from '@/lib/server/response-recovery';

export async function GET(request: Request) {
  try { return await recoverResponse(request, new URL(request.url).pathname.split('/').at(-1) ?? ''); }
  catch (error) { return openAiError(error); }
}
