import { formatMoney } from './admin-client';
import type { UsageMoney } from './core/usage-money';

type AmountKind = 'actual_micros' | 'confirmed_micros' | 'uncertain_micros';

export type SpendByCurrency = UsageMoney[];

export function formatUsageMoney(spend: SpendByCurrency, amount: AmountKind) {
  return spend.length
    ? spend.map(row => formatMoney(row[amount], row.currency)).join(' / ')
    : formatMoney(0);
}
