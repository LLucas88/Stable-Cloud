import {
  assertChatCompletionBody,
  createUpstreamRequest,
  estimateReservationMicros,
  GatewayValidationError,
  normalizeUsage,
  prepareUpstreamBody,
} from '@/lib/core/gateway';

import { createInputCountEgressOptions, providerFetch } from './openai-fetch';
import { DeepSeekTiming, deepSeekFetch } from './deepseek-transport';
import { authenticateRequest } from './auth';
import { assertAllowedUpstream, getD1, getIntegerSetting, getRequiredSecret } from './env';
import { hashSessionToken } from './crypto';
import { createMeteredSseStream } from './gateway-stream';
import { createRecoverableResponseStream } from './recoverable-response-stream';
import { beginResponseRecovery, recoveryFailureCode, recoveryUpstreamError } from './response-recovery';
import { AppError, readJson } from './http';
import { getModelSnapshot, resolveProviderKey } from './model-catalog';
import { upstreamError } from '@/lib/core/upstream-error';
import {
  markInflight,
  markUncertain,
  releaseRequest,
  reserveRequest,
  settleRequest,
} from './quota';

import { assertResponsesBody, responseReservationBody, supportsOpenAIResponses } from '../core/openai-responses';
import { legacyChatToResponses, legacyChatJson, legacyChatStream } from '../core/openai-legacy-chat';
import { countOpenAIInputTokens, InputTokenCountError } from '../core/openai-input-tokens';

export async function handleChatCompletion(request: Request, responses = false) {
  const startedAt = Date.now();
  const auth = await authenticateRequest(request);
  // Record arrival before validation/quota/upstream failures, and never let
  // an older concurrent request overwrite a newer arrival time.
  await (await getD1())
    .prepare(
      `UPDATE accounts
       SET last_model_request_at = MAX(COALESCE(last_model_request_at, 0), ?)
       WHERE id = ?`,
    )
    .bind(startedAt, auth.account.id)
    .run();
  const authenticatedAt = Date.now();
  const parsed = await readJson(request, 10 * 1024 * 1024);
  try {
    if (responses) assertResponsesBody(parsed); else assertChatCompletionBody(parsed);
  } catch (error) {
    if (error instanceof GatewayValidationError) {
      throw new AppError(
        400,
        error.code,
        error.message,
        'invalid_request_error',
      );
    }
    throw error;
  }
  const body = parsed as Record<string, unknown>;
  const model = await getModelSnapshot(String(body.model));
  const supported = model.provider === 'openai' && supportsOpenAIResponses(body.model) && model.upstreamModel === body.model && model.upstreamBaseUrl.replace(/\/$/, '') === 'https://api.openai.com/v1';
  if (responses && !supported) throw new AppError(400, 'invalid_responses_model', 'Responses 模型配置无效。');
  let legacy: Awaited<ReturnType<typeof legacyChatToResponses>> | undefined;
  if (!responses && supported) {
    try {
      const replaySecret = getRequiredSecret('SESSION_TOKEN_PEPPER');
      legacy = await legacyChatToResponses(body, model.maxOutputTokens, value =>
        hashSessionToken(JSON.stringify(['stable-legacy-openai', auth.account.id, value]), replaySecret),
      );
      assertResponsesBody(legacy.request);
    } catch (error) {
      if (error instanceof GatewayValidationError) throw new AppError(400, error.code, error.message, 'invalid_request_error');
      throw error;
    }
  }
  const upstreamResponses = responses || legacy !== undefined;
  const responsesBody = legacy?.request ?? body;
  if (['deepseek-search', 'deepseek-fetch'].includes(model.upstreamModel)) throw new AppError(400, 'web_requires_tool_endpoint', '请使用联网工具接口。');
  if (model.upstreamModel === 'glm-image' || model.upstreamModel.startsWith('gpt-image-')) throw new AppError(400, 'image_requires_image_endpoint', '请使用图片生成接口。');
  const modelReadyAt = Date.now();
  const idempotencyKey = request.headers.get('idempotency-key') ?? '';
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(idempotencyKey)) throw new AppError(400, 'invalid_idempotency_key', '需要有效的 Idempotency-Key。');

  let providerKey: string;
  let timeoutMs: number;
  let upstreamUrl: URL;
  try {
    const allowedBase = assertAllowedUpstream(model.upstreamBaseUrl);
    upstreamUrl = new URL(
      `${allowedBase.toString().replace(/\/$/u, '')}/${upstreamResponses ? 'responses' : 'chat/completions'}`,
    );
    providerKey = resolveProviderKey(model);
    timeoutMs = getIntegerSetting(
      'UPSTREAM_TIMEOUT_MS',
      600_000,
      10_000,
      900_000,
    );
  } catch {
    throw new AppError(
      503,
      'model_not_configured',
      '该模型尚未完成服务端配置。',
      'server_error',
    );
  }

  let estimate;
  try {
    const measuredInputTokens = upstreamResponses ? await countOpenAIInputTokens({ body: responsesBody, providerKey, signal: request.signal, ...createInputCountEgressOptions() }) : undefined;
    estimate = estimateReservationMicros({
      body: upstreamResponses ? responseReservationBody(responsesBody) : body,
      contextWindow: model.contextWindow,
      modelMaxOutputTokens: model.maxOutputTokens,
      price: model,
      measuredInputTokens,
    });
  } catch (error) {
    if (error instanceof InputTokenCountError) throw new AppError(503, error.code, error.message);
    if (error instanceof GatewayValidationError) {
      throw new AppError(400, error.code, error.message, 'invalid_request_error');
    }
    throw error;
  }
  const upstreamBody = upstreamResponses ? { ...responsesBody, model: model.upstreamModel, max_output_tokens: estimate.maxOutputTokens, store: false } : prepareUpstreamBody({
    body,
    upstreamModel: model.upstreamModel,
    maxOutputTokens: estimate.maxOutputTokens,
    accountId: auth.account.id,
  });
  const wantsRecovery = responses && body.stream === true && request.headers.get('x-stable-response-recovery') === '1';
  const createRequest = (clientSignal: AbortSignal) => createUpstreamRequest({
    url: upstreamUrl,
    providerKey,
    body: upstreamBody,
    stream: body.stream === true,
    timeoutMs,
    clientSignal,
  });
  const ordinaryRequest = wantsRecovery ? undefined : createRequest(request.signal);

  let reservation;
  try {
    reservation = await reserveRequest({
      auth,
      model,
      body,
      idempotencyKey,
      estimate,
    });
  } catch (error) {
    if (error instanceof GatewayValidationError) {
      throw new AppError(
        400,
        error.code,
        error.message,
        'invalid_request_error',
      );
    }
    throw error;
  }
  const saveRecovery = wantsRecovery ? await beginResponseRecovery(reservation, timeoutMs) : undefined;
  // Keep the original request bounded by the provider deadline after disconnect.
  const upstreamRequest = ordinaryRequest ?? createRequest(saveRecovery ? new AbortController().signal : request.signal);
  const stopBeforeDispatch = async () => {
    await releaseRequest(reservation, 'client_aborted_before_upstream');
    await saveRecovery?.();
    throw new AppError(
      499,
      'client_closed_request',
      '客户端已取消请求。',
      'request_error',
    );
  };
  if (request.signal.aborted || upstreamRequest.signal.aborted) await stopBeforeDispatch();
  await markInflight(reservation);
  if (saveRecovery && (request.signal.aborted || upstreamRequest.signal.aborted)) await stopBeforeDispatch();
  const upstreamStartedAt = Date.now();

  const timing = model.provider === 'deepseek' && upstreamUrl.origin === 'https://api.deepseek.com'
    ? new DeepSeekTiming(reservation.id) : undefined;
  let upstream: Response;
  try {
    if (wantsRecovery) upstreamRequest.headers.set('X-Client-Request-Id', reservation.id);
    upstream = timing ? await deepSeekFetch(upstreamRequest, timing) : await providerFetch(upstreamRequest);
    timing?.mark('headersMs');
    if (!upstream.ok || body.stream !== true) timing?.finish('http_' + upstream.status);
  } catch (error) {
    timing?.finish('before_headers_error', error);
    const failureCode = !saveRecovery && request.signal.aborted
      ? 'client_aborted'
      : error instanceof DOMException && error.name === 'TimeoutError'
        ? 'upstream_timeout'
        : 'upstream_network_error';
    await saveRecovery?.();
    await markUncertain(reservation, wantsRecovery ? recoveryFailureCode(failureCode) : failureCode);
    if (wantsRecovery) return recoveryUpstreamError(reservation.id);
    throw new AppError(
      502,
      'upstream_unavailable',
      '模型服务暂时不可用。',
      'server_error',
    );
  }

  const serverTiming = [
    `auth;dur=${authenticatedAt - startedAt}`,
    `model;dur=${modelReadyAt - authenticatedAt}`,
    `quota;dur=${upstreamStartedAt - modelReadyAt}`,
    `upstream_headers;dur=${Date.now() - upstreamStartedAt}`,
  ].join(', ');

  if (upstream.status >= 300 && upstream.status < 400) {
    await discardResponse(upstream);
    await saveRecovery?.();
    await markUncertain(reservation, `upstream_redirect_${upstream.status}`);
    throw new AppError(
      502,
      'upstream_redirect_rejected',
      '模型服务返回了不允许的重定向。',
      'server_error',
    );
  }

  if (!upstream.ok) {
    await discardResponse(upstream);
    await saveRecovery?.();
    if (upstream.status >= 400 && upstream.status < 500) {
      await releaseRequest(reservation, `upstream_${upstream.status}`);
    } else {
      await markUncertain(reservation, `upstream_${upstream.status}`);
    }
    const failure = upstreamError(upstream.status);
    throw new AppError(failure.status, failure.code, failure.message, 'server_error');
  }

  if (body.stream === true) {
    if (!upstream.body) {
      await saveRecovery?.();
      await markUncertain(reservation, 'upstream_body_missing');
      throw new AppError(
        502,
        'upstream_body_missing',
        '模型服务没有返回响应流。',
        'server_error',
      );
    }
    const metered = createMeteredSseStream(upstream.body, reservation, saveRecovery ? 16 * 1024 * 1024 : undefined, timing);
    const downstream = saveRecovery ? createRecoverableResponseStream(metered, saveRecovery, upstreamRequest.signal, request.signal) : metered;
    return new Response(legacy ? legacyChatStream(metered, legacy) : downstream, {
      status: 200,
      headers: {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        'x-accel-buffering': 'no',
        ...(saveRecovery ? { 'x-stable-response-recovery': '1' } : {}),
        'x-stable-request-id': reservation.id,
        'server-timing': serverTiming,
      },
    });
  }

  let text: string;
  try {
    text = await upstream.text();
  } catch {
    await markUncertain(reservation, 'upstream_body_read_error');
    throw new AppError(
      502,
      'invalid_upstream_response',
      '模型服务响应读取失败。',
      'server_error',
    );
  }
  let payload: Record<string, unknown>;
  try {
    const parsedPayload: unknown = JSON.parse(text);
    if (
      !parsedPayload ||
      typeof parsedPayload !== 'object' ||
      Array.isArray(parsedPayload)
    ) {
      throw new Error('Upstream JSON must be an object.');
    }
    payload = parsedPayload as Record<string, unknown>;
  } catch {
    await markUncertain(reservation, 'invalid_upstream_json');
    throw new AppError(
      502,
      'invalid_upstream_response',
      '模型服务返回了无效响应。',
      'server_error',
    );
  }
  const usage = normalizeUsage(payload.usage);
  if (usage) {
    try {
      await settleRequest(
        reservation,
        usage,
        typeof payload.id === 'string' ? payload.id : undefined,
      );
    } catch {
      await markUncertain(reservation, 'settlement_failed');
    }
  } else {
    await markUncertain(reservation, 'usage_missing');
  }
  let downstream = payload;
  if (legacy) {
    try { downstream = await legacyChatJson(payload, legacy); }
    catch { throw new AppError(502, 'invalid_upstream_response', '模型响应未正常完成。', 'server_error'); }
  }
  return Response.json(downstream, {
    headers: {
      'x-stable-request-id': reservation.id,
      'server-timing': serverTiming,
    },
  });
}

async function discardResponse(response: Response) {
  try {
    await response.body?.cancel();
  } catch {
    // The response is already rejected; cancellation is best-effort cleanup.
  }
}
