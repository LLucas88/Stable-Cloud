import { relations, sql } from 'drizzle-orm';
import {
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';

export const systemState = sqliteTable('system_state', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

export const accounts = sqliteTable(
  'accounts',
  {
    id: text('id').primaryKey(),
    username: text('username').notNull(),
    displayName: text('display_name').notNull(),
    role: text('role', { enum: ['admin', 'member'] })
      .notNull()
      .default('member'),
    status: text('status', { enum: ['active', 'disabled'] })
      .notNull()
      .default('active'),
    passwordAlgorithm: text('password_algorithm').notNull(),
    passwordHash: text('password_hash').notNull(),
    passwordCiphertext: text('password_ciphertext'),
    passwordSalt: text('password_salt').notNull(),
    passwordIterations: integer('password_iterations').notNull(),
    mustChangePassword: integer('must_change_password', { mode: 'boolean' })
      .notNull()
      .default(true),
    authVersion: integer('auth_version').notNull().default(1),
    lastModelRequestAt: integer('last_model_request_at'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [uniqueIndex('uidx_accounts_username').on(table.username)],
);

export const sessions = sqliteTable(
  'sessions',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(),
    authVersion: integer('auth_version').notNull(),
    deviceId: text('device_id').notNull(),
    deviceName: text('device_name').notNull(),
    platform: text('platform').notNull(),
    appVersion: text('app_version').notNull(),
    expiresAt: integer('expires_at').notNull(),
    revokedAt: integer('revoked_at'),
    lastSeenAt: integer('last_seen_at').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('uidx_sessions_token_hash').on(table.tokenHash),
    index('idx_sessions_account_active').on(
      table.accountId,
      table.revokedAt,
      table.expiresAt,
    ),
  ],
);

export const loginAttempts = sqliteTable(
  'login_attempts',
  {
    key: text('key').primaryKey(),
    failureCount: integer('failure_count').notNull().default(0),
    windowStartedAt: integer('window_started_at').notNull(),
    blockedUntil: integer('blocked_until'),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [index('idx_login_attempts_blocked').on(table.blockedUntil)],
);

export const quotaBuckets = sqliteTable(
  'quota_buckets',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    currency: text('currency').notNull().default('CNY'),
    limitMicros: integer('limit_micros').notNull(),
    spentMicros: integer('spent_micros').notNull().default(0),
    reservedMicros: integer('reserved_micros').notNull().default(0),
    periodStart: integer('period_start').notNull(),
    periodEnd: integer('period_end').notNull(),
    status: text('status', { enum: ['active', 'closed'] })
      .notNull()
      .default('active'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('uidx_quota_account_currency_period').on(
      table.accountId,
      table.currency,
      table.periodStart,
      table.periodEnd,
    ),
    uniqueIndex('uidx_quota_one_active_per_account_currency')
      .on(table.accountId, table.currency)
      .where(sql`${table.status} = 'active'`),
    index('idx_quota_account_active').on(table.accountId, table.status),
  ],
);

export const models = sqliteTable(
  'models',
  {
    id: text('id').primaryKey(),
    displayName: text('display_name').notNull(),
    provider: text('provider').notNull(),
    upstreamModel: text('upstream_model').notNull(),
    upstreamBaseUrl: text('upstream_base_url').notNull(),
    secretName: text('secret_name').notNull(),
    contextWindow: integer('context_window').notNull(),
    maxOutputTokens: integer('max_output_tokens').notNull(),
    status: text('status', { enum: ['active', 'disabled'] })
      .notNull()
      .default('disabled'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [index('idx_models_status').on(table.status)],
);

export const modelPrices = sqliteTable(
  'model_prices',
  {
    id: text('id').primaryKey(),
    modelId: text('model_id')
      .notNull()
      .references(() => models.id, { onDelete: 'cascade' }),
    currency: text('currency').notNull().default('CNY'),
    inputMicrosPerMillion: integer('input_micros_per_million').notNull(),
    outputMicrosPerMillion: integer('output_micros_per_million').notNull(),
    pricingPolicyJson: text('pricing_policy_json'),
    effectiveAt: integer('effective_at').notNull(),
    retiredAt: integer('retired_at'),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('uidx_model_prices_version').on(
      table.modelId,
      table.effectiveAt,
    ),
    index('idx_model_prices_current').on(table.modelId, table.retiredAt),
  ],
);

export const gatewayRequests = sqliteTable(
  'gateway_requests',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    quotaBucketId: text('quota_bucket_id')
      .notNull()
      .references(() => quotaBuckets.id),
    modelId: text('model_id')
      .notNull()
      .references(() => models.id),
    priceVersionId: text('price_version_id')
      .notNull()
      .references(() => modelPrices.id),
    idempotencyKey: text('idempotency_key').notNull(),
    requestFingerprint: text('request_fingerprint').notNull(),
    state: text('state', {
      enum: [
        'reserved',
        'inflight',
        'settled',
        'released',
        'uncertain',
        'reconciled',
      ],
    })
      .notNull()
      .default('reserved'),
    reservedMicros: integer('reserved_micros').notNull(),
    actualMicros: integer('actual_micros').notNull().default(0),
    promptTokens: integer('prompt_tokens'),
    completionTokens: integer('completion_tokens'),
    pricingAt: integer('pricing_at'),
    cachedPromptTokens: integer('cached_prompt_tokens'),
    billingSnapshotJson: text('billing_snapshot_json'),
    upstreamRequestId: text('upstream_request_id'),
    failureCode: text('failure_code'),
    reconciledBy: text('reconciled_by').references(() => accounts.id),
    reconciledAt: integer('reconciled_at'),
    reconciliationNote: text('reconciliation_note'),
    createdAt: integer('created_at').notNull(),
    startedAt: integer('started_at'),
    completedAt: integer('completed_at'),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('uidx_gateway_account_idempotency').on(
      table.accountId,
      table.idempotencyKey,
    ),
    index('idx_gateway_account_created').on(table.accountId, table.createdAt),
    index('idx_gateway_state_updated').on(table.state, table.updatedAt),
  ],
);

export const quotaLedger = sqliteTable(
  'quota_ledger',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    quotaBucketId: text('quota_bucket_id')
      .notNull()
      .references(() => quotaBuckets.id),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    requestId: text('request_id').references(() => gatewayRequests.id),
    kind: text('kind', {
      enum: [
        'reserve',
        'settle',
        'release',
        'uncertain',
        'adjust',
        'reconcile',
      ],
    }).notNull(),
    spentDeltaMicros: integer('spent_delta_micros').notNull().default(0),
    reservedDeltaMicros: integer('reserved_delta_micros').notNull().default(0),
    note: text('note'),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    index('idx_quota_ledger_account_created').on(
      table.accountId,
      table.createdAt,
    ),
    index('idx_quota_ledger_request').on(table.requestId),
  ],
);

export const auditLogs = sqliteTable(
  'audit_logs',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    actorAccountId: text('actor_account_id').references(() => accounts.id),
    targetAccountId: text('target_account_id').references(() => accounts.id),
    action: text('action').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id'),
    beforeJson: text('before_json'),
    afterJson: text('after_json'),
    metadataJson: text('metadata_json'),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    index('idx_audit_created').on(table.createdAt),
    index('idx_audit_actor_created').on(table.actorAccountId, table.createdAt),
  ],
);

export const accountsRelations = relations(accounts, ({ many }) => ({
  sessions: many(sessions),
  quotaBuckets: many(quotaBuckets),
  gatewayRequests: many(gatewayRequests),
}));

export const sessionsRelations = relations(sessions, ({ one }) => ({
  account: one(accounts, {
    fields: [sessions.accountId],
    references: [accounts.id],
  }),
}));

export const quotaRelations = relations(quotaBuckets, ({ one, many }) => ({
  account: one(accounts, {
    fields: [quotaBuckets.accountId],
    references: [accounts.id],
  }),
  requests: many(gatewayRequests),
  ledger: many(quotaLedger),
}));

export const modelRelations = relations(models, ({ many }) => ({
  prices: many(modelPrices),
  requests: many(gatewayRequests),
}));

export const priceRelations = relations(modelPrices, ({ one, many }) => ({
  model: one(models, {
    fields: [modelPrices.modelId],
    references: [models.id],
  }),
  requests: many(gatewayRequests),
}));

export const requestRelations = relations(gatewayRequests, ({ one, many }) => ({
  account: one(accounts, {
    fields: [gatewayRequests.accountId],
    references: [accounts.id],
  }),
  quota: one(quotaBuckets, {
    fields: [gatewayRequests.quotaBucketId],
    references: [quotaBuckets.id],
  }),
  model: one(models, {
    fields: [gatewayRequests.modelId],
    references: [models.id],
  }),
  price: one(modelPrices, {
    fields: [gatewayRequests.priceVersionId],
    references: [modelPrices.id],
  }),
  ledger: many(quotaLedger),
}));
