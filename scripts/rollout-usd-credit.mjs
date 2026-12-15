import { randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { parsePricingPolicy } from '../lib/core/pricing.ts';

const rolloutKey = 'rollout.usd-credit-100.v1';
const limitMicros = 100_000_000;
// The quota model requires an end time. This sentinel represents a single, long-term grant.
const periodEnd = Date.UTC(9999, 11, 31);

function parseRate(rate) {
  if (typeof rate !== 'string' || !/^(?:0|[1-9]\d{0,5})(?:\.\d{1,9})?$/.test(rate)) {
    throw new Error('Provide an explicit positive decimal --cny-per-usd rate.');
  }
  const [whole, fraction = ''] = rate.split('.');
  const denominator = BigInt(whole + fraction);
  if (denominator === 0n) throw new Error('--cny-per-usd must be positive.');
  const scale = 10n ** BigInt(fraction.length);
  const decimal = fraction.replace(/0+$/, '');

  return {
    decimal: decimal ? `${whole}.${decimal}` : whole,
    toUsd(micros) {
      if (!Number.isSafeInteger(micros) || micros < 0) throw new Error('Invalid CNY price.');
      // Convert CNY micro-units to USD micro-units and round to the nearest integer.
      const usd = Number((2n * BigInt(micros) * scale + denominator) / (2n * denominator));
      if (!Number.isSafeInteger(usd) || (micros > 0 && usd === 0)) {
        throw new Error('Converted USD price is outside the supported precision.');
      }
      return usd;
    },
  };
}

function convertPolicy(value, toUsd) {
  if (Array.isArray(value)) return value.map((entry) => convertPolicy(entry, toUsd));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [
    key,
    /Micros(?:PerMillion)?$/.test(key) ? toUsd(entry) : convertPolicy(entry, toUsd),
  ]));
}

function assertCurrencyScopedQuotas(db) {
  const indexes = db.prepare("PRAGMA index_list('quota_buckets')").all();
  const unique = new Set(indexes.filter((index) => index.unique).map((index) => index.name));
  const currencyGuard = db.prepare(
    "SELECT 1 FROM sqlite_schema WHERE type = 'trigger' AND name = 'trg_gateway_reserve_currency_guard'",
  ).get();
  if (!unique.has('uidx_quota_one_active_per_account_currency')
    || !unique.has('uidx_quota_account_currency_period')
    || !currencyGuard
    || unique.has('uidx_quota_one_active_per_account')
    || unique.has('uidx_quota_account_period')) {
    throw new Error('Apply the currency-scoped quota schema migration before issuing USD quota.');
  }
}

function buildPlan(db, modelIds, expectedMembers, rate, now) {
  const members = db.prepare(
    "SELECT id FROM accounts WHERE role = 'member' AND status = 'active' ORDER BY id",
  ).all();
  if (members.length !== expectedMembers) {
    throw new Error(`Expected ${expectedMembers} enabled members, found ${members.length}.`);
  }
  if (db.prepare(`
      SELECT 1 FROM quota_buckets q
      JOIN accounts a ON a.id = q.account_id
      WHERE a.role = 'member' AND a.status = 'active'
        AND q.currency = 'USD' AND q.status = 'active'
      LIMIT 1`).get()) {
    throw new Error('An enabled member already has an active USD quota. Inspect it before issuing this grant.');
  }

  const model = db.prepare('SELECT provider, status FROM models WHERE id = ?');
  const current = db.prepare(`
    SELECT * FROM model_prices
    WHERE model_id = ? AND effective_at <= ? AND (retired_at IS NULL OR retired_at > ?)
    ORDER BY effective_at DESC LIMIT 1`);
  const future = db.prepare(`
    SELECT 1 FROM model_prices WHERE model_id = ? AND effective_at >= ?
      AND (retired_at IS NULL OR retired_at > effective_at) LIMIT 1`);
  const prices = modelIds.map((modelId) => {
    const configured = model.get(modelId);
    if (configured?.provider !== 'openai' || configured.status !== 'active') {
      throw new Error(`Allowlisted model is missing, disabled or has another provider: ${modelId}.`);
    }
    const old = current.get(modelId, now, now);
    if (old?.currency !== 'CNY' || future.get(modelId, now)) {
      throw new Error(`Expected a current CNY price and no pending prices for ${modelId}.`);
    }
    const pricingPolicy = parsePricingPolicy(old.pricing_policy_json);
    const convertedPolicy = convertPolicy(pricingPolicy, rate.toUsd);
    parsePricingPolicy(convertedPolicy);
    return {
      modelId,
      previousPriceId: old.id,
      previousInputMicrosPerMillion: old.input_micros_per_million,
      previousOutputMicrosPerMillion: old.output_micros_per_million,
      inputMicrosPerMillion: rate.toUsd(old.input_micros_per_million),
      outputMicrosPerMillion: rate.toUsd(old.output_micros_per_million),
      pricingPolicy: convertedPolicy,
    };
  });
  return { members, prices };
}

export function rolloutUsdCredit(db, { cnyPerUsd, expectedMembers, models, apply = false, now = Date.now }) {
  const rate = parseRate(cnyPerUsd);
  if (!Number.isSafeInteger(expectedMembers) || expectedMembers < 1) {
    throw new Error('Provide a positive integer --expected-members count.');
  }
  if (!Array.isArray(models) || models.length < 1 || models.some((id) => !/^gpt-[a-z0-9.-]+$/.test(id))
    || new Set(models).size !== models.length) {
    throw new Error('Provide each exact GPT model ID once using --model.');
  }
  const modelIds = [...models].sort();
  const input = { cnyPerUsd: rate.decimal, expectedMembers, models: modelIds };

  db.exec(apply ? 'BEGIN IMMEDIATE' : 'BEGIN');
  try {
    const marker = db.prepare('SELECT value FROM system_state WHERE key = ?').get(rolloutKey);
    if (marker) {
      const saved = JSON.parse(marker.value);
      if (JSON.stringify(saved.input) !== JSON.stringify(input)) {
        throw new Error('The one-time USD rollout already ran with different parameters.');
      }
      db.exec('COMMIT');
      return { status: 'already_applied', ...saved.report };
    }

    if (apply) assertCurrencyScopedQuotas(db);
    const at = now();
    if (!Number.isSafeInteger(at) || at < 1 || at >= periodEnd) throw new Error('Invalid rollout time.');
    const { members, prices } = buildPlan(db, modelIds, expectedMembers, rate, at);
    const report = {
      cnyPerUsd: rate.decimal,
      memberCount: members.length,
      currency: 'USD',
      limitMicros,
      totalGrantMicros: limitMicros * members.length,
      periodEnd: new Date(periodEnd).toISOString(),
      effectiveAt: new Date(at).toISOString(),
      prices,
    };

    if (apply) {
      const audit = db.prepare(`
        INSERT INTO audit_logs (target_account_id, action, entity_type, entity_id,
          after_json, metadata_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`);
      const quota = db.prepare(`
        INSERT INTO quota_buckets (id, account_id, currency, limit_micros, spent_micros,
          reserved_micros, period_start, period_end, status, created_at, updated_at)
        VALUES (?, ?, 'USD', ?, 0, 0, ?, ?, 'active', ?, ?)`);
      for (const member of members) {
        const quotaId = `quota_${randomUUID()}`;
        quota.run(quotaId, member.id, limitMicros, at, periodEnd, at, at);
        audit.run(member.id, 'quota.granted', 'quota_bucket', quotaId,
          JSON.stringify({ currency: 'USD', limitMicros, periodStart: at, periodEnd }),
          JSON.stringify({ rollout: rolloutKey }), at);
      }

      const retire = db.prepare(`
        UPDATE model_prices SET retired_at = ?
        WHERE model_id = ? AND effective_at <= ? AND (retired_at IS NULL OR retired_at > ?)`);
      const publish = db.prepare(`
        INSERT INTO model_prices (id, model_id, currency, input_micros_per_million,
          output_micros_per_million, pricing_policy_json, effective_at, created_at)
        VALUES (?, ?, 'USD', ?, ?, ?, ?, ?)`);
      for (const price of prices) {
        const priceId = `price_${randomUUID()}`;
        retire.run(at, price.modelId, at, at);
        publish.run(priceId, price.modelId, price.inputMicrosPerMillion, price.outputMicrosPerMillion,
          price.pricingPolicy ? JSON.stringify(price.pricingPolicy) : null, at, at);
        audit.run(null, 'model.price_currency_migrated', 'model', price.modelId,
          JSON.stringify({ priceVersionId: priceId, currency: 'USD' }),
          JSON.stringify({ rollout: rolloutKey, previousPriceId: price.previousPriceId, cnyPerUsd: rate.decimal }), at);
        price.priceVersionId = priceId;
      }
      db.prepare('INSERT INTO system_state (key, value, updated_at) VALUES (?, ?, ?)')
        .run(rolloutKey, JSON.stringify({ input, report }), at);
    }

    db.exec('COMMIT');
    return { status: apply ? 'applied' : 'preview', ...report };
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: {
        'cny-per-usd': { type: 'string' },
        'expected-members': { type: 'string' },
        model: { type: 'string', multiple: true },
        apply: { type: 'boolean', default: false },
      },
    });
    if (positionals.length !== 1 || !statSync(positionals[0]).isFile()) {
      throw new Error('Usage: node scripts/rollout-usd-credit.mjs DATABASE --cny-per-usd RATE --expected-members COUNT --model ID [--model ID ...] [--apply]');
    }
    const db = new DatabaseSync(positionals[0], { readOnly: !values.apply });
    try {
      db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000');
      const result = rolloutUsdCredit(db, {
        cnyPerUsd: values['cny-per-usd'],
        expectedMembers: Number(values['expected-members']),
        models: values.model,
        apply: values.apply,
      });
      console.log(JSON.stringify(result, null, 2));
    } finally {
      db.close();
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
