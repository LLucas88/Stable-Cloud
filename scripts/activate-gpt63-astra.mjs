import { DatabaseSync } from 'node:sqlite'
import { statSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'

const id = 'gpt-6.3-astra'
const name = 'GPT-6.3 Astra'
const priceId = id + '-20261214-usd'
const policy = {
  version: 1, kind: 'openai-cache',
  source: 'https://developers.openai.com/api/docs/models/gpt-6.3-astra',
  verifiedAt: '2026-12-14',
  tiers: [
    { label: 'standard', promptLessThan: 272001, inputMicrosPerMillion: 8000000, cachedInputMicrosPerMillion: 400000, outputMicrosPerMillion: 40000000 },
    { label: 'long-context', inputMicrosPerMillion: 16000000, cachedInputMicrosPerMillion: 800000, outputMicrosPerMillion: 60000000 },
  ],
}

// Only this public model and its initial USD price. Never touch existing allowances.
export function activateAstra(db, { apply = false } = {}) {
  db.exec(apply ? 'BEGIN IMMEDIATE' : 'BEGIN')
  try {
    const now = Date.now()
    const model = db.prepare('SELECT * FROM models WHERE id=? OR upstream_model=?').all(id, id)
    const prices = db.prepare('SELECT * FROM model_prices WHERE model_id=? OR id=?').all(id, priceId)
    const m = model[0], p = prices[0]
    if (model.length || prices.length) {
      if (model.length !== 1 || prices.length !== 1 || m.id !== id || m.display_name !== name ||
          m.upstream_model !== id || m.provider !== 'openai' || m.status !== 'active' ||
          m.upstream_base_url !== 'https://api.openai.com/v1' || m.secret_name !== 'OPENAI_API_KEY' ||
          m.context_window !== 1050000 || m.max_output_tokens !== 128000 ||
          p.model_id !== id || p.currency !== 'USD' || p.retired_at !== null || p.effective_at > now ||
          p.input_micros_per_million !== 8000000 || p.output_micros_per_million !== 40000000 ||
          !isDeepStrictEqual(JSON.parse(p.pricing_policy_json).tiers, policy.tiers) ||
          JSON.parse(p.pricing_policy_json).kind !== policy.kind || JSON.parse(p.pricing_policy_json).version !== 1)
        throw Error('Review conflicting Astra model or price before activation')
    } else if (apply) {
      db.prepare(`INSERT INTO models (id, display_name, provider, upstream_model, upstream_base_url, secret_name,
        context_window, max_output_tokens, status, created_at, updated_at)
        VALUES (?, ?, 'openai', ?, 'https://api.openai.com/v1', 'OPENAI_API_KEY', 1050000, 128000, 'active', ?, ?)`).run(id,name,id,now,now)
      db.prepare(`INSERT INTO model_prices (id, model_id, currency, input_micros_per_million,
        output_micros_per_million, pricing_policy_json, effective_at, created_at)
        VALUES (?, ?, 'USD', 8000000, 40000000, ?, ?, ?)`).run(priceId,id,JSON.stringify(policy),now,now)
      db.prepare(`INSERT INTO audit_logs (action, entity_type, entity_id, after_json, created_at)
        VALUES ('model.create', 'model', ?, ?, ?)`).run(id,JSON.stringify({ name, priceId, currency:'USD', source:policy.source }),now)
    }
    db.exec('COMMIT')
    return { id, action: m ? 'current' : apply ? 'added' : 'preview-add', currency: 'USD' }
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [file, ...args] = process.argv.slice(2)
  const apply = args.length === 1 && args[0] === '--apply'
  if (!file || !statSync(file).isFile() || (args.length && !apply))
    throw Error('Usage: node activate-gpt63-astra.mjs DATABASE [--apply]')
  const db = new DatabaseSync(file, { readOnly: !apply })
  try {
    db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000')
    console.log(JSON.stringify(activateAstra(db, {apply})))
  } finally { db.close() }
}
