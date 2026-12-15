import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { SqliteD1 } from '../runtime/sqlite-d1.mjs';

const root = new URL('../', import.meta.url);
const db = new SqliteD1(':memory:');
globalThis.testLoginDb = db;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === './env') {
      const mock = 'export const getD1 = () => globalThis.testLoginDb, getRequiredSecret = () => "test-only", getIntegerSetting = (_, fallback) => fallback;';
      return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(mock) };
    }
    if (specifier.startsWith('@/')) return next(new URL(specifier.slice(2) + '.ts', root).href, context);
    if (specifier.startsWith('.') && !specifier.endsWith('.ts')) return next(specifier + '.ts', context);
    return next(specifier, context);
  },
});
const { POST: client } = await import('../app/api/auth/login/route.ts');
const { POST: admin } = await import('../app/api/web/auth/login/route.ts');
const { hashPassword } = await import('../lib/server/crypto.ts');
await db.exec(`
  CREATE TABLE login_attempts(key TEXT PRIMARY KEY, failure_count, window_started_at, blocked_until, updated_at);
  CREATE TABLE accounts(id, username, display_name, role, status, password_algorithm, password_hash, password_salt, password_iterations, must_change_password, auth_version);
  CREATE TABLE sessions(id, account_id, token_hash, auth_version, device_id, device_name, platform, app_version, expires_at, revoked_at, last_seen_at, created_at);
  CREATE TABLE quota_buckets(id, account_id, status, currency, limit_micros, spent_micros, reserved_micros, period_start, period_end);
  CREATE TABLE audit_logs(actor_account_id, target_account_id, action, entity_type, entity_id, metadata_json, created_at);
`);
const password = 'ExampleOnly-12345';
const digest = await hashPassword(password, 100000);
for (const name of ['alpha', 'bravo', 'member']) {
  db.database.prepare("INSERT INTO accounts VALUES (?, ?, ?, ?, 'active', ?, ?, ?, ?, 0, 1)")
    .run(name, name, name, name === 'member' ? 'member' : 'admin', digest.algorithm, digest.hash, digest.salt, digest.iterations);
}

async function attempt(route, expected, pass = password, username = 'alpha', ip = '192.0.2.1') {
  const response = await route(new Request('https://test.invalid/login', {
    method: 'POST',
    headers: { origin: 'https://test.invalid', 'content-type': 'application/json', 'x-forwarded-for': ip },
    body: JSON.stringify({ username, password: pass, device: { id: 'test', name: 'test', platform: 'web', appVersion: '1' } }),
  }));
  const body = await response.json();
  assert.equal(response.status, expected, body.error?.code);
  if (expected === 429) assert.equal(body.error.code, 'login_rate_limited');
  if (expected === 200) assert.ok(route === admin ? response.headers.get('set-cookie') : body.device_token);
}

test.beforeEach(() => db.database.exec('DELETE FROM login_attempts'));
test.after(() => db.close());
for (const [name, first, other] of [['client', client, admin], ['admin', admin, client]]) {
  test(name + ' lock stays local for both account and IP', async () => {
    for (let i = 0; i < 5; i++) await attempt(first, 401, 'wrong');
    await attempt(first, 429, password, 'alpha', '192.0.2.2');
    await attempt(first, 429, password, 'bravo');
    await attempt(other, 200);
    await attempt(first, 429);
    db.database.exec('UPDATE login_attempts SET blocked_until = 0');
    await attempt(first, 200);
  });
  test(name + ' failures survive success on other route', async () => {
    for (let i = 0; i < 4; i++) await attempt(first, 401, 'wrong');
    await attempt(other, 200);
    await attempt(first, 401, 'wrong');
    await attempt(first, 429, password, 'alpha', '192.0.2.2');
  });
}
test('member cannot enter admin console', async () => {
  await attempt(admin, 403, password, 'member');
  await attempt(client, 200, password, 'member');
});
