import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import {
  accountSpendBounds,
  listAccountConfirmedSpend,
} from '../lib/core/account-confirmed-spend.ts';

test('calendar boundaries follow Beijing midnight and Monday, including year rollover', () => {
  assert.deepEqual(
    accountSpendBounds(Date.parse('2027-01-01T00:00:00+08:00')),
    {
      day: Date.parse('2027-01-01T00:00:00+08:00'),
      week: Date.parse('2026-12-28T00:00:00+08:00'),
      month: Date.parse('2027-01-01T00:00:00+08:00'),
    },
  );
  assert.deepEqual(accountSpendBounds(Date.parse('2026-11-29T16:00:00Z')), {
    day: Date.parse('2026-11-30T00:00:00+08:00'),
    week: Date.parse('2026-11-30T00:00:00+08:00'),
    month: Date.parse('2026-11-01T00:00:00+08:00'),
  });
});

test('confirmed amounts respect date and state boundaries and keep historical currencies', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`
      CREATE TABLE accounts (id TEXT PRIMARY KEY, status TEXT);
      CREATE TABLE quota_buckets (id TEXT PRIMARY KEY, currency TEXT, status TEXT);
      CREATE TABLE gateway_requests (
        account_id TEXT, quota_bucket_id TEXT, created_at INTEGER, state TEXT, actual_micros INTEGER
      );
      CREATE INDEX idx_gateway_account_created ON gateway_requests(account_id, created_at);
      INSERT INTO accounts VALUES ('one', 'active'), ('two', 'disabled'), ('three', 'active');
      INSERT INTO quota_buckets VALUES ('old', 'USD', 'closed'), ('new', 'CNY', 'active'), ('former', 'CNY', 'closed');
    `);
    const now = Date.parse('2026-12-01T09:30:00+08:00');
    const { day, week } = accountSpendBounds(now);
    const insert = db.prepare(
      'INSERT INTO gateway_requests VALUES (?, ?, ?, ?, ?)',
    );
    insert.run('one', 'old', week - 1, 'settled', 80_000);
    insert.run('one', 'old', week, 'settled', 101);
    insert.run('one', 'new', day, 'reconciled', 202);
    insert.run('one', 'new', now - 1, 'settled', 303);
    insert.run('one', 'new', now, 'settled', 90_000);
    insert.run('one', 'new', day, 'uncertain', 10_000);
    insert.run('one', 'new', day, 'released', 20_000);
    insert.run('one', 'new', day, 'inflight', 30_000);
    insert.run('one', 'new', day, 'reserved', 40_000);
    insert.run('two', 'former', day, 'settled', 504);

    const d1 = {
      prepare(sql: string) {
        const statement = db.prepare(sql);
        return {
          bind(...args: number[]) {
            return {
              async all() {
                return { results: statement.all(...args) };
              },
            };
          },
        };
      },
    } as unknown as D1Database;
    const result = await listAccountConfirmedSpend(d1, now);
    assert.deepEqual(result.byAccount.get('one'), [
      { currency: 'CNY', micros: { day: 505, week: 505, month: 505 } },
      { currency: 'USD', micros: { day: 0, week: 101, month: 0 } },
    ]);
    assert.deepEqual(result.byAccount.get('two'), [
      { currency: 'CNY', micros: { day: 504, week: 504, month: 504 } },
    ]);
    assert.equal(result.byAccount.has('three'), false);
    assert.deepEqual(result.spendDates, {
      asOf: '2026-12-01T01:30:00.000Z',
      starts: {
        day: '2026-11-30T16:00:00.000Z',
        week: '2026-11-29T16:00:00.000Z',
        month: '2026-11-30T16:00:00.000Z',
      },
    });

    const later = await listAccountConfirmedSpend(
      d1,
      Date.parse('2026-12-09T09:30:00+08:00'),
    );
    assert.deepEqual(later.byAccount.get('one'), [
      { currency: 'CNY', micros: { day: 0, week: 0, month: 90_505 } },
    ]);
  } finally {
    db.close();
  }
});
