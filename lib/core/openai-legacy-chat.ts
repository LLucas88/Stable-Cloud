import { GatewayValidationError } from './gateway.ts';

// Transitional Chat Completions protocol for the shipped Stable desktop.
// The public Responses API and non-OpenAI routes do not use this adapter.
type JsonObject = Record<string, any>;
type Seal = (value: string) => Promise<string>;
const encoder = new TextEncoder();
const replayPrefix = 'stable-openai-replay-v1.';
const maxReplayLength = 512 * 1024;
const maxEventLength = 4 * 1024 * 1024;
const own = (object: JsonObject, key: string) => Object.hasOwn(object, key);
const isObject = (value: unknown): value is JsonObject =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

function invalid(detail: string): never {
  throw new GatewayValidationError('invalid_responses_request', detail);
}

function replayInput(encoded: string) {
  try {
    const bytes = Uint8Array.from(atob(encoded.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0));
    const decoded: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (isObject(decoded) && Array.isArray(decoded.items) && decoded.items.every(validReasoning) &&
        Array.isArray(decoded.callIds) && decoded.callIds.every(id => typeof id === 'string' && id) &&
        new Set(decoded.callIds).size === decoded.callIds.length) {
      return { items: decoded.items as JsonObject[], callIds: decoded.callIds as string[] };
    }
  } catch {}
  return invalid('工具调用的推理记录无效。请开启新对话后再试。');
}

function validReasoning(item: unknown): item is JsonObject {
  return isObject(item) && item.type === 'reasoning' && typeof item.id === 'string' &&
    typeof item.encrypted_content === 'string' && item.encrypted_content.length > 0;
}

function replayScope(model: string, encoded: string) {
  return JSON.stringify([replayPrefix, model, encoded]);
}

async function decodeReplay(value: string, model: string, ids: string[], seal: Seal) {
  if (value.length > maxReplayLength) return invalid('工具调用的推理记录过长。');
  const pattern = /stable-openai-replay-v1\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{43})/gy;
  const beforeCall = new Map<string, JsonObject[]>();
  const retainedIds = new Set<string>();
  const verified = new Set<string>();
  let offset = 0;
  while (offset < value.length) {
    const match = pattern.exec(value);
    if (!match) return invalid('工具调用的推理记录无效。请开启新对话后再试。');
    offset = pattern.lastIndex;
    const [record, encoded, signature] = match;
    // The old desktop can merge adjacent assistant blocks and repeat the same
    // protected record when a provider tool batch was split between them.
    if (verified.has(record)) continue;
    const expected = await seal(replayScope(model, encoded));
    let distance = 0;
    for (let index = 0; index < signature.length; index++) {
      distance |= signature.charCodeAt(index) ^ expected.charCodeAt(index);
    }
    if (distance) return invalid('工具调用的推理记录与当前账号或模型不符。');
    const replay = replayInput(encoded);
    const targets = ids.filter(id => replay.callIds.includes(id));
    if (!targets.length || targets.some(id => retainedIds.has(id)))
      return invalid('工具调用的推理记录与保留的工具不符。');
    beforeCall.set(targets[0], replay.items);
    targets.forEach(id => retainedIds.add(id));
    verified.add(record);
  }
  return beforeCall;
}

async function encodeReplay(
  output: JsonObject[], calls: JsonObject[], model: string, seal: Seal,
) {
  if (!calls.length) return undefined;
  const items = output.filter(validReasoning).map(item => ({
    type: item.type, id: item.id, encrypted_content: item.encrypted_content, summary: [],
  }));
  if (!items.length) return undefined;
  const bytes = encoder.encode(JSON.stringify({ items, callIds: calls.map(call => call.call_id) }));
  if (bytes.length > maxReplayLength / 2) throw new Error('Reasoning replay exceeds limit');
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  const encoded = btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
  return replayPrefix + encoded + '.' + await seal(replayScope(model, encoded));
}

async function toolAlias(name: string) {
  if (/^[a-zA-Z0-9_-]{1,64}$/.test(name)) return name;
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(name)));
  return 'tool_' + [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('').slice(0, 48);
}

const supportedKeys = new Set([
  'model', 'messages', 'max_tokens', 'max_completion_tokens', 'stream',
  'stream_options', 'tools', 'tool_choice', 'parallel_tool_calls', 'reasoning_effort',
  'response_format', 'temperature', 'top_p', 'stop', 'n', 'user',
]);

export async function legacyChatToResponses(
  body: JsonObject, modelMaxOutput: number, seal: Seal,
) {
  if (Object.keys(body).some(key => !supportedKeys.has(key)) || (own(body, 'n') && body.n !== 1))
    invalid('当前模型不支持这些 Chat Completions 参数。');
  if (body.stream_options !== undefined &&
      (!isObject(body.stream_options) || Object.keys(body.stream_options).some(key => key !== 'include_usage') ||
       typeof body.stream_options.include_usage !== 'boolean'))
    invalid('不支持该 stream_options 参数。');
  const names = new Map<string, string>();
  const alias = async (name: unknown) => {
    if (typeof name !== 'string' || !name || name.length > 512) return invalid('工具名称无效。');
    const key = await toolAlias(name);
    if (names.has(key) && names.get(key) !== name) return invalid('工具名称冲突。');
    names.set(key, name);
    return key;
  };
  const tools: JsonObject[] = [];
  if (body.tools !== undefined) {
    if (!Array.isArray(body.tools)) invalid('工具定义无效。');
    for (const tool of body.tools) {
      if (!isObject(tool) || tool.type !== 'function' || !isObject(tool.function))
        invalid('只支持由客户端执行的函数工具。');
      const fn = tool.function;
      if (fn.parameters !== undefined && !isObject(fn.parameters) ||
          fn.description !== undefined && typeof fn.description !== 'string' ||
          fn.strict !== undefined && typeof fn.strict !== 'boolean')
        invalid('函数定义无效。');
      const name = await alias(fn.name);
      if (tools.some(candidate => candidate.name === name)) invalid('工具名称重复。');
      tools.push({
        type: 'function', name, description: fn.description || '',
        parameters: fn.parameters ?? { type: 'object', properties: {} },
        strict: fn.strict ?? false,
      });
    }
  }
  const input: JsonObject[] = [];
  for (const message of body.messages) {
    const { role } = message;
    if (role === 'tool') {
      if (typeof message.tool_call_id !== 'string' || !message.tool_call_id)
        invalid('工具结果缺少调用标识。');
      const output = typeof message.content === 'string' ? message.content :
        message.content.map((part: JsonObject) => ({ type: 'input_text', text: part.text }));
      input.push({ type: 'function_call_output', call_id: message.tool_call_id, output });
      continue;
    }
    const parts: JsonObject[] = typeof message.content === 'string'
      ? [{ type: 'text', text: message.content }] : message.content || [];
    const content = parts.filter(part => part.type !== 'text' || part.text).map(part =>
      part.type === 'text' ? { type: role === 'assistant' ? 'output_text' : 'input_text', text: part.text }
      : { type: 'input_image', image_url: part.image_url.url, ...(part.image_url.detail ? { detail: part.image_url.detail } : {}) },
    );
    if (content.length) input.push({ role: role === 'system' ? 'developer' : role, content });
    if (message.tool_calls === undefined) continue;
    if (role !== 'assistant' || !Array.isArray(message.tool_calls)) invalid('工具历史无效。');
    const calls: JsonObject[] = [];
    for (const call of message.tool_calls) {
      if (!isObject(call) || call.type !== 'function' || typeof call.id !== 'string' || !call.id ||
          !isObject(call.function) || typeof call.function.arguments !== 'string' ||
          calls.some(seen => seen.call_id === call.id)) invalid('工具调用记录无效。');
      calls.push({
        type: 'function_call', call_id: call.id, name: await alias(call.function.name),
        arguments: call.function.arguments,
      });
    }
    const replay = calls.length && typeof message.reasoning_content === 'string' && message.reasoning_content.startsWith(replayPrefix)
      ? await decodeReplay(message.reasoning_content, body.model, calls.map(call => call.call_id), seal) : null;
    for (const call of calls) {
      input.push(...(replay?.get(call.call_id) || []), call);
    }
  }
  let toolChoice = body.tool_choice;
  if (isObject(toolChoice)) {
    if (toolChoice.type !== 'function' || !isObject(toolChoice.function)) invalid('工具选择方式无效。');
    const name = await alias(toolChoice.function.name);
    if (!tools.some(tool => tool.name === name)) invalid('指定的工具未定义。');
    toolChoice = { type: 'function', name };
  } else if (toolChoice !== undefined && !['auto', 'none', 'required'].includes(toolChoice)) {
    invalid('工具选择方式无效。');
  }
  if (body.parallel_tool_calls !== undefined && typeof body.parallel_tool_calls !== 'boolean')
    invalid('并行工具参数无效。');
  const format = body.response_format;
  let text: JsonObject | undefined;
  if (format !== undefined) {
    if (!isObject(format) || !['json_schema', 'json_object', 'text'].includes(format.type) ||
      (format.type === 'json_schema' && !isObject(format.json_schema))) invalid('响应格式无效。');
    text = { format: format.type === 'json_schema'
      ? { ...format.json_schema, type: 'json_schema' } : { type: format.type } };
  }
  const maxOutput = body.max_completion_tokens ?? body.max_tokens ?? modelMaxOutput;
  if (!Number.isSafeInteger(maxOutput) || maxOutput < 1) invalid('最大输出须为正整数。');
  const request = {
    model: body.model,
    input,
    store: false,
    stream: body.stream === true,
    include: ['reasoning.encrypted_content'],
    max_output_tokens: Math.min(maxOutput, modelMaxOutput, 128_000),
    ...(tools.length ? { tools } : {}),
    ...(toolChoice !== undefined ? { tool_choice: toolChoice } : {}),
    ...(body.parallel_tool_calls !== undefined ? { parallel_tool_calls: body.parallel_tool_calls } : {}),
    ...(body.reasoning_effort !== undefined ? { reasoning: { effort: body.reasoning_effort } } : {}),
    ...(text ? { text } : {}),
  };
  return { request, names, seal, includeUsage: body.stream_options?.include_usage === true };
}

type LegacyRequest = Awaited<ReturnType<typeof legacyChatToResponses>>;

function usageOf(response: JsonObject) {
  const usage = response.usage;
  if (!isObject(usage) || !Number.isSafeInteger(usage.input_tokens) || !Number.isSafeInteger(usage.output_tokens)) return;
  return {
    prompt_tokens: usage.input_tokens,
    completion_tokens: usage.output_tokens,
    total_tokens: usage.total_tokens ?? usage.input_tokens + usage.output_tokens,
    ...(usage.input_tokens_details ? { prompt_tokens_details: usage.input_tokens_details } : {}),
    ...(usage.output_tokens_details ? { completion_tokens_details: usage.output_tokens_details } : {}),
  };
}

async function completed(
  response: JsonObject, legacy: LegacyRequest, doneItems: Map<number, JsonObject> = new Map(),
) {
  if (!Array.isArray(response.output) ||
      !(response.status === 'completed' || (response.status === 'incomplete' && response.incomplete_details?.reason === 'max_output_tokens')))
    throw new Error('Upstream Responses did not finish successfully.');
  const output = response.output.length ? response.output : [...doneItems].sort(([a], [b]) => a - b).map(([, item]) => item);
  const calls = response.status === 'completed' ? output.filter(item => item.type === 'function_call') : [];
  const ids = new Set<string>();
  const toolCalls = calls.map((call, index) => {
    if (typeof call.call_id !== 'string' || !call.call_id || ids.has(call.call_id) ||
        typeof call.name !== 'string' || typeof call.arguments !== 'string' ||
        (call.status && call.status !== 'completed')) throw new Error('Invalid upstream tool call.');
    ids.add(call.call_id);
    return { index, id: call.call_id, type: 'function', function: { name: legacy.names.get(call.name) || call.name, arguments: call.arguments } };
  });
  const text = output.filter(item => item.type === 'message')
    .flatMap(item => Array.isArray(item.content) ? item.content : [])
    .map(part => part.type === 'output_text' ? part.text || '' : part.type === 'refusal' ? part.refusal || '' : '').join('');
  const replay = await encodeReplay(output, calls, legacy.request.model, legacy.seal);
  const finish = response.status === 'incomplete' ? 'length' : toolCalls.length ? 'tool_calls' : 'stop';
  return { finish, text, toolCalls, replay, usage: usageOf(response) };
}

export async function legacyChatJson(response: JsonObject, legacy: LegacyRequest) {
  const result = await completed(response, legacy);
  return {
    id: response.id, object: 'chat.completion', created: response.created_at, model: legacy.request.model,
    choices: [{ index: 0, finish_reason: result.finish, message: {
      role: 'assistant', content: result.text || null,
      ...(result.replay ? { reasoning_content: result.replay } : {}),
      ...(result.toolCalls.length ? { tool_calls: result.toolCalls.map(({ index, ...tool }) => tool) } : {}),
    } }],
    usage: result.usage,
  };
}

// Meter the original stream before this transform. Cache only one SSE frame and
// completed item metadata, not the raw response body. A terminal event is
// required before any function call is released to downstream clients.
export function legacyChatStream(
  raw: ReadableStream<Uint8Array>, legacy: LegacyRequest,
) {
  const decoder = new TextDecoder();
  let buffer = '';
  let id = '';
  let created = Math.floor(Date.now() / 1000);
  let emittedText = '';
  let terminal = false;
  const items = new Map<number, JsonObject>();
  const emit = (controller: TransformStreamDefaultController<Uint8Array>, value: unknown) =>
    controller.enqueue(encoder.encode('data: ' + JSON.stringify(value) + '\n\n'));
  const chunk = (controller: TransformStreamDefaultController<Uint8Array>, choices: JsonObject[], usage?: JsonObject) =>
    emit(controller, {
      id, object: 'chat.completion.chunk', created, model: legacy.request.model, choices, ...(usage ? { usage } : {}),
    });
  const fail = (controller: TransformStreamDefaultController<Uint8Array>) => {
    terminal = true;
    emit(controller, { error: { type: 'server_error', code: 'invalid_upstream_response', message: '模型响应未正常完成。' } });
  };
  const frame = async (controller: TransformStreamDefaultController<Uint8Array>, value: string) => {
    if (terminal) return;
    const data = value.split('\n').filter(line => line.startsWith('data:'))
      .map(line => line.slice(5).replace(/^ /, '')).join('\n');
    if (!data || data === '[DONE]') return;
    try {
      const event = JSON.parse(data);
      if (event.type === 'response.created') {
        id = event.response?.id || '';
        created = event.response?.created_at ?? created;
        chunk(controller, [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }]);
      } else if (event.type === 'response.output_item.done') {
        if (!Number.isInteger(event.output_index) || event.output_index < 0 ||
            !isObject(event.item) || items.has(event.output_index)) throw new Error('Invalid item');
        items.set(event.output_index, event.item);
      } else if (event.type === 'response.output_text.delta' || event.type === 'response.refusal.delta') {
        if (typeof event.delta !== 'string') throw new Error('Invalid text delta');
        emittedText += event.delta;
        chunk(controller, [{ index: 0, delta: { content: event.delta }, finish_reason: null }]);
      } else if (event.type === 'response.completed' || event.type === 'response.incomplete') {
        const response = event.response;
        const result = await completed(response, legacy, items);
        id = response.id || id;
        created = response.created_at ?? created;
        if (emittedText && result.text && emittedText !== result.text) throw new Error('Text mismatch');
        if (!emittedText && result.text) chunk(controller, [{ index: 0, delta: { content: result.text }, finish_reason: null }]);
        chunk(controller, [{ index: 0, finish_reason: result.finish, delta: {
          ...(result.replay ? { reasoning_content: result.replay } : {}),
          ...(result.toolCalls.length ? { tool_calls: result.toolCalls } : {}),
        } }]);
        if (legacy.includeUsage && result.usage) chunk(controller, [], result.usage);
        controller.enqueue(encoder.encode('data: [DONE]\n\n'));
        terminal = true;
      } else if (event.type === 'error' || event.type === 'response.failed') {
        fail(controller);
      }
    } catch {
      fail(controller);
    }
  };
  const consume = async (controller: TransformStreamDefaultController<Uint8Array>) => {
    buffer = buffer.replaceAll('\r\n', '\n');
    let end: number;
    while ((end = buffer.indexOf('\n\n')) >= 0) {
      if (end > maxEventLength) fail(controller);
      else await frame(controller, buffer.slice(0, end));
      buffer = buffer.slice(end + 2);
      if (terminal) { buffer = ''; return; }
    }
    if (buffer.length > maxEventLength) { buffer = ''; fail(controller); }
  };
  return raw.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    async transform(bytes, controller) {
      if (terminal) return;
      buffer += decoder.decode(bytes, { stream: true });
      await consume(controller);
    },
    async flush(controller) {
      if (terminal) return;
      buffer += decoder.decode();
      await consume(controller);
      if (!terminal && buffer.trim()) await frame(controller, buffer);
      if (!terminal) fail(controller);
    },
  }));
}

