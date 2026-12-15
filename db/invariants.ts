export const D1_QUOTA_CURRENCY_INDEXES = [
  'uidx_quota_one_active_per_account_currency',
  'uidx_quota_account_currency_period',
] as const;
export const D1_LEGACY_QUOTA_INDEXES = [
  'uidx_quota_one_active_per_account',
  'uidx_quota_account_period',
] as const;

export const D1_QUOTA_INDEX_STATEMENTS = [
  `CREATE UNIQUE INDEX IF NOT EXISTS ${D1_QUOTA_CURRENCY_INDEXES[0]}
   ON quota_buckets(account_id, currency) WHERE status = 'active'`,
  `CREATE UNIQUE INDEX IF NOT EXISTS ${D1_QUOTA_CURRENCY_INDEXES[1]}
   ON quota_buckets(account_id, currency, period_start, period_end)`,
  ...D1_LEGACY_QUOTA_INDEXES.map((name) => `DROP INDEX IF EXISTS ${name}`),
];

// Sites applies migration files before the Worker starts, but its migration
// runner does not accept SQLite trigger bodies containing internal semicolons.
// Install the final trigger set as single prepared statements at runtime.
export const D1_INVARIANT_STATEMENTS = [
  `CREATE TRIGGER IF NOT EXISTS trg_quota_valid_values_insert
   BEFORE INSERT ON quota_buckets
   BEGIN
     SELECT CASE
       WHEN NEW.limit_micros < 0
         OR NEW.spent_micros < 0
         OR NEW.reserved_micros < 0
         OR NEW.spent_micros + NEW.reserved_micros > NEW.limit_micros
         OR NEW.period_end <= NEW.period_start
       THEN RAISE(ABORT, 'invalid_quota_values')
     END;
   END`,
  `CREATE TRIGGER IF NOT EXISTS trg_quota_valid_values_update
   BEFORE UPDATE OF limit_micros, spent_micros, reserved_micros, period_start, period_end
   ON quota_buckets
   BEGIN
     SELECT CASE
       WHEN NEW.limit_micros < 0
         OR NEW.spent_micros < 0
         OR NEW.reserved_micros < 0
         OR (
           NEW.limit_micros <> OLD.limit_micros
           AND NEW.spent_micros + NEW.reserved_micros > NEW.limit_micros
         )
         OR NEW.period_end <= NEW.period_start
       THEN RAISE(ABORT, 'invalid_quota_values')
     END;
   END`,
  `CREATE TRIGGER IF NOT EXISTS trg_gateway_reserve_quota
   BEFORE INSERT ON gateway_requests
   WHEN NEW.state = 'reserved'
   BEGIN
     UPDATE quota_buckets
     SET reserved_micros = reserved_micros + NEW.reserved_micros,
         updated_at = NEW.updated_at
     WHERE id = NEW.quota_bucket_id
       AND account_id = NEW.account_id
       AND status = 'active'
       AND period_start <= NEW.created_at
       AND period_end > NEW.created_at
       AND NEW.reserved_micros > 0
       AND spent_micros + reserved_micros + NEW.reserved_micros <= limit_micros
       AND EXISTS (
         SELECT 1 FROM accounts
         WHERE accounts.id = NEW.account_id
           AND accounts.status = 'active'
       );
     SELECT CASE
       WHEN changes() <> 1 THEN RAISE(ABORT, 'quota_exceeded')
     END;
   END`,
  `CREATE TRIGGER IF NOT EXISTS trg_gateway_reserve_currency_guard
   BEFORE INSERT ON gateway_requests
   WHEN NEW.state = 'reserved'
   BEGIN
     SELECT CASE WHEN NOT EXISTS (
       SELECT 1 FROM quota_buckets q
       JOIN model_prices p
         ON p.id = NEW.price_version_id AND p.model_id = NEW.model_id
        AND p.currency = q.currency
       WHERE q.id = NEW.quota_bucket_id
     ) THEN RAISE(ABORT, 'quota_exceeded') END;
   END`,
  `CREATE TRIGGER IF NOT EXISTS trg_gateway_reserve_ledger
   AFTER INSERT ON gateway_requests
   WHEN NEW.state = 'reserved'
   BEGIN
     INSERT INTO quota_ledger (
       quota_bucket_id, account_id, request_id, kind,
       spent_delta_micros, reserved_delta_micros, note, created_at
     ) VALUES (
       NEW.quota_bucket_id, NEW.account_id, NEW.id, 'reserve',
       0, NEW.reserved_micros, 'gateway request reservation', NEW.created_at
     );
   END`,
  `CREATE TRIGGER IF NOT EXISTS trg_gateway_state_transition
   BEFORE UPDATE OF state ON gateway_requests
   WHEN OLD.state <> NEW.state
   BEGIN
     SELECT CASE
       WHEN NOT (
         (OLD.state = 'reserved' AND NEW.state IN ('inflight', 'released'))
         OR (OLD.state = 'inflight' AND NEW.state IN ('settled', 'released', 'uncertain'))
         OR (OLD.state = 'uncertain' AND NEW.state = 'reconciled')
       )
       THEN RAISE(ABORT, 'invalid_request_state_transition')
     END;
   END`,
  `CREATE TRIGGER IF NOT EXISTS trg_gateway_settle_quota
   AFTER UPDATE OF state ON gateway_requests
   WHEN OLD.state = 'inflight' AND NEW.state = 'settled'
   BEGIN
     SELECT CASE
       WHEN NEW.actual_micros < 0
       THEN RAISE(ABORT, 'invalid_settlement_amount')
     END;
     UPDATE quota_buckets
     SET reserved_micros = reserved_micros - OLD.reserved_micros,
         spent_micros = spent_micros + NEW.actual_micros,
         updated_at = NEW.updated_at
     WHERE id = OLD.quota_bucket_id
       AND reserved_micros >= OLD.reserved_micros;
     SELECT CASE
       WHEN changes() <> 1 THEN RAISE(ABORT, 'settlement_quota_mismatch')
     END;
     INSERT INTO quota_ledger (
       quota_bucket_id, account_id, request_id, kind,
       spent_delta_micros, reserved_delta_micros, note, created_at
     ) VALUES (
       OLD.quota_bucket_id, OLD.account_id, OLD.id, 'settle',
       NEW.actual_micros, -OLD.reserved_micros,
       CASE
         WHEN NEW.actual_micros > OLD.reserved_micros
         THEN 'gateway request settled above reservation'
         ELSE 'gateway request settled'
       END,
       NEW.updated_at
     );
   END`,
  `CREATE TRIGGER IF NOT EXISTS trg_gateway_release_quota
   AFTER UPDATE OF state ON gateway_requests
   WHEN NEW.state = 'released' AND OLD.state IN ('reserved', 'inflight')
   BEGIN
     UPDATE quota_buckets
     SET reserved_micros = reserved_micros - OLD.reserved_micros,
         updated_at = NEW.updated_at
     WHERE id = OLD.quota_bucket_id
       AND reserved_micros >= OLD.reserved_micros;
     SELECT CASE
       WHEN changes() <> 1 THEN RAISE(ABORT, 'release_quota_mismatch')
     END;
     INSERT INTO quota_ledger (
       quota_bucket_id, account_id, request_id, kind,
       spent_delta_micros, reserved_delta_micros, note, created_at
     ) VALUES (
       OLD.quota_bucket_id, OLD.account_id, OLD.id, 'release',
       0, -OLD.reserved_micros, 'gateway request released', NEW.updated_at
     );
   END`,
  `CREATE TRIGGER IF NOT EXISTS trg_gateway_uncertain_quota
   AFTER UPDATE OF state ON gateway_requests
   WHEN OLD.state = 'inflight' AND NEW.state = 'uncertain'
   BEGIN
     SELECT CASE
       WHEN NEW.actual_micros <> OLD.reserved_micros
       THEN RAISE(ABORT, 'uncertain_must_use_reserved_amount')
     END;
     UPDATE quota_buckets
     SET reserved_micros = reserved_micros - OLD.reserved_micros,
         spent_micros = spent_micros + OLD.reserved_micros,
         updated_at = NEW.updated_at
     WHERE id = OLD.quota_bucket_id
       AND reserved_micros >= OLD.reserved_micros;
     SELECT CASE
       WHEN changes() <> 1 THEN RAISE(ABORT, 'uncertain_quota_mismatch')
     END;
     INSERT INTO quota_ledger (
       quota_bucket_id, account_id, request_id, kind,
       spent_delta_micros, reserved_delta_micros, note, created_at
     ) VALUES (
       OLD.quota_bucket_id, OLD.account_id, OLD.id, 'uncertain',
       OLD.reserved_micros, -OLD.reserved_micros,
       'usage unavailable; reserved amount charged', NEW.updated_at
     );
   END`,
  `CREATE TRIGGER IF NOT EXISTS trg_gateway_reconcile_quota
   AFTER UPDATE OF state ON gateway_requests
   WHEN OLD.state = 'uncertain' AND NEW.state = 'reconciled'
   BEGIN
     SELECT CASE
       WHEN NEW.actual_micros < 0
       THEN RAISE(ABORT, 'invalid_reconciliation_amount')
     END;
     UPDATE quota_buckets
     SET spent_micros = spent_micros + NEW.actual_micros - OLD.actual_micros,
         updated_at = NEW.updated_at
     WHERE id = OLD.quota_bucket_id
       AND spent_micros + NEW.actual_micros - OLD.actual_micros >= 0;
     SELECT CASE
       WHEN changes() <> 1 THEN RAISE(ABORT, 'reconciliation_quota_mismatch')
     END;
     INSERT INTO quota_ledger (
       quota_bucket_id, account_id, request_id, kind,
       spent_delta_micros, reserved_delta_micros, note, created_at
     ) VALUES (
       OLD.quota_bucket_id, OLD.account_id, OLD.id, 'reconcile',
       NEW.actual_micros - OLD.actual_micros, 0,
       'gateway request reconciled', NEW.updated_at
     );
   END`,
  `CREATE TRIGGER IF NOT EXISTS trg_quota_close_requires_no_reservations
   BEFORE UPDATE OF status ON quota_buckets
   WHEN OLD.status = 'active'
     AND NEW.status = 'closed'
     AND OLD.reserved_micros <> 0
   BEGIN
     SELECT RAISE(ABORT, 'quota_has_inflight_requests');
   END`,
  `CREATE TRIGGER IF NOT EXISTS trg_gateway_reconcile_audit
   AFTER UPDATE OF state ON gateway_requests
   WHEN OLD.state = 'uncertain' AND NEW.state = 'reconciled'
   BEGIN
     INSERT INTO audit_logs (
       actor_account_id, target_account_id, action, entity_type,
       entity_id, metadata_json, created_at
     ) VALUES (
       NEW.reconciled_by, NEW.account_id, 'gateway_request.reconciled',
       'gateway_request', NEW.id,
       json_object(
         'previousActualMicros', OLD.actual_micros,
         'actualMicros', NEW.actual_micros,
         'promptTokens', NEW.prompt_tokens,
         'completionTokens', NEW.completion_tokens,
         'note', NEW.reconciliation_note
       ),
       NEW.updated_at
     );
   END`,
] as const;
