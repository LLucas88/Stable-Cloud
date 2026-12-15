import { requireAdmin } from '@/lib/server/auth';
import { AppError, noStoreJson, openAiError } from '@/lib/server/http';
import { getAdminUsageOverview } from '@/lib/server/quota';

export async function GET(request: Request) {
  try {
    await requireAdmin(request);
    const url = new URL(request.url);
    const now = Date.now();
    const from = parseDate(url.searchParams.get('from'), now - 30 * 86_400_000);
    const to = parseDate(url.searchParams.get('to'), now);
    if (to <= from || to - from > 366 * 86_400_000) {
      throw new AppError(400, 'invalid_time_range', '查询时间范围不正确。');
    }
    return noStoreJson({
      from: new Date(from).toISOString(),
      to: new Date(to).toISOString(),
      ...(await getAdminUsageOverview(from, to)),
    });
  } catch (error) {
    return openAiError(error);
  }
}

function parseDate(value: string | null, fallback: number) {
  if (!value) return fallback;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) {
    throw new AppError(400, 'invalid_date', '日期格式不正确。');
  }
  return parsed;
}
