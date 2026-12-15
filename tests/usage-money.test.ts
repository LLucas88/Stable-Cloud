import assert from 'node:assert/strict';
import test from 'node:test';

import { SqliteD1 } from '../runtime/sqlite-d1.mjs';
import { spendFor, usageMoney, withMoney } from '../lib/core/usage-money.ts';

test('usage stays in the frozen quota currency across model pricing changes', async () => {
  const db = new SqliteD1(':memory:');
  try {
    await db.exec(`
      CREATE TABLE quota_buckets (id TEXT PRIMARY KEY, currency TEXT);
      CREATE TABLE gateway_requests (
        account_id TEXT, quota_bucket_id TEXT, model_id TEXT, created_at INTEGER,
        state TEXT, actual_micros INTEGER
      );
      INSERT INTO quota_buckets VALUES ('yuan', 'CNY'), ('dollar', 'USD');
      INSERT INTO gateway_requests VALUES
        ('member', 'yuan', 'gpt', 10, 'settled', 72),
        ('member', 'dollar', 'gpt', 11, 'reconciled', 10),
        ('member', 'dollar', 'gpt', 12, 'uncertain', 2),
        ('member', 'dollar', 'image', 14, 'settled', 5),
        ('member', 'yuan', 'domestic', 15, 'settled', 18),
        ('other', 'yuan', 'domestic', 13, 'settled', 100),
        ('member', 'dollar', 'image', 20, 'settled', 500);
    `);
    const testDb = db as unknown as D1Database;
    const member = await usageMoney(testDb, 10, 20, 'member');
    const totals = withMoney({ request_count: 5 }, member);
    assert.equal(totals.actual_micros, 90);
    assert.equal(totals.uncertain_micros, 0);
    assert.equal(withMoney({}, member, 'USD').actual_micros, 17);
    assert.deepEqual(totals.spend_by_currency, [
      { currency: 'CNY', confirmed_micros: 90, uncertain_micros: 0, actual_micros: 90 },
      { currency: 'USD', confirmed_micros: 15, uncertain_micros: 2, actual_micros: 17 },
    ]);

    const rows = await usageMoney(testDb, 10, 20);
    assert.equal(withMoney({}, rows).actual_micros, 190);
    const byModel = spendFor(rows, 'model_id');
    assert.deepEqual(withMoney({}, byModel.get('gpt') ?? []).spend_by_currency, [
      { currency: 'CNY', confirmed_micros: 72, uncertain_micros: 0, actual_micros: 72 },
      { currency: 'USD', confirmed_micros: 10, uncertain_micros: 2, actual_micros: 12 },
    ]);
  } finally {
    db.close();
  }
});
