import assert from 'node:assert/strict';
import test from 'node:test';

import { D1_INVARIANT_STATEMENTS } from '../db/invariants.ts';
import { initializeD1Invariants } from '../lib/server/d1-invariants.ts';
import { SqliteD1 } from '../runtime/sqlite-d1.mjs';

test('currency migration and reservation retain historical charges and isolate active quotas', async () => {
  const sqlite = new SqliteD1(':memory:');
  const database = sqlite as unknown as D1Database;
  const sql = sqlite.database;
  try {
    sql.exec(`
      CREATE TABLE accounts (id TEXT PRIMARY KEY, status TEXT);
      CREATE TABLE quota_buckets (
        id TEXT PRIMARY KEY, account_id TEXT, currency TEXT, limit_micros INTEGER,
        spent_micros INTEGER DEFAULT 0, reserved_micros INTEGER DEFAULT 0,
        period_start INTEGER, period_end INTEGER, status TEXT DEFAULT 'active',
        updated_at INTEGER
      );
      CREATE UNIQUE INDEX uidx_quota_account_period
        ON quota_buckets(account_id, period_start, period_end);
      CREATE UNIQUE INDEX uidx_quota_one_active_per_account
        ON quota_buckets(account_id) WHERE status = 'active';
      CREATE TABLE model_prices (id TEXT PRIMARY KEY, model_id TEXT, currency TEXT);
      CREATE TABLE gateway_requests (
        id TEXT PRIMARY KEY, account_id TEXT, quota_bucket_id TEXT, model_id TEXT,
        price_version_id TEXT, state TEXT, reserved_micros INTEGER,
        actual_micros INTEGER DEFAULT 0, created_at INTEGER, updated_at INTEGER,
        reconciled_by TEXT, reconciliation_note TEXT, prompt_tokens INTEGER, completion_tokens INTEGER
      );
      CREATE TABLE quota_ledger (
        quota_bucket_id TEXT, account_id TEXT, request_id TEXT, kind TEXT,
        spent_delta_micros INTEGER, reserved_delta_micros INTEGER, note TEXT,
        created_at INTEGER
      );
      CREATE TABLE audit_logs (
        actor_account_id TEXT, target_account_id TEXT, action TEXT, entity_type TEXT,
        entity_id TEXT, metadata_json TEXT, created_at INTEGER
      );
      INSERT INTO accounts VALUES ('member', 'active');
      INSERT INTO model_prices VALUES
        ('price-cny', 'domestic', 'CNY'), ('price-usd', 'foreign', 'USD');
      INSERT INTO quota_buckets
        (id, account_id, currency, limit_micros, spent_micros, period_start, period_end)
        VALUES ('quota-cny', 'member', 'CNY', 1000, 30, 100, 1000);
    `);
    for (const statement of D1_INVARIANT_STATEMENTS) {
      if (!statement.includes('trg_gateway_reserve_currency_guard')) sql.exec(statement);
    }

    const reserve = (id: string, quota: string, model: string, price: string, amount: number) =>
      database.prepare(`
        INSERT INTO gateway_requests (
          id, account_id, quota_bucket_id, model_id, price_version_id,
          state, reserved_micros, created_at, updated_at
        ) VALUES (?, 'member', ?, ?, ?, 'reserved', ?, 500, 500)
      `).bind(id, quota, model, price, amount).run();

    const quotaBalances = () => sql.prepare(`
      SELECT currency, spent_micros, reserved_micros FROM quota_buckets ORDER BY currency
    `).all().map((row) => ({ ...row }));

    await reserve('existing', 'quota-cny', 'domestic', 'price-cny', 100);
    sql.exec("UPDATE gateway_requests SET state = 'inflight' WHERE id = 'existing'");

    await initializeD1Invariants(database);
    await initializeD1Invariants(database);
    assert.equal(sql.prepare(`
      SELECT COUNT(*) AS count FROM sqlite_schema
      WHERE name IN ('uidx_quota_one_active_per_account', 'uidx_quota_account_period')
    `).get()?.count, 0);
    sql.exec(`
      INSERT INTO quota_buckets
        (id, account_id, currency, limit_micros, period_start, period_end)
        VALUES ('quota-usd', 'member', 'USD', 100, 100, 1000);
    `);
    assert.throws(() => sql.exec(`
      INSERT INTO quota_buckets
        (id, account_id, currency, limit_micros, period_start, period_end)
        VALUES ('duplicate-usd', 'member', 'USD', 100, 200, 1000);
    `), /UNIQUE constraint failed/);
    await assert.rejects(reserve('wrong-currency', 'quota-cny', 'foreign', 'price-usd', 30), /quota_exceeded/);
    await assert.rejects(reserve('wrong-price', 'quota-usd', 'domestic', 'price-usd', 30), /quota_exceeded/);

    const results = await Promise.allSettled([
      reserve('usd1', 'quota-usd', 'foreign', 'price-usd', 70),
      reserve('usd2', 'quota-usd', 'foreign', 'price-usd', 70),
    ]);
    assert.deepEqual(results.map((result) => result.status), ['fulfilled', 'rejected']);
    assert.deepEqual(quotaBalances(), [
      { currency: 'CNY', spent_micros: 30, reserved_micros: 100 },
      { currency: 'USD', spent_micros: 0, reserved_micros: 70 },
    ]);

    sql.exec(`
      UPDATE gateway_requests SET state = 'inflight' WHERE id = 'usd1';
      UPDATE gateway_requests SET state = 'settled', actual_micros = 38 WHERE id = 'usd1';
      UPDATE gateway_requests SET state = 'settled', actual_micros = 55 WHERE id = 'existing';
    `);
    assert.deepEqual(quotaBalances(), [
      { currency: 'CNY', spent_micros: 85, reserved_micros: 0 },
      { currency: 'USD', spent_micros: 38, reserved_micros: 0 },
    ]);
    assert.deepEqual(sql.prepare(`
      SELECT quota_bucket_id, request_id, spent_delta_micros FROM quota_ledger
      WHERE kind = 'settle' ORDER BY request_id
    `).all().map((row) => ({ ...row })), [
      { quota_bucket_id: 'quota-cny', request_id: 'existing', spent_delta_micros: 55 },
      { quota_bucket_id: 'quota-usd', request_id: 'usd1', spent_delta_micros: 38 },
    ]);
  } finally {
    sqlite.close();
  }
});
