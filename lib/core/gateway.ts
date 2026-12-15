import { reservationRates, resolvePrice, type PricingPolicy } from './pricing.ts';

export type Usage = {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cachedPromptTokens?: number;
  cacheWrite30mTokens?: number;
  cacheWrite12hTokens?: number;
};

export type PriceSnapshot = {
  inputMicrosPerMillion: number;
  outputMicrosPerMillion: number;
  pricingPolicy?: PricingPolicy | null;
  pricingAt?: number;
};

export type ReservationEstimate = {
  inputUpperBoundTokens: number;
  maxOutputTokens: number;
  reservedMicros: number;
};

export class GatewayValidationError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'GatewayValidationError';
    this.code = code;
  }
}

const PER_MILLION = BigInt(1_000_000);

export function calculateTokenCostMicros(
  tokens: number,
  priceMicrosPerMillion: number,
): number {
  assertNonNegativeSafeInteger(tokens, 'tokens');
  assertNonNegativeSafeInteger(priceMicrosPerMillion, 'priceMicrosPerMillion');

  const numerator = BigInt(tokens) * BigInt(priceMicrosPerMillion);
  const roundedUp = (numerator + PER_MILLION - BigInt(1)) / PER_MILLION;
  return bigintToSafeNumber(roundedUp, 'calculated cost');
}

export function calculateActualCostMicros(
  usage: Usage,
  price: PriceSnapshot,
): number {
  const rates = resolvePrice(usage, price);
  const cached = price.pricingPolicy ? usage.cachedPromptTokens ?? 0 : 0;
  assertNonNegativeSafeInteger(cached, 'cachedPromptTokens');
  if (cached > usage.promptTokens) throw new GatewayValidationError('invalid_usage', '缓存用量超过输入用量。');
  const write30=usage.cacheWrite30mTokens ?? 0, write12=usage.cacheWrite12hTokens ?? 0;
  if(write30+write12>0 && price.pricingPolicy?.kind!=='openai-cache')throw new GatewayValidationError('unknown_cache_write_price','缺少缓存写入费率。');
  if(cached+write30+write12>usage.promptTokens)throw new GatewayValidationError('invalid_usage','缓存分类用量超过总输入。');
  const ordinary=usage.promptTokens-cached-write30-write12;
  const writeCost=safeAdd(calculateTokenCostMicros(write30,Math.ceil(rates.inputMicrosPerMillion*1.25)),calculateTokenCostMicros(write12,Math.ceil(rates.inputMicrosPerMillion*2.5)),'cache writes');
  return safeAdd(writeCost,safeAdd(
    safeAdd(calculateTokenCostMicros(ordinary, rates.inputMicrosPerMillion),
      calculateTokenCostMicros(cached, rates.cachedInputMicrosPerMillion), 'input cost'),
    calculateTokenCostMicros(
      usage.completionTokens,
      rates.outputMicrosPerMillion,
    ),
    'actual cost',
  ), 'actual cost with cache writes');
}

export function estimateReservationMicros({
  body,
  contextWindow,
  modelMaxOutputTokens,
  price,
  measuredInputTokens,
}: {
  body: Record<string, unknown>;
  contextWindow: number;
  modelMaxOutputTokens: number;
  price: PriceSnapshot;
  measuredInputTokens?: number;
}): ReservationEstimate {
  assertPositiveSafeInteger(contextWindow, 'contextWindow');
  assertPositiveSafeInteger(modelMaxOutputTokens, 'modelMaxOutputTokens');

  const requestedMax = readRequestedMaxOutput(body);
  const maxOutputTokens = Math.min(
    requestedMax ?? modelMaxOutputTokens,
    modelMaxOutputTokens,
  );
  const inputCapacity = body.model === 'gpt-6.3-astra'
    ? Math.min(922_000, contextWindow - maxOutputTokens)
    : contextWindow - maxOutputTokens;
  // Only a server-obtained count may replace the full-context fallback.
  if (measuredInputTokens !== undefined && (!Number.isSafeInteger(measuredInputTokens) || measuredInputTokens < 0)) throw new GatewayValidationError('invalid_input_count', '输入 Token 核算结果无效。');
  const inputUpperBoundTokens = measuredInputTokens ?? inputCapacity;

  // A byte-derived UPPER bound exceeding the window does not prove that the
  // actual token count exceeds it. Only the provider's tokenizer can decide
  // input/vision context validity. Reservation already covers the full allowed
  // input window; keep that quota protection independently of admission.
  if (inputCapacity <= 0 || inputUpperBoundTokens > inputCapacity) {
    throw new GatewayValidationError(
      'context_length_exceeded',
      '输入内容与最大输出预算超过模型上下文容量。',
    );
  }

  const rates = reservationRates(price);
  const reservedMicros = safeAdd(
    calculateTokenCostMicros(
      inputUpperBoundTokens,
      rates.inputMicrosPerMillion,
    ),
    calculateTokenCostMicros(maxOutputTokens, rates.outputMicrosPerMillion),
    'reserved cost',
  );

  // A zero-price model still needs a positive reservation so the database state
  // machine can distinguish a real request from malformed input.
  return {
    inputUpperBoundTokens,
    maxOutputTokens,
    reservedMicros: Math.max(1, reservedMicros),
  };
}

export function createUpstreamRequest({
  url,
  providerKey,
  body,
  stream,
  timeoutMs,
  clientSignal,
}: {
  url: string | URL;
  providerKey: string;
  body: Record<string, unknown>;
  stream: boolean;
  timeoutMs: number;
  clientSignal: AbortSignal;
}) {
  assertPositiveSafeInteger(timeoutMs, 'timeoutMs');
  const signal = AbortSignal.any([
    clientSignal,
    AbortSignal.timeout(timeoutMs),
  ]);
  return new Request(url, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${providerKey}`,
      'content-type': 'application/json',
      accept: stream ? 'text/event-stream' : 'application/json',
      'user-agent': 'Stable-Cloud-Gateway/0.1',
      // Avoid compression buffers delaying small SSE events upstream.
      ...(stream ? { 'accept-encoding': 'identity' } : {}),
    },
    body: JSON.stringify(body),
    signal,
    // Workers forwards sensitive headers across origins when redirect is
    // "follow". Never allow a provider redirect to carry the platform key.
    redirect: 'manual',
  });
}

export function estimateInputTokenUpperBound(
  body: Record<string, unknown>,
): number {
  const billable = {
    // Image bytes/URLs are not text tokens. The provider validates visual
    // context; reservation below still covers the entire model context window.
    messages: Array.isArray(body.messages)
      ? body.messages.map((message) => {
          if (
            !message ||
            typeof message !== 'object' ||
            !Array.isArray(message.content)
          )
            return message;
          return {
            ...message,
            content: message.content.filter(
              (part: { type?: string }) => part?.type !== 'image_url',
            ),
          };
        })
      : body.messages,
    tools: body.tools,
    tool_choice: body.tool_choice,
    response_format: body.response_format,
  };
  const serialized = canonicalJson(billable);
  const bytes = new TextEncoder().encode(serialized).byteLength;
  const messageCount = Array.isArray(body.messages) ? body.messages.length : 0;

  // Byte count is deliberately conservative for common BPE tokenizers. Add a
  // fixed protocol allowance so roles and message framing are never undercounted.
  return bytes + messageCount * 16 + 64;
}

export function normalizeUsage(value: unknown): Usage | null {
  if (!value || typeof value !== 'object') return null;
  const candidate = value as Record<string, unknown>;
  const promptTokens = readUsageInteger(
    candidate.prompt_tokens ?? candidate.input_tokens,
  );
  const completionTokens = readUsageInteger(
    candidate.completion_tokens ?? candidate.output_tokens,
  );

  if (promptTokens === null || completionTokens === null) return null;
  const details = candidate.prompt_tokens_details ?? candidate.input_tokens_details;
  const detailHit = details && typeof details === 'object'
    ? (details as Record<string, unknown>).cached_tokens : undefined;
  const hitFields = [candidate.prompt_cache_hit_tokens, detailHit].filter(v => v !== undefined && v !== null);
  if (hitFields.some(v => readUsageInteger(v) === null)) return null;
  if (hitFields.length > 1 && hitFields.some(v => v !== hitFields[0])) return null;
  const missRaw = candidate.prompt_cache_miss_tokens;
  const hasMiss = missRaw !== undefined && missRaw !== null;
  const miss = hasMiss ? readUsageInteger(missRaw) : null;
  if (hasMiss && (miss === null || miss > promptTokens)) return null;
  const cached = hitFields.length ? Number(hitFields[0]) : hasMiss ? promptTokens - miss! : undefined;
  if (cached !== undefined && (cached > promptTokens || (hasMiss && cached + miss! !== promptTokens))) return null;
  const cacheWriteDetails=candidate.input_tokens_details as Record<string,unknown> | undefined;
  const writeRaw=cacheWriteDetails?.cache_write_tokens;
  const writes=writeRaw===undefined?0:readUsageInteger(writeRaw);
  const writeDetails=cacheWriteDetails?.cache_write_tokens_details as Record<string,unknown> | undefined;
  const write30=writeDetails?readUsageInteger(writeDetails.ttl_30m_tokens):writes;
  const write12=writeDetails?readUsageInteger(writeDetails.ttl_12h_tokens):0;
  if(writes===null||write30===null||write12===null||write30+write12!==writes||(cached??0)+writes>promptTokens)return null;
  const totalTokens = readUsageInteger(candidate.total_tokens);
  return {
    promptTokens,
    completionTokens,
    ...(cached === undefined ? {} : { cachedPromptTokens: cached }),
    ...(writes ? {cacheWrite30mTokens:write30,cacheWrite12hTokens:write12}:{}),
    totalTokens:
      totalTokens ?? safeAdd(promptTokens, completionTokens, 'total tokens'),
  };
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortJson(value));
}

export function assertChatCompletionBody(
  value: unknown,
): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new GatewayValidationError(
      'invalid_request',
      '请求体必须是 JSON 对象。',
    );
  }
  const body = value as Record<string, unknown>;
  if (typeof body.model !== 'string' || !body.model.trim()) {
    throw new GatewayValidationError('invalid_model', '必须提供模型 ID。');
  }
  if (!Array.isArray(body.messages) || body.messages.length === 0) {
    throw new GatewayValidationError(
      'invalid_messages',
      'messages 必须是非空数组。',
    );
  }
  assertMessages(body.messages);
  if (body.stream !== undefined && typeof body.stream !== 'boolean') {
    throw new GatewayValidationError('invalid_stream', 'stream 必须是布尔值。');
  }
}

function assertMessages(messages: unknown[]) {
  const allowedRoles = new Set([
    'system',
    'developer',
    'user',
    'assistant',
    'tool',
  ]);
  for (const message of messages) {
    if (!message || typeof message !== 'object' || Array.isArray(message)) {
      throw new GatewayValidationError(
        'invalid_messages',
        '每条消息必须是对象。',
      );
    }
    const record = message as Record<string, unknown>;
    if (typeof record.role !== 'string' || !allowedRoles.has(record.role)) {
      throw new GatewayValidationError(
        'invalid_messages',
        '消息角色不受支持。',
      );
    }
    const hasToolCalls =
      Array.isArray(record.tool_calls) && record.tool_calls.length > 0;
    const contentIsAllowed =
      typeof record.content === 'string' ||
      (record.role === 'assistant' && record.content == null && hasToolCalls) ||
      (Array.isArray(record.content) &&
        record.content.length > 0 &&
        record.content.every((part: unknown) =>
          isContentPart(part, record.role),
        ));
    if (!contentIsAllowed) {
      throw new GatewayValidationError(
        'multimodal_not_supported',
        '消息内容无效。支持文本及用户消息中的图片，暂不支持音频或视频。',
      );
    }
  }
}

function isContentPart(value: unknown, role: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const part = value as Record<string, unknown>;
  if (part.type === 'text') return typeof part.text === 'string';
  if (part.type !== 'image_url' || role !== 'user') return false;
  const image = part.image_url;
  if (!image || typeof image !== 'object' || Array.isArray(image)) return false;
  const { url, detail } = image as Record<string, unknown>;
  if (
    typeof url !== 'string' ||
    !url ||
    (detail !== undefined && (typeof detail !== 'string' || !['auto', 'low', 'high'].includes(detail)))
  )
    return false;
  if (/^data:image\/(?:png|jpeg|webp|gif);base64,/u.test(url)) {
    const data = url.slice(url.indexOf(',') + 1);
    return (
      data.length > 0 &&
      data.length % 4 === 0 &&
      /^[A-Za-z0-9+/]+={0,2}$/u.test(data)
    );
  }
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

export function prepareUpstreamBody({
  body,
  upstreamModel,
  maxOutputTokens,
  accountId,
}: {
  body: Record<string, unknown>;
  upstreamModel: string;
  maxOutputTokens: number;
  accountId: string;
}) {
  const allowedKeys = [
    'messages',
    'tools',
    'tool_choice',
    'temperature',
    'top_p',
    'stop',
    'presence_penalty',
    'frequency_penalty',
    'response_format',
    'reasoning_effort',
    'seed',
    'stream',
  ];
  const upstream: Record<string, unknown> = {};
  for (const key of allowedKeys) {
    if (body[key] !== undefined) upstream[key] = body[key];
  }
  upstream.model = upstreamModel;
  upstream.max_tokens = maxOutputTokens;
  upstream.user = accountId;
  if (body.stream === true) {
    upstream.stream_options = { include_usage: true };
  }
  return upstream;
}

function readRequestedMaxOutput(body: Record<string, unknown>) {
  const raw = body.max_completion_tokens ?? body.max_tokens;
  if (raw === undefined) return null;
  if (!Number.isSafeInteger(raw) || Number(raw) <= 0) {
    throw new GatewayValidationError(
      'invalid_max_tokens',
      '最大输出 Token 必须是正整数。',
    );
  }
  return Number(raw);
}

function readUsageInteger(value: unknown) {
  if (!Number.isSafeInteger(value) || Number(value) < 0) return null;
  return Number(value);
}

function sortJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortJson);
  if (!value || typeof value !== 'object') return value;
  const record = value as Record<string, unknown>;
  return Object.fromEntries(
    Object.keys(record)
      .sort()
      .map((key) => [key, sortJson(record[key])]),
  );
}

function safeAdd(left: number, right: number, label: string) {
  const sum = BigInt(left) + BigInt(right);
  return bigintToSafeNumber(sum, label);
}

function bigintToSafeNumber(value: bigint, label: string) {
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new GatewayValidationError(
      'numeric_overflow',
      `${label} 超出安全范围。`,
    );
  }
  return Number(value);
}

function assertNonNegativeSafeInteger(value: number, label: string) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new GatewayValidationError(
      'invalid_numeric_value',
      `${label} 必须是非负安全整数。`,
    );
  }
}

function assertPositiveSafeInteger(value: number, label: string) {
  assertNonNegativeSafeInteger(value, label);
  if (value === 0) {
    throw new GatewayValidationError(
      'invalid_numeric_value',
      `${label} 必须大于零。`,
    );
  }
}
