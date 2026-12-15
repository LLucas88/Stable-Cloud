import assert from 'node:assert/strict';
import test from 'node:test';

import { createManagedInputCountOptions } from '../lib/core/openai-count-egress.ts';
import { countOpenAIInputTokens } from '../lib/core/openai-input-tokens.ts';

const countUrl = 'https://api.openai.com/v1/responses/input_tokens';

test('managed count has two bounded attempts and retries through a distinct healthy configured exit', async (t) => {
  const deadlines: number[] = [];
  t.mock.method(AbortSignal, 'timeout', (ms: number) => {
    deadlines.push(ms);
    return new AbortController().signal;
  });
  const routed: (string | number)[] = [];
  const attempts: number[] = [];
  let checks = 0;
  const managed = createManagedInputCountOptions({
    defaultFetch: async (request) => {
      assert.equal(request.url, countUrl);
      routed.push('managed');
      return new Response(null, { status: 503 });
    },
    getHealth: async () => {
      checks++;
      return { active: checks === 1 ? 'backup-2' : 'primary', nodes: [
        { id: 'primary', healthy: checks > 1 }, { id: 'backup', healthy: false },
        { id: 'backup-2', healthy: true }, { id: 'backup-3', healthy: true },
      ] };
    },
    fetchViaExit: async (request, port) => {
      assert.equal(request.url, countUrl);
      assert.equal(request.method, 'POST');
      routed.push(port);
      return Response.json({ object: 'response.input_tokens', input_tokens: 7 });
    },
  });
  const count = await countOpenAIInputTokens({
    body: { model: 'gpt-6.2-sol', input: 'fixture' },
    providerKey: 'fixture', signal: new AbortController().signal,
    timeoutMs: managed.timeoutMs, retryDelayMs: 0,
    fetchImpl: (request, attempt) => {
      attempts.push(attempt);
      return managed.fetchImpl(request, attempt);
    },
    onDiagnostic: () => {},
  });
  assert.equal(count, 7);
  assert.deepEqual(attempts, [1, 2]);
  assert.deepEqual(routed, ['managed', 10839]);
  assert.deepEqual(deadlines, [9_500, 9_500]);
  assert.equal(checks, 2);
});

test('alternate routing never touches generation, another origin, an unknown exit, or a cancelled request', async () => {
  let defaultCalls = 0;
  let alternates = 0;
  const managed = createManagedInputCountOptions({
    defaultFetch: async () => { defaultCalls++; return new Response(); },
    getHealth: async () => ({ active: 'primary', nodes: [
      { id: 'primary', healthy: true }, { id: 'unknown', healthy: true },
    ] }),
    fetchViaExit: async () => { alternates++; return new Response(); },
  });
  const fetchCount = managed.fetchImpl;
  await fetchCount(new Request('https://api.openai.com/v1/responses', { method: 'POST' }), 2);
  await fetchCount(new Request('https://other.invalid/v1/responses/input_tokens', { method: 'POST' }), 2);
  await fetchCount(new Request(countUrl), 2);
  await fetchCount(new Request(countUrl, { method: 'POST' }), 1);
  await fetchCount(new Request(countUrl, { method: 'POST' }), 2);
  await assert.rejects(fetchCount(new Request(countUrl, {
    method: 'POST', signal: AbortSignal.abort(),
  }), 2), { name: 'AbortError' });
  assert.equal(defaultCalls, 5);
  assert.equal(alternates, 0);
});

test('count keeps the original timeout with one healthy known exit or unavailable health', async (t) => {
  const deadlines: number[] = [];
  t.mock.method(AbortSignal, 'timeout', (ms: number) => {
    deadlines.push(ms);
    return new AbortController().signal;
  });
  for (const healthy of [true, false]) {
    const managed = createManagedInputCountOptions({
      defaultFetch: async () => Response.json({ object: 'response.input_tokens', input_tokens: 8 }),
      getHealth: async () => ({ active: healthy ? 'backup-2' : null, nodes: [
        {id: 'backup-2', healthy}, {id: 'backup-2', healthy},
        {id: 'unknown', healthy: true}, {id: 'primary-3', healthy: false},
      ] }),
      fetchViaExit: async () => { throw new Error('unexpected alternate'); },
    });
    assert.equal(await countOpenAIInputTokens({
      ...managed, body: { model: 'gpt-6.2-astra', input: 'fixture' },
      providerKey: 'fixture', signal: new AbortController().signal,
    }), 8);
  }
  assert.deepEqual(deadlines, [15_000, 15_000]);
});

test('new Linux exits use their fixed ports and health checking stays inside the total budget', async (t) => {
  let now = 50_000;
  const deadlines: number[] = [];
  t.mock.method(Date, 'now', () => now);
  t.mock.method(AbortSignal, 'timeout', (ms: number) => {
    deadlines.push(ms);
    return new AbortController().signal;
  });
  for (const [id, expectedPort] of [['primary-2', 10830], ['primary-3', 10831]] as const) {
    const managed = createManagedInputCountOptions({
      defaultFetch: async () => { now += 9_450; return new Response(null, { status: 503 }); },
      getHealth: async () => {
        now += 1_500;
        return { active: 'backup-2', nodes: [
          {id: 'backup-2', healthy: true}, {id, healthy: true},
        ] };
      },
      fetchViaExit: async (_, port) => {
        assert.equal(port, expectedPort);
        return Response.json({ object: 'response.input_tokens', input_tokens: 9 });
      },
    });
    assert.equal(await countOpenAIInputTokens({
      ...managed, body: { model: 'gpt-6.2-astra', input: 'fixture' },
      providerKey: 'fixture', signal: new AbortController().signal,
      retryDelayMs: 0, onDiagnostic: () => {},
    }), 9);
  }
  assert.deepEqual(deadlines, [9_500, 9_050, 9_500, 9_050]);
});
