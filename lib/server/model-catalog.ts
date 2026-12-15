import { supportsOpenAIResponses } from '../core/openai-responses';
import { createId } from './crypto';
import { assertAllowedUpstream, getD1, getProviderSecret } from './env';
import { AppError } from './http';
import type { AuthContext } from './auth';
import { parsePricingPolicy, type PricingPolicy } from '../core/pricing';

export type ModelSnapshot = {
  id: string;
  displayName: string;
  provider: string;
  upstreamModel: string;
  upstreamBaseUrl: string;
  secretName: string;
  contextWindow: number;
  maxOutputTokens: number;
  priceVersionId: string;
  currency: string;
  inputMicrosPerMillion: number;
  outputMicrosPerMillion: number;
  pricingPolicy: PricingPolicy | null;
  pricingAt: number;
};

export async function getModelSnapshot(modelId: string, now = Date.now()) {
  const row = await (await getD1())
    .prepare(
      `SELECT
        m.id, m.display_name, m.provider, m.upstream_model,
        m.upstream_base_url, m.secret_name, m.context_window,
        m.max_output_tokens, p.id AS price_version_id, p.currency,
        p.input_micros_per_million, p.output_micros_per_million, p.pricing_policy_json
      FROM models m
      JOIN model_prices p ON p.model_id = m.id
      WHERE m.id = ? AND m.status = 'active'
        AND p.effective_at <= ?
        AND (p.retired_at IS NULL OR p.retired_at > ?)
      ORDER BY p.effective_at DESC
      LIMIT 1`,
    )
    .bind(modelId, now, now)
    .first<Record<string, unknown>>();
  if (!row) {
    throw new AppError(
      404,
      'model_not_found',
      '模型不存在或已停用。',
      'invalid_request_error',
    );
  }
  return mapModelSnapshot(row, now);
}

export async function listPublicModels() {
  const now = Date.now();
  const rows = await (await getD1())
    .prepare(
      `SELECT
        m.id, m.display_name, m.provider, m.context_window,
        m.max_output_tokens, m.created_at
      FROM models m
      WHERE m.status = 'active' AND m.upstream_model NOT IN ('deepseek-search', 'deepseek-fetch') AND m.upstream_model <> 'glm-image' AND m.upstream_model NOT LIKE 'gpt-image-%'
        AND EXISTS (
          SELECT 1 FROM model_prices p
          WHERE p.model_id = m.id AND p.effective_at <= ?
            AND (p.retired_at IS NULL OR p.retired_at > ?)
        )
      ORDER BY m.display_name`,
    )
    .bind(now, now)
    .all<Record<string, unknown>>();
  return rows.results.map((row) => ({
    id: row.id,
    object: 'model',
    created: Math.floor(Number(row.created_at) / 1_000),
    owned_by: 'stable',
    display_name: row.display_name,
    provider: row.provider,
    context_window: row.context_window,
    max_output_tokens: row.max_output_tokens,
    responses_supported: row.provider === 'openai' && supportsOpenAIResponses(row.id),
  }));
}

export async function listAdminModels() {
  const rows = await (await getD1())
    .prepare(
      `SELECT
        m.id, m.display_name, m.provider, m.upstream_model,
        m.upstream_base_url, m.secret_name, m.context_window,
        m.max_output_tokens, m.status, m.created_at, m.updated_at,
        p.id AS price_version_id, p.currency,
        p.input_micros_per_million, p.output_micros_per_million,
        p.effective_at, p.pricing_policy_json
      FROM models m
      LEFT JOIN model_prices p ON p.model_id = m.id AND p.retired_at IS NULL
      ORDER BY m.display_name, p.effective_at DESC`,
    )
    .all<Record<string, unknown>>();
  return rows.results.map((row) => ({
    id: row.id,
    displayName: row.display_name,
    provider: row.provider,
    upstreamModel: row.upstream_model,
    upstreamBaseUrl: row.upstream_base_url,
    secretName: row.secret_name,
    contextWindow: row.context_window,
    maxOutputTokens: row.max_output_tokens,
    status: row.status,
    price: row.price_version_id
      ? {
          id: row.price_version_id,
          currency: row.currency,
          inputMicrosPerMillion: row.input_micros_per_million,
          outputMicrosPerMillion: row.output_micros_per_million,
          pricingPolicy: parsePricingPolicy(row.pricing_policy_json),
          effectiveAt: new Date(Number(row.effective_at)).toISOString(),
        }
      : null,
  }));
}

export async function createModel(
  actor: AuthContext,
  input: {
    id: string;
    displayName: string;
    provider: string;
    upstreamModel: string;
    upstreamBaseUrl: string;
    secretName: string;
    contextWindow: number;
    maxOutputTokens: number;
    status: 'active' | 'disabled';
    currency: string;
    inputMicrosPerMillion: number;
    outputMicrosPerMillion: number;
  },
) {
  if (!/^[a-z0-9][a-z0-9._:-]{1,127}$/.test(input.id)) {
    throw new AppError(400, 'invalid_model_id', '模型 ID 格式不正确。');
  }
  if (!/^[A-Z][A-Z0-9_]*_API_KEY$/.test(input.secretName)) {
    throw new AppError(
      400,
      'invalid_secret_name',
      '模型 Secret 名称不符合安全规则。',
    );
  }
  if (input.maxOutputTokens > input.contextWindow) {
    throw new AppError(
      400,
      'invalid_model_limits',
      '最大输出不能超过上下文长度。',
    );
  }
  let upstream: URL;
  try {
    upstream = assertAllowedUpstream(input.upstreamBaseUrl);
  } catch (error) {
    throw new AppError(400, 'upstream_not_allowed', String(error));
  }
  const normalizedBaseUrl = upstream.toString().replace(/\/$/u, '');
  if (input.status === 'active') assertProviderConfigured(input.secretName);
  const priceVersionId = createId('price');
  const now = Date.now();
  const db = await getD1();
  try {
    await db.batch([
      db
        .prepare(
          `INSERT INTO models (
            id, display_name, provider, upstream_model, upstream_base_url,
            secret_name, context_window, max_output_tokens, status,
            created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          input.id,
          input.displayName,
          input.provider,
          input.upstreamModel,
          normalizedBaseUrl,
          input.secretName,
          input.contextWindow,
          input.maxOutputTokens,
          input.status,
          now,
          now,
        ),
      db
        .prepare(
          `INSERT INTO model_prices (
            id, model_id, currency, input_micros_per_million,
            output_micros_per_million, effective_at, retired_at, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?)`,
        )
        .bind(
          priceVersionId,
          input.id,
          input.currency,
          input.inputMicrosPerMillion,
          input.outputMicrosPerMillion,
          now,
          now,
        ),
      db
        .prepare(
          `INSERT INTO audit_logs (
            actor_account_id, action, entity_type, entity_id, after_json, created_at
          ) VALUES (?, 'model.created', 'model', ?, ?, ?)`,
        )
        .bind(
          actor.account.id,
          input.id,
          JSON.stringify({
            id: input.id,
            provider: input.provider,
            upstreamBaseUrl: normalizedBaseUrl,
            secretName: input.secretName,
            status: input.status,
            priceVersionId,
          }),
          now,
        ),
    ]);
  } catch (error) {
    if (String(error).includes('UNIQUE constraint failed: models.id')) {
      throw new AppError(409, 'model_exists', '该模型 ID 已存在。');
    }
    throw error;
  }
  return { id: input.id, priceVersionId };
}

export async function updateModel(
  actor: AuthContext,
  modelId: string,
  changes: {
    displayName?: string;
    upstreamModel?: string;
    status?: 'active' | 'disabled';
    price?: {
      currency: string;
      inputMicrosPerMillion: number;
      outputMicrosPerMillion: number;
    };
  },
) {
  const db = await getD1();
  const current = await db
    .prepare(
      `SELECT
        m.id, m.display_name, m.upstream_model, m.status, m.secret_name,
        p.id AS price_id, p.currency,
        p.input_micros_per_million, p.output_micros_per_million, p.pricing_policy_json
      FROM models m
      LEFT JOIN model_prices p ON p.model_id = m.id AND p.retired_at IS NULL
      WHERE m.id = ?
      ORDER BY p.effective_at DESC LIMIT 1`,
    )
    .bind(modelId)
    .first<Record<string, unknown>>();
  if (!current) throw new AppError(404, 'model_not_found', '模型不存在。');
  if (changes.status === 'active') {
    assertProviderConfigured(String(current.secret_name));
    if (!current.price_id && !changes.price) throw new AppError(400, 'price_not_configured', '请先核实并配置模型价格。');
    if (parsePricingPolicy(current.pricing_policy_json)?.reviewRequired?.length) {
      throw new AppError(400, 'pricing_review_required', '该模型的计费边界尚待核实，核实后再启用。');
    }
  }
  if (changes.price && current.pricing_policy_json) {
    throw new AppError(409, 'versioned_policy_required', '该模型采用缓存或分档计价，请通过已核验的价格配置更新完整规则，不能仅覆盖输入输出单价。');
  }
  if (
    changes.displayName === undefined &&
    changes.upstreamModel === undefined &&
    changes.status === undefined &&
    changes.price === undefined
  ) {
    throw new AppError(400, 'no_changes', '没有需要更新的字段。');
  }
  const now = Date.now();
  const statements: D1PreparedStatement[] = [];
  if (changes.displayName !== undefined || changes.upstreamModel !== undefined || changes.status !== undefined) {
    statements.push(
      db
        .prepare(
          `UPDATE models
           SET display_name = COALESCE(?, display_name),
               upstream_model = COALESCE(?, upstream_model),
               status = COALESCE(?, status), updated_at = ?
           WHERE id = ?`,
        )
        .bind(
          changes.displayName ?? null,
          changes.upstreamModel ?? null,
          changes.status ?? null,
          now,
          modelId,
        ),
    );
  }
  let priceVersionId: string | undefined;
  if (changes.price) {
    priceVersionId = createId('price');
    statements.push(
      db
        .prepare(
          `UPDATE model_prices SET retired_at = ?
           WHERE model_id = ? AND retired_at IS NULL`,
        )
        .bind(now, modelId),
    );
    statements.push(
      db
        .prepare(
          `INSERT INTO model_prices (
            id, model_id, currency, input_micros_per_million,
            output_micros_per_million, effective_at, retired_at, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?)`,
        )
        .bind(
          priceVersionId,
          modelId,
          changes.price.currency,
          changes.price.inputMicrosPerMillion,
          changes.price.outputMicrosPerMillion,
          now,
          now,
        ),
    );
  }
  statements.push(
    db
      .prepare(
        `INSERT INTO audit_logs (
          actor_account_id, action, entity_type, entity_id,
          before_json, after_json, created_at
        ) VALUES (?, 'model.updated', 'model', ?, ?, ?, ?)`,
      )
      .bind(
        actor.account.id,
        modelId,
        JSON.stringify({
          displayName: current.display_name,
          upstreamModel: current.upstream_model,
          status: current.status,
          priceId: current.price_id,
          currency: current.currency,
          inputMicrosPerMillion: current.input_micros_per_million,
          outputMicrosPerMillion: current.output_micros_per_million,
        }),
        JSON.stringify({ ...changes, priceVersionId }),
        now,
      ),
  );
  await db.batch(statements);
  return { id: modelId, priceVersionId };
}

export function resolveProviderKey(model: ModelSnapshot) {
  return getProviderSecret(model.secretName);
}

function assertProviderConfigured(secretName: string) {
  try { getProviderSecret(secretName); } catch {
    throw new AppError(400, 'model_not_configured', '服务器尚未配置此模型的 API Key，暂不能启用。');
  }
}

function mapModelSnapshot(row: Record<string, unknown>, now: number): ModelSnapshot {
  return {
    id: String(row.id),
    displayName: String(row.display_name),
    provider: String(row.provider),
    upstreamModel: String(row.upstream_model),
    upstreamBaseUrl: String(row.upstream_base_url),
    secretName: String(row.secret_name),
    contextWindow: Number(row.context_window),
    maxOutputTokens: Number(row.max_output_tokens),
    priceVersionId: String(row.price_version_id),
    currency: String(row.currency),
    inputMicrosPerMillion: Number(row.input_micros_per_million),
    outputMicrosPerMillion: Number(row.output_micros_per_million),
    pricingPolicy: parsePricingPolicy(row.pricing_policy_json),
    pricingAt: now,
  };
}
