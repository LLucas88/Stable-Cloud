import { isSystemInitialized } from '@/lib/server/auth';
import { noStoreJson, openAiError } from '@/lib/server/http';

export async function GET() {
  try {
    return noStoreJson({ initialized: await isSystemInitialized() });
  } catch (error) {
    return openAiError(error);
  }
}
