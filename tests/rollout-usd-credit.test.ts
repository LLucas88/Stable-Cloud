import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { rolloutUsdCredit } from '../scripts/rollout-usd-credit.mjs';

const at = Date.parse('2026-11-23T08:00:00Z');
const options = {
  cnyPerUsd: '7.20',
  expectedMembers: 2,
  models: ['gpt-image-2.6-flare'],
  now: () => at,
};

function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE accounts (id TEXT PRIMARY KEY, role TEXT, status TEXT);
    CREATE TABLE system_state (key TEXT PRIMARY KEY, value TEXT, updated_at INTEGER);
    CREATE TABLE quota_buckets (
      id TEXT PRIMARY KEY, account_id TEXT REFERENCES accounts, currency TEXT, limit_micros INTEGER,
      spent_micros INTEGER, reserved_micros INTEGER, period_start INTEGER, period_end INTEGER,
      status TEXT, created_at INTEGER, updated_at INTEGER
    );
    CREATE UNIQUE INDEX uidx_quota_account_currency_period
      ON quota_buckets(account_id, currency, period_start, period_end);
    CREATE UNIQUE INDEX uidx_quota_one_active_per_account_currency
      ON quota_buckets(account_id, currency) WHERE status = 'active';
    CREATE TABLE models (id TEXT PRIMARY KEY, provider TEXT, status TEXT);
    CREATE TABLE model_prices (
      id TEXT PRIMARY KEY, model_id TEXT REFERENCES models, currency TEXT,
      input_micros_per_million INTEGER, output_micros_per_million INTEGER,
      pricing_policy_json TEXT, effective_at INTEGER, retired_at INTEGER, created_at INTEGER,
      UNIQUE (model_id, effective_at)
    );
    CREATE TABLE audit_logs (
      target_account_id TEXT REFERENCES accounts, action TEXT, entity_type TEXT,
      entity_id TEXT, after_json TEXT, metadata_json TEXT, created_at INTEGER
    );
    CREATE TABLE gateway_requests (
      id TEXT PRIMARY KEY, quota_bucket_id TEXT REFERENCES quota_buckets,
      price_version_id TEXT REFERENCES model_prices, state TEXT
    );
    CREATE TRIGGER trg_gateway_reserve_currency_guard BEFORE INSERT ON gateway_requests
    WHEN NEW.state = 'reserved' AND
      (SELECT currency FROM quota_buckets WHERE id = NEW.quota_bucket_id) <>
      (SELECT currency FROM model_prices WHERE id = NEW.price_version_id)
    BEGIN SELECT RAISE(ABORT, 'currency mismatch'); END;
    INSERT INTO accounts VALUES
      ('member1', 'member', 'active'), ('member2', 'member', 'active'),
      ('admin', 'admin', 'active'), ('disabled', 'member', 'disabled');
    INSERT INTO quota_buckets VALUES
      ('cny1', 'member1', 'CNY', 400000000, 30000, 1000, 10, 9999999999999, 'active', 10, 20),
      ('cny2', 'member2', 'CNY', 500000000, 50000, 2000, 10, 9999999999999, 'active', 10, 20);
    INSERT INTO models VALUES
      ('gpt-image-2.6-flare', 'openai', 'active'),
      ('gpt-omitted', 'openai', 'active'), ('glm-image', 'z.ai', 'active');
    INSERT INTO model_prices VALUES
      ('historical', 'gpt-image-2.6-flare', 'CNY', 7200, 14400, NULL, 1, 9, 1),
      ('overlap', 'gpt-image-2.6-flare', 'CNY', 7200, 14400, NULL, 9, NULL, 9),
      ('omitted', 'gpt-omitted', 'CNY', 100, 200, NULL, 1, NULL, 1),
      ('domestic', 'glm-image', 'CNY', 100, 200, NULL, 1, NULL, 1);
  `);
  const policy = {
    version: 1,
    kind: 'openai-cache',
    verifiedAt: '2026-11-22',
    source: 'https://example.test/prices',
    tiers: [
      {
        label: 'standard', promptLessThan: 65_536,
        inputMicrosPerMillion: 14_400_000,
        cachedInputMicrosPerMillion: 1_440_000,
        outputMicrosPerMillion: 72_000_000,
      },
      {
        label: 'long', inputMicrosPerMillion: 28_800_000,
        cachedInputMicrosPerMillion: 2_880_000, outputMicrosPerMillion: 108_000_000,
      },
    ],
    imageInput: { inputMicrosPerMillion: 57_600_000, cachedInputMicrosPerMillion: 14_400_000 },
    imageOutputFormats: ['svg', 'gif'],
    svgAuthor: {
      model: 'gpt-author', inputMicrosPerMillion: 21_600_000,
      outputMicrosPerMillion: 28_800_000, maxInputTokens: 2_000, maxOutputTokens: 4_000,
    },
  };
  db.prepare(`INSERT INTO model_prices VALUES (
    'current', 'gpt-image-2.6-flare', 'CNY', 14400000, 72000000, ?, 20, NULL, 20
  )`).run(JSON.stringify(policy));
  db.exec("INSERT INTO gateway_requests VALUES ('inflight', 'cny1', 'current', 'inflight');");
  return { db, policy };
}

test('preview is read-only and apply grants only enabled members and appends the USD price', () => {
  const { db, policy } = fixture();
  try {
    const existingQuotas = db.prepare('SELECT * FROM quota_buckets WHERE currency = ? ORDER BY id');
    const existingPrices = db.prepare('SELECT * FROM model_prices WHERE currency = ? ORDER BY id');
    const requests = db.prepare('SELECT * FROM gateway_requests');
    const quotasBefore = existingQuotas.all('CNY');
    const pricesBefore = existingPrices.all('CNY');
    const requestsBefore = requests.all();
    const preview = rolloutUsdCredit(db, options);
    assert.equal(preview.status, 'preview');
    assert.equal(preview.memberCount, 2);
    assert.equal(preview.totalGrantMicros, 200_000_000);
    assert.equal(existingQuotas.all('USD').length, 0);
    assert.deepEqual(existingPrices.all('CNY'), pricesBefore);

    const result = rolloutUsdCredit(db, { ...options, apply: true });
    assert.equal(result.status, 'applied');
    assert.deepEqual(existingQuotas.all('CNY'), quotasBefore);
    assert.deepEqual(requests.all(), requestsBefore);
    const grants = db.prepare(`SELECT account_id, limit_micros, spent_micros, reserved_micros,
      period_start, period_end, status FROM quota_buckets WHERE currency = 'USD' ORDER BY account_id`).all();
    assert.deepEqual(grants.map((row) => ({ ...row })), ['member1', 'member2'].map((id) => ({
      account_id: id, limit_micros: 100_000_000, spent_micros: 0, reserved_micros: 0,
      period_start: at, period_end: Date.UTC(9999, 11, 31), status: 'active',
    })));
    assert.deepEqual(existingPrices.all('CNY').map((row) => ({ ...row })), pricesBefore.map((row) => ({
      ...row, retired_at: ['current', 'overlap'].includes(String(row.id)) ? at : row.retired_at,
    })));
    const [newPrice] = existingPrices.all('USD');
    assert.equal(newPrice.id, result.prices[0].priceVersionId);
    assert.equal(newPrice.input_micros_per_million, 2_000_000);
    assert.equal(newPrice.output_micros_per_million, 10_000_000);
    const newPolicy = JSON.parse(String(newPrice.pricing_policy_json));
    assert.deepEqual(newPolicy, {
      ...policy,
      tiers: [
        { ...policy.tiers[0], inputMicrosPerMillion: 2_000_000, cachedInputMicrosPerMillion: 200_000, outputMicrosPerMillion: 10_000_000 },
        { ...policy.tiers[1], inputMicrosPerMillion: 4_000_000, cachedInputMicrosPerMillion: 400_000, outputMicrosPerMillion: 15_000_000 },
      ],
      imageInput: { inputMicrosPerMillion: 8_000_000, cachedInputMicrosPerMillion: 2_000_000 },
      svgAuthor: { ...policy.svgAuthor, inputMicrosPerMillion: 3_000_000, outputMicrosPerMillion: 4_000_000 },
    });

    db.exec(`UPDATE quota_buckets SET spent_micros = 13 WHERE currency = 'USD' AND account_id = 'member1';
      INSERT INTO accounts VALUES ('new-member', 'member', 'active');`);
    const replay = rolloutUsdCredit(db, { ...options, cnyPerUsd: '7.200', apply: true });
    assert.equal(replay.status, 'already_applied');
    assert.equal(existingPrices.all('USD').length, 1);
    assert.equal(existingQuotas.all('USD').length, 2);
    assert.equal(db.prepare("SELECT spent_micros FROM quota_buckets WHERE currency = 'USD' AND account_id = 'member1'").get()?.spent_micros, 13);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM audit_logs').get()?.count, 3);
    assert.throws(() => rolloutUsdCredit(db, { ...options, cnyPerUsd: '7.21', apply: true }), /already ran with different parameters/);
  } finally {
    db.close();
  }
});

test('member count, model schedule or schema mismatch prevents writes', () => {
  const { db } = fixture();
  try {
    assert.throws(() => rolloutUsdCredit(db, { ...options, expectedMembers: 1, apply: true }), /Expected 1 enabled members, found 2/);
    db.prepare(`INSERT INTO model_prices VALUES (
      'scheduled', 'gpt-image-2.6-flare', 'CNY', 14400000, 72000000, NULL, ?, NULL, 20
    )`).run(at + 1);
    assert.throws(() => rolloutUsdCredit(db, { ...options, apply: true }), /no pending prices/);
    db.exec("DELETE FROM model_prices WHERE id = 'scheduled'; DROP INDEX uidx_quota_one_active_per_account_currency;");
    assert.throws(() => rolloutUsdCredit(db, { ...options, apply: true }), /currency-scoped quota schema migration/);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM quota_buckets WHERE currency = 'USD'").get()?.count, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM system_state').get()?.count, 0);
  } finally {
    db.close();
  }
});

test('price write failure rolls back the new quota, audit, prices and rollout marker', () => {
  const { db } = fixture();
  try {
    db.exec(`CREATE TRIGGER reject_price BEFORE INSERT ON model_prices WHEN NEW.currency = 'USD'
      BEGIN SELECT RAISE(ABORT, 'simulated price failure'); END;`);
    assert.throws(() => rolloutUsdCredit(db, { ...options, apply: true }), /simulated price failure/);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM quota_buckets WHERE currency = 'USD'").get()?.count, 0);
    assert.equal(db.prepare("SELECT retired_at FROM model_prices WHERE id = 'current'").get()?.retired_at, null);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM audit_logs').get()?.count, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM system_state').get()?.count, 0);
  } finally {
    db.close();
  }
});
