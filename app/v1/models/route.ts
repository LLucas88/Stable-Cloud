import { authenticateRequest } from '@/lib/server/auth';
import { openAiError } from '@/lib/server/http';
import { listPublicModels } from '@/lib/server/model-catalog';

export async function GET(request: Request) {
  try {
    await authenticateRequest(request);
    return Response.json({ object: 'list', data: await listPublicModels() });
  } catch (error) {
    return openAiError(error);
  }
}
