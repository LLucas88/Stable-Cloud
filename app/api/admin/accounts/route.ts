import {
  createMemberAccount,
  listAccounts,
  requireAdmin,
} from '@/lib/server/auth';
import { listAccountConfirmedSpend } from '@/lib/core/account-confirmed-spend';
import { getD1 } from '@/lib/server/env';
import {
  AppError,
  assertRecord,
  openAiError,
  noStoreJson,
  readJson,
  readRequiredString,
  readSafeInteger,
} from '@/lib/server/http';

export async function GET(request: Request) {
  try {
    await requireAdmin(request);
    const now = Date.now();
    const [accounts, { byAccount, spendDates }] = await Promise.all([
      listAccounts(),
      getD1().then((db) => listAccountConfirmedSpend(db, now)),
    ]);
    return noStoreJson({
      accounts: accounts.map((account) => ({
        ...account,
        confirmedSpend: byAccount.get(String(account.id)) ?? [],
      })),
      spendDates,
    });
  } catch (error) {
    return openAiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const actor = await requireAdmin(request);
    const body = await readJson(request);
    assertRecord(body);
    const result = await createMemberAccount(actor, {
      username: readRequiredString(body.username, 'username', 64),
      displayName: readRequiredString(body.displayName, 'displayName', 80),
      limitMicros: readSafeInteger(body.limitMicros, 'limitMicros'),
      currency: readCurrency(body.currency),
      periodDays:
        body.periodDays === undefined
          ? 30
          : readSafeInteger(body.periodDays, 'periodDays', 1, 3_650),
      temporaryPassword:
        body.temporaryPassword === undefined
          ? undefined
          : readRequiredString(
              body.temporaryPassword,
              'temporaryPassword',
              128,
            ),
    });
    return noStoreJson(result, { status: 201 });
  } catch (error) {
    return openAiError(error);
  }
}

function readCurrency(value: unknown) {
  if (value === undefined) return 'CNY';
  const currency = readRequiredString(value, 'currency', 3).toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) {
    throw new AppError(
      400,
      'invalid_currency',
      'currency 必须是三位币种代码。',
    );
  }
  return currency;
}
