import { getD1 } from '@/lib/server/env';
import { openAiError } from '@/lib/server/http';

export async function GET() {
  try {
    await (await getD1()).prepare('SELECT 1').first();
    return Response.json({
      status: 'ok',
      service: 'stable-cloud',
      time: new Date().toISOString(),
    });
  } catch (error) {
    return openAiError(error);
  }
}
