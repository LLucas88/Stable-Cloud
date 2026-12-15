export type AccountSpendPeriod = 'day' | 'week' | 'month';

export type AccountSpendDates = {
  asOf: string;
  starts: Record<AccountSpendPeriod, string>;
};

export type ConfirmedAccountSpend = {
  currency: string;
  micros: Record<AccountSpendPeriod, number>;
};

const dayMs = 86_400_000;
const beijingOffsetMs = 8 * 3_600_000;

export function accountSpendBounds(now: number) {
  const beijing = new Date(now + beijingOffsetMs);
  const year = beijing.getUTCFullYear();
  const month = beijing.getUTCMonth();
  const date = beijing.getUTCDate();
  const day = Date.UTC(year, month, date) - beijingOffsetMs;
  const daysSinceMonday = (beijing.getUTCDay() + 6) % 7;
  return {
    day,
    week: day - daysSinceMonday * dayMs,
    month: Date.UTC(year, month, 1) - beijingOffsetMs,
  };
}

// Keep the request date and confirmed states aligned with the admin usage report.
// Use the original quota bucket to retain the currency after renewal or disablement.
export const accountConfirmedSpendSql = `
  SELECT r.account_id, q.currency,
         SUM(CASE WHEN r.created_at >= ? THEN r.actual_micros ELSE 0 END) AS day_micros,
         SUM(CASE WHEN r.created_at >= ? THEN r.actual_micros ELSE 0 END) AS week_micros,
         SUM(CASE WHEN r.created_at >= ? THEN r.actual_micros ELSE 0 END) AS month_micros
  FROM accounts a
  CROSS JOIN gateway_requests r ON r.account_id = a.id
  JOIN quota_buckets q ON q.id = r.quota_bucket_id
  WHERE r.created_at >= ? AND r.created_at < ?
    AND r.state IN ('settled', 'reconciled')
  GROUP BY r.account_id, q.currency
  ORDER BY r.account_id, q.currency
`;

export async function listAccountConfirmedSpend(db: D1Database, now: number) {
  const starts = accountSpendBounds(now);
  const data = await db
    .prepare(accountConfirmedSpendSql)
    .bind(
      starts.day,
      starts.week,
      starts.month,
      Math.min(starts.week, starts.month),
      now,
    )
    .all<{
      account_id: string;
      currency: string;
      day_micros: number;
      week_micros: number;
      month_micros: number;
    }>();
  const byAccount = new Map<string, ConfirmedAccountSpend[]>();
  for (const row of data.results) {
    const amounts = byAccount.get(row.account_id) ?? [];
    amounts.push({
      currency: row.currency,
      micros: {
        day: row.day_micros,
        week: row.week_micros,
        month: row.month_micros,
      },
    });
    byAccount.set(row.account_id, amounts);
  }
  const spendDates: AccountSpendDates = {
    asOf: new Date(now).toISOString(),
    starts: {
      day: new Date(starts.day).toISOString(),
      week: new Date(starts.week).toISOString(),
      month: new Date(starts.month).toISOString(),
    },
  };
  return { byAccount, spendDates };
}
