import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

import { SqliteD1 } from '../runtime/sqlite-d1.mjs';
import type { AuthContext } from '../lib/server/auth.ts';

const fallbackRuntime = globalThis as typeof globalThis & {
  accountQuotaTestEnv?: { DB: SqliteD1 };
};
const actor = { account: { id: 'acc_admin' } } as AuthContext;

test('account quotas remain separate for listing, adjustment and renewal', async () => {
  const d1 = new SqliteD1(':memory:');
  fallbackRuntime.accountQuotaTestEnv = { DB: d1 };
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'cloudflare:workers') {
        return {
          url: 'data:text/javascript,export const env = globalThis.accountQuotaTestEnv',
          shortCircuit: true,
        };
      }
      if (specifier.startsWith('.') && !/\.(m?js|ts)$/.test(specifier)) {
        return nextResolve(`${specifier}.ts`, context);
      }
      return nextResolve(specifier, context);
    },
  });
  try {
    const { getAccountSnapshot, listAccounts, renewMemberQuota, updateMemberAccount } =
      await import('../lib/server/auth.ts');
    const now = Date.now();
    await d1.exec(`
      CREATE TABLE accounts (
        id TEXT PRIMARY KEY, username TEXT, display_name TEXT, role TEXT,
        status TEXT, must_change_password INTEGER, auth_version INTEGER,
        created_at INTEGER, updated_at INTEGER, password_ciphertext TEXT, last_model_request_at INTEGER
      );
      CREATE TABLE quota_buckets (
        id TEXT PRIMARY KEY, account_id TEXT, currency TEXT, limit_micros INTEGER,
        spent_micros INTEGER, reserved_micros INTEGER, period_start INTEGER,
        period_end INTEGER, status TEXT, created_at INTEGER, updated_at INTEGER
      );
      CREATE TABLE gateway_requests (id TEXT PRIMARY KEY, account_id TEXT, created_at INTEGER);
      CREATE TABLE audit_logs (
        actor_account_id TEXT, target_account_id TEXT, action TEXT, entity_type TEXT,
        entity_id TEXT, before_json TEXT, after_json TEXT, created_at INTEGER
      );
      CREATE TABLE quota_ledger (
        quota_bucket_id TEXT, account_id TEXT, kind TEXT, spent_delta_micros INTEGER,
        reserved_delta_micros INTEGER, note TEXT, created_at INTEGER
      );
      CREATE TABLE sessions (account_id TEXT, revoked_at INTEGER);
      INSERT INTO accounts VALUES (
        'acc_member', 'member', 'Member', 'member', 'active', 0, 1,
        ${now}, ${now}, NULL, NULL
      );
      INSERT INTO sessions VALUES ('acc_member', NULL);
      INSERT INTO quota_buckets VALUES
        ('quota_cny', 'acc_member', 'CNY', 120000000, 4000000, 0,
          ${now - 60_000}, ${now + 60_000}, 'active', ${now}, ${now}),
        ('quota_usd', 'acc_member', 'USD', 100000000, 2000000, 0,
          ${now - 60_000}, ${Date.UTC(9999, 11, 31)}, 'active', ${now}, ${now});
    `);

    const initial = await getAccountSnapshot('acc_member');
    assert.equal(initial.quota?.id, 'quota_cny');
    assert.deepEqual(initial.quotas.map(({ currency, remainingMicros }) => [currency, remainingMicros]), [
      ['CNY', 116000000],
      ['USD', 98000000],
    ]);
    const accounts = await listAccounts();
    assert.equal(accounts.length, 1);
    assert.deepEqual(accounts[0].quotas, initial.quotas);

    const updated = await updateMemberAccount(actor, 'acc_member', {
      expectedQuotaId: 'quota_usd',
      limitMicros: 125000000,
    });
    assert.deepEqual(updated.quotas.map(({ currency, limitMicros }) => [currency, limitMicros]), [
      ['CNY', 120000000],
      ['USD', 125000000],
    ]);
    assert.deepEqual(await d1.prepare('SELECT quota_bucket_id FROM quota_ledger').first(), {
      quota_bucket_id: 'quota_usd',
    });

    const renewed = await renewMemberQuota(actor, 'acc_member', {
      expectedQuotaId: 'quota_cny', currency: 'CNY', limitMicros: 130000000, periodDays: 30,
    });
    assert.equal(renewed.quota?.limitMicros, 130000000);
    assert.deepEqual(renewed.quotas[1], updated.quotas[1]);

    const legacy = await updateMemberAccount(actor, 'acc_member', { limitMicros: 140000000 });
    assert.equal(legacy.quota?.limitMicros, 140000000);
    assert.deepEqual(legacy.quotas[1], updated.quotas[1]);

    await assert.rejects(
      updateMemberAccount(actor, 'acc_member', {
        status: 'disabled', expectedQuotaId: 'quota_cny', limitMicros: 1,
      }),
      { code: 'quota_changed' },
    );
    assert.equal((await getAccountSnapshot('acc_member')).account.status, 'active');
    assert.deepEqual(await d1.prepare('SELECT revoked_at FROM sessions').first(), {
      revoked_at: null,
    });

    const disabled = await updateMemberAccount(actor, 'acc_member', {
      status: 'disabled', expectedQuotaId: 'quota_usd', limitMicros: 126000000,
    });
    assert.equal(disabled.account.status, 'disabled');
    assert.equal(disabled.quotas[0].limitMicros, 140000000);
    assert.equal(disabled.quotas[1].limitMicros, 126000000);
    assert.ok(await d1.prepare('SELECT revoked_at FROM sessions').first('revoked_at'));
  } finally {
    hooks.deregister();
    d1.close();
    delete fallbackRuntime.accountQuotaTestEnv;
  }
});
