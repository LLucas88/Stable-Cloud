import { authenticateRequest } from './auth';
import { getD1, getRequiredSecret } from './env';
import { noStoreJson } from './http';
import type { ReservedRequest } from './quota';

export const maxRecoverableBytes = 1024 * 1024;
const retentionMs = 10 * 60_000;
const requestIdFormat = /^req_[A-Za-z0-9_-]{8,100}$/;
const recoveryFailureSuffix = ':response_recovery';
const recoveryFailures = ['client_aborted', 'upstream_timeout', 'upstream_network_error'].map(code => code + recoveryFailureSuffix);

export function recoveryFailureCode(code: string) {
  const marked = code + recoveryFailureSuffix;
  return recoveryFailures.includes(marked) ? marked : code;
}

export function recoveryUpstreamError(requestId: string) {
  const id = requestIdFormat.test(requestId) ? requestId : undefined;
  return noStoreJson({ error: {
    type: 'server_error', code: 'upstream_unavailable', message: '模型服务暂时不可用。', param: null,
    request_state: 'unknown', ...(id ? { request_id: id } : {}),
  } }, { status: 502, ...(id ? { headers: { 'x-stable-request-id': id } } : {}) });
}
const encoder = new TextEncoder();
const domain = encoder.encode('stable-cloud-response-recovery-v1');
const sweeping = new WeakSet<D1Database>();

async function key() {
  const material = await crypto.subtle.importKey(
    'raw', encoder.encode(getRequiredSecret('SESSION_TOKEN_PEPPER')), 'HKDF', false, ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', info: domain, salt: new Uint8Array(32) },
    material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
  );
}

function binding(requestId: string, accountId: string, expiresAt: number) {
  return encoder.encode(JSON.stringify([requestId, accountId, expiresAt]));
}

function scheduleExpiry(db: D1Database) {
  if (sweeping.has(db)) return;
  const timer = setInterval(() => {
    void db.prepare('DELETE FROM gateway_response_recovery WHERE expires_at <= ?')
      .bind(Date.now()).run().catch(() => {});
  }, 60_000);
  (timer as { unref?: () => void }).unref?.();
  sweeping.add(db);
}

export type CompletedResponse = {
  id: string;
  status: 'completed';
  output: Record<string, unknown>[];
  usage?: Record<string, unknown>;
};

export async function beginResponseRecovery(reservation: ReservedRequest, timeoutMs: number) {
  const { id: requestId, accountId } = reservation;
  try {
    const db = await getD1();
    const encryptionKey = await key();
    const now = Date.now();
    const pendingExpiry = now + timeoutMs + 60_000;
    await db.batch([
      db.prepare('DELETE FROM gateway_response_recovery WHERE expires_at <= ?').bind(now),
      db.prepare('INSERT INTO gateway_response_recovery (request_id, expires_at) VALUES (?, ?)')
        .bind(requestId, pendingExpiry),
    ]);
    scheduleExpiry(db);
    return async (response?: CompletedResponse) => {
      try {
        const plaintext = response ? encoder.encode(JSON.stringify(response)) : undefined;
        if (!plaintext || plaintext.byteLength > maxRecoverableBytes) {
          await db.prepare('DELETE FROM gateway_response_recovery WHERE request_id = ?').bind(requestId).run();
          return;
        }
        const expiresAt = Date.now() + retentionMs;
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const ciphertext = await crypto.subtle.encrypt(
          { name: 'AES-GCM', iv, additionalData: binding(requestId, accountId, expiresAt) },
          encryptionKey, plaintext,
        );
        await db.prepare('UPDATE gateway_response_recovery SET iv = ?, ciphertext = ?, expires_at = ? WHERE request_id = ?')
          .bind(iv, ciphertext, expiresAt, requestId).run();
      } catch {
        // Recovery storage must not change the original stream or its billing.
        await db.prepare('DELETE FROM gateway_response_recovery WHERE request_id = ?')
          .bind(requestId).run().catch(() => {});
      }
    };
  } catch {
    // Web traffic still uses the original streaming path if recovery storage
    // is temporarily unavailable or the schema has yet to be installed.
    return undefined;
  }
}
export type SaveResponseRecovery = NonNullable<Awaited<ReturnType<typeof beginResponseRecovery>>>;

export async function recoverResponse(request: Request, requestId: string) {
  const { account } = await authenticateRequest(request, { touchSession: false });
  const unavailable = () => noStoreJson({ request_id: requestId, status: 'unavailable' }, { status: 404 });
  if (!requestIdFormat.test(requestId)) return unavailable();
  const db = await getD1();
  const row = await db.prepare(`
    SELECT r.state, r.failure_code, recovery.iv, recovery.ciphertext, recovery.expires_at
    FROM gateway_requests r
    LEFT JOIN gateway_response_recovery recovery ON recovery.request_id = r.id AND recovery.expires_at > ?
    WHERE r.id = ? AND r.account_id = ?
      AND (recovery.request_id IS NOT NULL OR r.failure_code IN (?, ?, ?))
  `).bind(Date.now(), requestId, account.id, ...recoveryFailures).first<{
    state: string;
    failure_code: string | null;
    iv: ArrayBuffer | Uint8Array | number[] | null;
    ciphertext: ArrayBuffer | Uint8Array | number[] | null;
    expires_at: number | null;
  }>();
  if (!row) return unavailable();
  const headers = { 'x-stable-request-id': requestId };
  // The original accounting row retains opted-in uncertainty after the
  // encrypted response cache is gone. Only the verified owner sees it.
  if ((!row.iv || !row.ciphertext) && row.failure_code && recoveryFailures.includes(row.failure_code)) {
    const status = row.state === 'uncertain' ? 'pending_confirmation' : 'unavailable';
    return noStoreJson({ request_id: requestId, status }, { headers });
  }
  if (row.expires_at === null) return unavailable();
  if (!row.iv || !row.ciphertext) {
    // Settlement can complete just before the detached collector saves.
    return noStoreJson({ request_id: requestId, status: 'in_progress' }, { headers });
  }
  try {
    const iv = row.iv instanceof ArrayBuffer ? new Uint8Array(row.iv) : Uint8Array.from(row.iv);
    const ciphertext = row.ciphertext instanceof ArrayBuffer ? new Uint8Array(row.ciphertext) : Uint8Array.from(row.ciphertext);
    if (iv.byteLength !== 12 || ciphertext.byteLength > maxRecoverableBytes + 16) return unavailable();
    const plaintext = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv, additionalData: binding(requestId, account.id, row.expires_at) },
      await key(), ciphertext,
    );
    if (row.expires_at <= Date.now()) return unavailable();
    return noStoreJson({
      request_id: requestId, status: 'completed', response: JSON.parse(new TextDecoder().decode(plaintext)),
    }, { headers });
  } catch {
    return unavailable();
  }
}
