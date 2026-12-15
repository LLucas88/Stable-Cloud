export type UsageMoney = {
  currency: string;
  confirmed_micros: number;
  uncertain_micros: number;
  actual_micros: number;
};

type MoneyRow = UsageMoney & { account_id: string; model_id: string };

function sumSpendByCurrency(rows: UsageMoney[]): UsageMoney[] {
  const byCurrency = new Map<string, UsageMoney>();
  for (const { currency, confirmed_micros, uncertain_micros, actual_micros } of rows) {
    const total = byCurrency.get(currency) ?? {
      currency, confirmed_micros: 0, uncertain_micros: 0, actual_micros: 0,
    };
    total.confirmed_micros += confirmed_micros;
    total.uncertain_micros += uncertain_micros;
    total.actual_micros += actual_micros;
    byCurrency.set(currency, total);
  }
  return [...byCurrency.values()].sort((a, b) => a.currency.localeCompare(b.currency));
}

export function withMoney<T extends object>(
  row: T, money: UsageMoney[], legacyCurrency = 'CNY',
) {
  const spend = sumSpendByCurrency(money);
  const legacy = spend.find(({ currency }) => currency === legacyCurrency);
  return {
    ...row,
    confirmed_micros: legacy?.confirmed_micros ?? 0,
    uncertain_micros: legacy?.uncertain_micros ?? 0,
    actual_micros: legacy?.actual_micros ?? 0,
    spend_by_currency: spend,
  };
}

export async function usageMoney(db: D1Database, from: number, to: number, accountId?: string) {
  const upper = db.prepare(
    `SELECT r.account_id, r.model_id, q.currency,
        COALESCE(SUM(CASE WHEN r.state IN ('settled', 'reconciled')
          THEN r.actual_micros ELSE 0 END), 0) AS confirmed_micros,
        COALESCE(SUM(CASE WHEN r.state = 'uncertain'
          THEN r.actual_micros ELSE 0 END), 0) AS uncertain_micros,
        COALESCE(SUM(r.actual_micros), 0) AS actual_micros
      FROM gateway_requests r
      JOIN quota_buckets q ON q.id = r.quota_bucket_id
      WHERE r.created_at >= ? AND r.created_at < ?
      ${accountId === undefined ? '' : 'AND r.account_id = ?'}
      GROUP BY r.account_id, r.model_id, q.currency`,
  );
  const statement = accountId === undefined ? upper.bind(from, to) : upper.bind(from, to, accountId);
  return (await statement.all<MoneyRow>()).results;
}

export function spendFor(rows: MoneyRow[], key: 'account_id' | 'model_id') {
  const groups = new Map<string, UsageMoney[]>();
  for (const row of rows) {
    const id = row[key];
    const group = groups.get(id);
    if (group) group.push(row);
    else groups.set(id, [row]);
  }
  return groups;
}
