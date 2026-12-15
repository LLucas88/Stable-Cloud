import { d1MutationApplied } from '../core/d1-result';
import { encryptPassword, decryptPassword } from './password-vault';
import {
  createId,
  createOpaqueToken,
  createTemporaryPassword,
  hashPassword,
  hashSessionToken,
  MAX_PASSWORD_PBKDF2_ITERATIONS,
  normalizeUsername,
  sha256,
  verifyPassword,
  type PasswordDigest,
} from './crypto';
import { getD1, getIntegerSetting, getRequiredSecret } from './env';
import {
  AppError,
  assertSameOriginMutation,
  readAuthenticationToken,
} from './http';

type AccountRow = {
  id: string;
  username: string;
  display_name: string;
  role: 'admin' | 'member';
  status: 'active' | 'disabled';
  password_algorithm: 'pbkdf2-sha256';
  password_hash: string;
  password_salt: string;
  password_iterations: number;
  must_change_password: number;
  auth_version: number;
};

type SessionRow = {
  session_id: string;
  device_id: string;
  device_name: string;
  platform: string;
  app_version: string;
  expires_at: number;
  session_auth_version: number;
  last_seen_at: number;
};

type QuotaRow = {
  id: string;
  currency: string;
  limit_micros: number;
  spent_micros: number;
  reserved_micros: number;
  period_start: number;
  period_end: number;
};

export type AuthContext = {
  account: {
    id: string;
    username: string;
    displayName: string;
    role: 'admin' | 'member';
    status: 'active' | 'disabled';
    mustChangePassword: boolean;
    authVersion: number;
  };
  session: {
    id: string;
    deviceId: string;
    deviceName: string;
    platform: string;
    appVersion: string;
    expiresAt: number;
  };
  password: PasswordDigest;
  credentialSource: 'bearer' | 'cookie';
};

export type DeviceInput = {
  id: string;
  name: string;
  platform: string;
  appVersion: string;
};

export async function authenticateRequest(
  request: Request,
  options: {
    allowPasswordChangeRequired?: boolean;
    allowCookie?: boolean;
    touchSession?: boolean;
  } = {},
): Promise<AuthContext> {
  const credential = readAuthenticationToken(request);
  if (credential.source === 'cookie' && !options.allowCookie) {
    throw new AppError(
      401,
      'invalid_authentication',
      '管理网页登录不能用于设备接口。',
      'authentication_error',
    );
  }
  if (credential.source === 'cookie') await assertSameOriginMutation(request);
  const tokenHash = await hashSessionToken(
    credential.token,
    getRequiredSecret('SESSION_TOKEN_PEPPER'),
  );
  const now = Date.now();
  const row = await (await getD1())
    .prepare(
      `SELECT
        a.id, a.username, a.display_name, a.role, a.status,
        a.password_algorithm, a.password_hash, a.password_salt,
        a.password_iterations, a.must_change_password, a.auth_version,
        s.id AS session_id, s.device_id, s.device_name, s.platform,
        s.app_version, s.expires_at, s.auth_version AS session_auth_version,
        s.last_seen_at
      FROM sessions s
      JOIN accounts a ON a.id = s.account_id
      WHERE s.token_hash = ?
        AND s.revoked_at IS NULL
        AND s.expires_at > ?
      LIMIT 1`,
    )
    .bind(tokenHash, now)
    .first<AccountRow & SessionRow>();

  if (!row || row.session_auth_version !== row.auth_version) {
    throw new AppError(
      401,
      'invalid_authentication',
      '登录已失效，请重新登录。',
      'authentication_error',
    );
  }
  if (
    (credential.source === 'cookie' && row.platform !== 'web') ||
    (credential.source === 'bearer' && row.platform === 'web')
  ) {
    throw new AppError(
      401,
      'invalid_authentication',
      '登录凭证不能用于当前入口。',
      'authentication_error',
    );
  }
  if (row.status !== 'active') {
    throw new AppError(
      403,
      'account_disabled',
      '账号已停用。',
      'authentication_error',
    );
  }
  if (row.must_change_password && !options.allowPasswordChangeRequired) {
    throw new AppError(
      403,
      'password_change_required',
      '首次登录后必须先修改临时密码。',
      'authentication_error',
    );
  }

  // Activity metadata may lag by up to a minute; authorization above is always
  // read fresh. This timestamp is not used for expiry or revocation decisions.
  if (options.touchSession !== false && now - row.last_seen_at >= 60_000) {
    await (await getD1())
      .prepare(
        'UPDATE sessions SET last_seen_at = MAX(last_seen_at, ?) WHERE id = ?',
      )
      .bind(now, row.session_id)
      .run();
  }

  return mapAuthContext(row, credential.source);
}

export async function requireAdmin(request: Request) {
  const auth = await authenticateRequest(request, { allowCookie: true });
  if (auth.account.role !== 'admin') {
    throw new AppError(
      403,
      'admin_required',
      '需要管理员权限。',
      'permission_error',
    );
  }
  return auth;
}

export async function login({
  username,
  password,
  device,
  source,
  requiredRole,
}: {
  username: string;
  password: string;
  device: DeviceInput;
  source: string;
  requiredRole?: 'admin';
}) {
  let normalizedUsername: string;
  try {
    normalizedUsername = normalizeUsername(username);
  } catch {
    normalizedUsername = username
      .normalize('NFKC')
      .trim()
      .toLowerCase()
      .slice(0, 64);
  }
  const attemptKeys = await loginAttemptKeys(
    normalizedUsername,
    source,
    requiredRole === 'admin' ? 'web-admin' : 'client',
  );
  await assertLoginAllowed(attemptKeys);

  const row = await (await getD1())
    .prepare('SELECT * FROM accounts WHERE username = ? LIMIT 1')
    .bind(normalizedUsername)
    .first<AccountRow>();

  const digest: PasswordDigest = row
    ? {
        algorithm: row.password_algorithm,
        hash: row.password_hash,
        salt: row.password_salt,
        iterations: row.password_iterations,
      }
    : {
        algorithm: 'pbkdf2-sha256',
        hash: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
        salt: 'AAAAAAAAAAAAAAAAAAAAAA',
        iterations: passwordIterations(),
      };
  const passwordMatches = await verifyPassword(password, digest);

  if (!row || !passwordMatches) {
    await recordLoginFailure(attemptKeys);
    throw new AppError(
      401,
      'invalid_credentials',
      '账号或密码错误。',
      'authentication_error',
    );
  }
  if (row.status !== 'active') {
    throw new AppError(
      403,
      'account_disabled',
      '账号已停用。',
      'authentication_error',
    );
  }
  if (requiredRole && row.role !== requiredRole) {
    throw new AppError(
      403,
      'admin_required',
      '该账号没有管理后台权限。',
      'permission_error',
    );
  }

  await (await getD1())
    .prepare('DELETE FROM login_attempts WHERE key = ?')
    .bind(attemptKeys[0])
    .run();

  const session = await createSession(
    row,
    device,
    requiredRole
      ? getIntegerSetting('WEB_SESSION_TTL_SECONDS', 43_200, 1_800, 604_800)
      : undefined,
  );
  const quotas = (await getCurrentQuotas(row.id)).map(publicQuota);
  await writeAudit({
    actorAccountId: row.id,
    targetAccountId: row.id,
    action: 'auth.login',
    entityType: 'session',
    entityId: session.id,
    metadata: { deviceId: device.id, platform: device.platform },
  });

  return {
    account: publicAccount(row),
    deviceToken: session.token,
    tokenType: 'Bearer',
    expiresAt: new Date(session.expiresAt).toISOString(),
    quota: quotas[0] ?? null,
    quotas,
  };
}

export async function logout(request: Request) {
  const auth = await authenticateRequest(request, {
    allowPasswordChangeRequired: true,
    allowCookie: true,
  });
  const now = Date.now();
  await (await getD1())
    .prepare(
      'UPDATE sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL',
    )
    .bind(now, auth.session.id)
    .run();
  await writeAudit({
    actorAccountId: auth.account.id,
    targetAccountId: auth.account.id,
    action: 'auth.logout',
    entityType: 'session',
    entityId: auth.session.id,
  });
  return auth;
}

export async function changePassword(
  request: Request,
  currentPassword: string,
  newPassword: string,
) {
  const auth = await authenticateRequest(request, {
    allowPasswordChangeRequired: true,
    allowCookie: true,
  });
  const matches = await verifyPassword(currentPassword, auth.password);
  if (!matches) {
    throw new AppError(400, 'invalid_current_password', '当前密码错误。');
  }

  const digest = await hashPassword(newPassword, passwordIterations());
  const ciphertext = auth.account.role === 'member' ? await encryptPassword(newPassword, auth.account.id, digest.hash, getRequiredSecret('PASSWORD_VAULT_KEY')) : null;
  const now = Date.now();
  const newAuthVersion = auth.account.authVersion + 1;
  const session = await buildSession(
    auth.account.id,
    newAuthVersion,
    {
      id: auth.session.deviceId,
      name: auth.session.deviceName,
      platform: auth.session.platform,
      appVersion: auth.session.appVersion,
    },
    now,
  );
  const db = await getD1();
  await db.batch([
    db
      .prepare(
        `UPDATE accounts
         SET password_ciphertext = ?, password_algorithm = ?, password_hash = ?, password_salt = ?,
             password_iterations = ?, must_change_password = 0,
             auth_version = ?, updated_at = ?
         WHERE id = ?`,
      )
      .bind(
        ciphertext,
        digest.algorithm,
        digest.hash,
        digest.salt,
        digest.iterations,
        newAuthVersion,
        now,
        auth.account.id,
      ),
    db
      .prepare(
        'UPDATE sessions SET revoked_at = ? WHERE account_id = ? AND revoked_at IS NULL',
      )
      .bind(now, auth.account.id),
    session.statement,
  ]);
  await writeAudit({
    actorAccountId: auth.account.id,
    targetAccountId: auth.account.id,
    action: 'auth.password_changed',
    entityType: 'account',
    entityId: auth.account.id,
  });
  return {
    deviceToken: session.token,
    tokenType: 'Bearer',
    expiresAt: new Date(session.expiresAt).toISOString(),
  };
}

export async function bootstrapAdmin({
  username,
  displayName,
  password,
  limitMicros,
  currency = 'CNY',
  periodDays = 30,
}: {
  username: string;
  displayName: string;
  password: string;
  limitMicros: number;
  currency?: string;
  periodDays?: number;
}) {
  const db = await getD1();
  const existing = await db
    .prepare('SELECT COUNT(*) AS count FROM accounts')
    .first<{ count: number }>();
  if ((existing?.count ?? 0) > 0) {
    throw new AppError(409, 'already_initialized', '系统已经完成初始化。');
  }
  const normalizedUsername = normalizeUsername(username);
  const digest = await hashPassword(password, passwordIterations());
  const now = Date.now();
  const accountId = createId('acc');
  const quotaId = createId('quota');
  const periodEnd = now + periodDays * 86_400_000;

  try {
    await db.batch([
      // The fixed primary key is the authoritative one-time bootstrap lock.
      // D1 runs a batch transactionally, so concurrent callers cannot both
      // create an administrator after observing an empty accounts table.
      db
        .prepare(
          `INSERT INTO system_state (key, value, updated_at)
           VALUES ('bootstrap', ?, ?)`,
        )
        .bind(accountId, now),
      db
        .prepare(
          `INSERT INTO accounts (
            id, username, display_name, role, status,
            password_algorithm, password_hash, password_salt,
            password_iterations, must_change_password, auth_version,
            created_at, updated_at
          ) VALUES (?, ?, ?, 'admin', 'active', ?, ?, ?, ?, 0, 1, ?, ?)`,
        )
        .bind(
          accountId,
          normalizedUsername,
          displayName,
          digest.algorithm,
          digest.hash,
          digest.salt,
          digest.iterations,
          now,
          now,
        ),
      db
        .prepare(
          `INSERT INTO quota_buckets (
            id, account_id, currency, limit_micros, spent_micros,
            reserved_micros, period_start, period_end, status, created_at, updated_at
          ) VALUES (?, ?, ?, ?, 0, 0, ?, ?, 'active', ?, ?)`,
        )
        .bind(
          quotaId,
          accountId,
          currency,
          limitMicros,
          now,
          periodEnd,
          now,
          now,
        ),
      db
        .prepare(
          `INSERT INTO audit_logs (
            actor_account_id, target_account_id, action, entity_type,
            entity_id, metadata_json, created_at
          ) VALUES (?, ?, 'system.bootstrap', 'account', ?, ?, ?)`,
        )
        .bind(
          accountId,
          accountId,
          accountId,
          JSON.stringify({ currency, limitMicros, periodDays }),
          now,
        ),
    ]);
  } catch (error) {
    if (String(error).includes('system_state.key')) {
      throw new AppError(409, 'already_initialized', '系统已经完成初始化。');
    }
    throw error;
  }
  return { accountId, username: normalizedUsername, quotaId };
}

export async function isSystemInitialized() {
  const row = await (await getD1())
    .prepare(
      "SELECT 1 AS initialized FROM system_state WHERE key = 'bootstrap' LIMIT 1",
    )
    .first<{ initialized: number }>();
  return Boolean(row?.initialized);
}

export async function createMemberAccount(
  actor: AuthContext,
  input: {
    username: string;
    displayName: string;
    limitMicros: number;
    currency?: string;
    periodDays?: number;
    temporaryPassword?: string;
  },
) {
  const temporaryPassword =
    input.temporaryPassword ?? createTemporaryPassword();
  const normalizedUsername = normalizeUsername(input.username);
  const digest = await hashPassword(temporaryPassword, passwordIterations());
  const currency = input.currency ?? 'CNY';
  const periodDays = input.periodDays ?? 30;
  const now = Date.now();
  const periodEnd = now + periodDays * 86_400_000;
  const accountId = createId('acc');
  const ciphertext = await encryptPassword(temporaryPassword, accountId, digest.hash, getRequiredSecret('PASSWORD_VAULT_KEY'));
  const quotaId = createId('quota');
  const db = await getD1();

  try {
    await db.batch([
      db
        .prepare(
          `INSERT INTO accounts (
            id, username, display_name, role, status,
            password_ciphertext, password_algorithm, password_hash, password_salt,
            password_iterations, must_change_password, auth_version,
            created_at, updated_at
          ) VALUES (?, ?, ?, 'member', 'active', ?, ?, ?, ?, ?, 1, 1, ?, ?)`,
        )
        .bind(
          accountId,
          normalizedUsername,
          input.displayName,
          ciphertext,
          digest.algorithm,
          digest.hash,
          digest.salt,
          digest.iterations,
          now,
          now,
        ),
      db
        .prepare(
          `INSERT INTO quota_buckets (
            id, account_id, currency, limit_micros, spent_micros,
            reserved_micros, period_start, period_end, status, created_at, updated_at
          ) VALUES (?, ?, ?, ?, 0, 0, ?, ?, 'active', ?, ?)`,
        )
        .bind(
          quotaId,
          accountId,
          currency,
          input.limitMicros,
          now,
          periodEnd,
          now,
          now,
        ),
      db
        .prepare(
          `INSERT INTO audit_logs (
            actor_account_id, target_account_id, action, entity_type,
            entity_id, after_json, created_at
          ) VALUES (?, ?, 'account.created', 'account', ?, ?, ?)`,
        )
        .bind(
          actor.account.id,
          accountId,
          accountId,
          JSON.stringify({
            username: normalizedUsername,
            currency,
            limitMicros: input.limitMicros,
          }),
          now,
        ),
    ]);
  } catch (error) {
    if (String(error).includes('uidx_accounts_username')) {
      throw new AppError(409, 'username_exists', '该账号名已经存在。');
    }
    throw error;
  }
  return {
    account: {
      id: accountId,
      username: normalizedUsername,
      displayName: input.displayName,
      role: 'member' as const,
      status: 'active' as const,
      mustChangePassword: true,
    },
    quota: {
      id: quotaId,
      currency,
      limitMicros: input.limitMicros,
      spentMicros: 0,
      reservedMicros: 0,
      remainingMicros: input.limitMicros,
      periodStart: new Date(now).toISOString(),
      periodEnd: new Date(periodEnd).toISOString(),
    },
    temporaryPassword,
  };
}

type AccountListRow = Pick<
  AccountRow,
  'id' | 'username' | 'display_name' | 'role' | 'status' | 'must_change_password' | 'auth_version'
> & {
  created_at: number;
  password_available: number;
  last_model_request_at: number | null;
  quota_id: string | null;
} & Omit<QuotaRow, 'id'>;

function mapAccountListRow(row: AccountListRow) {
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    role: row.role,
    status: row.status,
    mustChangePassword: Boolean(row.must_change_password),
    authVersion: row.auth_version,
    passwordAvailable: Boolean(row.password_available),
    lastModelRequestAt: row.last_model_request_at == null
      ? null
      : new Date(row.last_model_request_at).toISOString(),
    createdAt: new Date(row.created_at).toISOString(),
    quota: null as ReturnType<typeof publicQuota> | null,
    quotas: [] as ReturnType<typeof publicQuota>[],
  };
}

export async function listAccounts() {
  const rows = await (await getD1())
    .prepare(
      `SELECT
        a.id, a.username, a.display_name, a.role, a.status,
        a.must_change_password, a.auth_version, a.created_at,
        (a.password_ciphertext IS NOT NULL) AS password_available,
        COALESCE(a.last_model_request_at,
          (SELECT MAX(g.created_at) FROM gateway_requests g WHERE g.account_id = a.id)
        ) AS last_model_request_at,
        q.id AS quota_id, q.currency, q.limit_micros,
        q.spent_micros, q.reserved_micros, q.period_start, q.period_end
      FROM accounts a
      LEFT JOIN quota_buckets q
        ON q.account_id = a.id AND q.status = 'active'
      ORDER BY a.created_at DESC, a.id, (q.currency = 'CNY') DESC, q.period_start DESC, q.id`,
    )
    .all<AccountListRow>();
  const accounts = new Map<string, ReturnType<typeof mapAccountListRow>>();
  for (const row of rows.results) {
    let account = accounts.get(row.id);
    if (!account) {
      account = mapAccountListRow(row);
      accounts.set(row.id, account);
    }
    if (row.quota_id) {
      const quota = publicQuota({ ...row, id: row.quota_id });
      account.quotas.push(quota);
      account.quota ??= quota;
    }
  }
  return [...accounts.values()];
}

export async function updateMemberAccount(
  actor: AuthContext,
  accountId: string,
  changes: {
    status?: 'active' | 'disabled';
    limitMicros?: number;
    expectedQuotaId?: string;
  },
) {
  const db = await getD1();
  const target = await db
    .prepare(
      `SELECT
        a.role, a.status,
        q.id AS quota_id, q.currency, q.limit_micros, q.spent_micros, q.reserved_micros
      FROM accounts a
      LEFT JOIN quota_buckets q ON q.id = (
        SELECT id FROM quota_buckets
        WHERE account_id = a.id AND status = 'active' AND (? IS NULL OR id = ?)
        ORDER BY (currency = 'CNY') DESC, period_start DESC, id LIMIT 1
      )
      WHERE a.id = ? LIMIT 1`,
    )
    .bind(changes.expectedQuotaId ?? null, changes.expectedQuotaId ?? null, accountId)
    .first<Pick<AccountRow, 'role' | 'status'> & {
      quota_id: string | null;
      currency: string | null;
      limit_micros: number | null;
      spent_micros: number | null;
      reserved_micros: number | null;
    }>();
  if (!target) throw new AppError(404, 'account_not_found', '账号不存在。');
  if (target.role === 'admin') {
    throw new AppError(
      403,
      'admin_account_protected',
      '不能通过成员接口修改管理员账号。',
    );
  }
  const { limitMicros, status, expectedQuotaId } = changes;
  if (status === undefined && limitMicros === undefined) {
    throw new AppError(400, 'no_changes', '没有需要更新的字段。');
  }

  const now = Date.now();
  const statements: D1PreparedStatement[] = [];
  if (limitMicros !== undefined) {
    if (!target.quota_id) {
      throw new AppError(
        409,
        expectedQuotaId ? 'quota_changed' : 'quota_unavailable',
        expectedQuotaId
          ? '额度周期已经变化，请刷新账号列表后重试。'
          : '账号没有可调整的活动额度。',
      );
    }
    if (limitMicros < (target.spent_micros ?? 0) + (target.reserved_micros ?? 0)) {
      throw new AppError(
        409,
        'quota_below_committed',
        '额度不能低于已消费金额与当前预占金额之和。',
      );
    }
    statements.push(
      db
        .prepare(
          `UPDATE quota_buckets SET limit_micros = ?, updated_at = ?
           WHERE id = ? AND account_id = ? AND status = 'active'
             AND limit_micros = ? AND spent_micros + reserved_micros <= ?`,
        )
        .bind(limitMicros, now, target.quota_id, accountId, target.limit_micros, limitMicros),
      db
        .prepare(
          `INSERT INTO quota_ledger (
            quota_bucket_id, account_id, kind, spent_delta_micros,
            reserved_delta_micros, note, created_at
          ) SELECT ?, ?, 'adjust', 0, 0, ?, ? WHERE changes() = 1`,
        )
        .bind(
          target.quota_id,
          accountId,
          `limit:${target.limit_micros}->${limitMicros}`,
          now,
        ),
    );
  }
  if (status !== undefined) {
    statements.push(
      db
        .prepare(
          `UPDATE accounts
           SET status = ?, auth_version = auth_version + 1, updated_at = ?
           WHERE id = ? AND role = 'member'${limitMicros === undefined ? '' : ' AND changes() = 1'}`,
        )
        .bind(status, now, accountId),
    );
  }
  statements.push(
    db
      .prepare(
        `INSERT INTO audit_logs (
          actor_account_id, target_account_id, action, entity_type,
          entity_id, before_json, after_json, created_at
        ) SELECT ?, ?, 'account.updated', 'account', ?, ?, ?, ? WHERE changes() = 1`,
      )
      .bind(
        actor.account.id,
        accountId,
        accountId,
        JSON.stringify({
          status: target.status,
          limitMicros: target.limit_micros,
          currency: target.currency,
        }),
        JSON.stringify(changes),
        now,
      ),
  );
  if (status === 'disabled') {
    statements.push(
      db
        .prepare(
          `UPDATE sessions SET revoked_at = ?
           WHERE account_id = ? AND revoked_at IS NULL AND changes() = 1`,
        )
        .bind(now, accountId),
    );
  }
  const [mutation] = await db.batch(statements);
  if (!d1MutationApplied(mutation)) {
    throw new AppError(409, 'quota_changed', '额度状态已经变化，请刷新账号列表后重试。');
  }
  return getAccountSnapshot(accountId);
}

export async function resetMemberPassword(
  actor: AuthContext,
  accountId: string,
  expectedAuthVersion: number,
) {
  const db = await getD1();
  const target = await db
    .prepare(
      `SELECT id, username, role, auth_version
       FROM accounts WHERE id = ? LIMIT 1`,
    )
    .bind(accountId)
    .first<{
      id: string;
      username: string;
      role: 'admin' | 'member';
      auth_version: number;
    }>();
  if (!target) throw new AppError(404, 'account_not_found', '账号不存在。');
  if (target.role === 'admin') {
    throw new AppError(
      403,
      'admin_account_protected',
      '不能通过成员接口重置管理员密码。',
    );
  }
  if (target.auth_version !== expectedAuthVersion) {
    throw new AppError(
      409,
      'account_changed',
      '账号安全状态已经变化，请刷新列表后重试。',
    );
  }

  const temporaryPassword = createTemporaryPassword();
  const digest = await hashPassword(temporaryPassword, passwordIterations());
  const ciphertext = await encryptPassword(temporaryPassword, accountId, digest.hash, getRequiredSecret('PASSWORD_VAULT_KEY'));
  const now = Date.now();
  const [updated] = await db.batch([
    db
      .prepare(
        `UPDATE accounts
         SET password_ciphertext = ?, password_algorithm = ?, password_hash = ?, password_salt = ?,
             password_iterations = ?, must_change_password = 1,
             auth_version = auth_version + 1, updated_at = ?
         WHERE id = ? AND role = 'member' AND auth_version = ?`,
      )
      .bind(
        ciphertext,
        digest.algorithm,
        digest.hash,
        digest.salt,
        digest.iterations,
        now,
        accountId,
        expectedAuthVersion,
      ),
    db
      .prepare(
        `UPDATE sessions SET revoked_at = ?
         WHERE account_id = ? AND revoked_at IS NULL
           AND EXISTS (
             SELECT 1 FROM accounts
             WHERE id = ? AND auth_version = ? AND password_hash = ?
           )`,
      )
      .bind(now, accountId, accountId, expectedAuthVersion + 1, digest.hash),
    db
      .prepare(
        `INSERT INTO audit_logs (
          actor_account_id, target_account_id, action, entity_type,
          entity_id, metadata_json, created_at
        )
        SELECT ?, id, 'account.password_reset', 'account', id, ?, ?
        FROM accounts
        WHERE id = ? AND auth_version = ? AND password_hash = ?`,
      )
      .bind(
        actor.account.id,
        JSON.stringify({ username: target.username, sessionsRevoked: true }),
        now,
        accountId,
        expectedAuthVersion + 1,
        digest.hash,
      ),
  ]);
  if (Number(updated.meta.changes ?? 0) !== 1) {
    throw new AppError(
      409,
      'account_changed',
      '账号安全状态已经变化，请刷新列表后重试。',
    );
  }
  return { accountId, temporaryPassword, mustChangePassword: true };
}

export async function renewMemberQuota(
  actor: AuthContext,
  accountId: string,
  input: {
    expectedQuotaId: string;
    limitMicros: number;
    currency: string;
    periodDays: number;
  },
) {
  const db = await getD1();
  const target = await db
    .prepare(
      `SELECT
        a.role, q.id AS quota_id,
        EXISTS (
          SELECT 1 FROM quota_buckets WHERE account_id = a.id AND status = 'active'
        ) AS has_active_quota
       FROM accounts a
       LEFT JOIN quota_buckets q
         ON q.account_id = a.id AND q.status = 'active' AND q.id = ?
       WHERE a.id = ? LIMIT 1`,
    )
    .bind(input.expectedQuotaId, accountId)
    .first<{
      role: AccountRow['role'];
      quota_id: string | null;
      has_active_quota: number;
    }>();
  if (!target) throw new AppError(404, 'account_not_found', '账号不存在。');
  if (target.role === 'admin') {
    throw new AppError(
      403,
      'admin_account_protected',
      '不能通过成员接口续期管理员额度。',
    );
  }
  if (!target.quota_id) {
    if (!target.has_active_quota) {
      throw new AppError(409, 'quota_unavailable', '账号没有可续期的活动额度。');
    }
    throw new AppError(
      409,
      'quota_changed',
      '额度周期已经变化，请刷新账号列表后重试。',
    );
  }

  const now = Date.now();
  const periodEnd = now + input.periodDays * 86_400_000;
  const quotaId = createId('quota');
  try {
    const [closed] = await db.batch([
      db
        .prepare(
          `UPDATE quota_buckets
           SET status = 'closed', updated_at = ?
           WHERE id = ? AND account_id = ? AND status = 'active'`,
        )
        .bind(now, input.expectedQuotaId, accountId),
      db
        .prepare(
          `INSERT INTO quota_buckets (
            id, account_id, currency, limit_micros, spent_micros,
            reserved_micros, period_start, period_end, status, created_at, updated_at
          ) SELECT ?, ?, ?, ?, 0, 0, ?, ?, 'active', ?, ? WHERE changes() = 1`,
        )
        .bind(
          quotaId,
          accountId,
          input.currency,
          input.limitMicros,
          now,
          periodEnd,
          now,
          now,
        ),
      db
        .prepare(
          `INSERT INTO audit_logs (
            actor_account_id, target_account_id, action, entity_type,
            entity_id, after_json, created_at
          ) SELECT ?, ?, 'quota.renewed', 'quota_bucket', ?, ?, ? WHERE changes() = 1`,
        )
        .bind(
          actor.account.id,
          accountId,
          quotaId,
          JSON.stringify({
            currency: input.currency,
            limitMicros: input.limitMicros,
            periodDays: input.periodDays,
          }),
          now,
        ),
    ]);
    if (!d1MutationApplied(closed)) {
      throw new AppError(
        409,
        'quota_changed',
        '额度周期已经变化，请刷新账号列表后重试。',
      );
    }
  } catch (error) {
    if (String(error).includes('quota_has_inflight_requests')) {
      throw new AppError(
        409,
        'quota_has_inflight_requests',
        '账号仍有在途模型请求，暂时不能开启新额度周期。',
      );
    }
    if (
      String(error).includes('uidx_quota_one_active_per_account') ||
      String(error).includes('quota_buckets.account_id')
    ) {
      throw new AppError(
        409,
        'quota_changed',
        '额度周期已经变化，请刷新账号列表后重试。',
      );
    }
    throw error;
  }
  return getAccountSnapshot(accountId);
}

export async function getAccountSnapshot(accountId: string) {
  const row = await (await getD1())
    .prepare('SELECT * FROM accounts WHERE id = ? LIMIT 1')
    .bind(accountId)
    .first<AccountRow>();
  if (!row) throw new AppError(404, 'account_not_found', '账号不存在。');
  const quotas = (await getCurrentQuotas(accountId)).map(publicQuota);
  return {
    account: publicAccount(row),
    quota: quotas[0] ?? null,
    quotas,
  };
}

export async function getCurrentQuota(accountId: string, now = Date.now()) {
  return (await getCurrentQuotas(accountId, now))[0] ?? null;
}

async function getCurrentQuotas(accountId: string, now = Date.now()) {
  const rows = await (await getD1())
    .prepare(
      `SELECT id, currency, limit_micros, spent_micros, reserved_micros, period_start, period_end
       FROM quota_buckets
       WHERE account_id = ? AND status = 'active'
         AND period_start <= ? AND period_end > ?
       ORDER BY (currency = 'CNY') DESC, period_start DESC, id`,
    )
    .bind(accountId, now, now)
    .all<QuotaRow>();
  return rows.results;
}

async function createSession(
  account: AccountRow,
  device: DeviceInput,
  ttlSeconds?: number,
) {
  const now = Date.now();
  const session = await buildSession(
    account.id,
    account.auth_version,
    device,
    now,
    ttlSeconds,
  );
  await session.statement.run();
  return session;
}

async function buildSession(
  accountId: string,
  authVersion: number,
  device: DeviceInput,
  now: number,
  ttlOverrideSeconds?: number,
) {
  const id = createId('ses');
  const token = createOpaqueToken('st_dev');
  const tokenHash = await hashSessionToken(
    token,
    getRequiredSecret('SESSION_TOKEN_PEPPER'),
  );
  const ttlSeconds =
    ttlOverrideSeconds ??
    getIntegerSetting('SESSION_TTL_SECONDS', 2_592_000, 3_600, 31_536_000);
  const expiresAt = now + ttlSeconds * 1_000;
  const statement = (await getD1())
    .prepare(
      `INSERT INTO sessions (
        id, account_id, token_hash, auth_version,
        device_id, device_name, platform, app_version,
        expires_at, revoked_at, last_seen_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
    )
    .bind(
      id,
      accountId,
      tokenHash,
      authVersion,
      device.id,
      device.name,
      device.platform,
      device.appVersion,
      expiresAt,
      now,
      now,
    );
  return { id, token, expiresAt, statement };
}

async function loginAttemptKeys(
  username: string,
  source: string,
  channel: 'client' | 'web-admin',
) {
  // Keep existing counters on the client. Only the server-side admin route opts in.
  const prefix = channel === 'web-admin' ? 'web-admin:' : '';
  return [
    `${prefix}account:${await sha256(username)}`,
    `${prefix}source:${await sha256(source || 'unknown')}`,
  ];
}

async function assertLoginAllowed(keys: string[]) {
  const now = Date.now();
  const placeholders = keys.map(() => '?').join(', ');
  const blocked = await (await getD1())
    .prepare(
      `SELECT 1 FROM login_attempts
       WHERE key IN (${placeholders}) AND blocked_until > ? LIMIT 1`,
    )
    .bind(...keys, now)
    .first();
  if (blocked) {
    throw new AppError(
      429,
      'login_rate_limited',
      '登录尝试过多，请稍后再试。',
      'authentication_error',
    );
  }
}

async function recordLoginFailure(keys: string[]) {
  const now = Date.now();
  const windowCutoff = now - 15 * 60_000;
  const blockedUntil = now + 15 * 60_000;
  const db = await getD1();
  await db.batch(
    keys.map((key) =>
      db
        .prepare(
          `INSERT INTO login_attempts (
            key, failure_count, window_started_at, blocked_until, updated_at
          ) VALUES (?, 1, ?, NULL, ?)
          ON CONFLICT(key) DO UPDATE SET
            failure_count = CASE
              WHEN login_attempts.window_started_at < ? THEN 1
              ELSE login_attempts.failure_count + 1
            END,
            window_started_at = CASE
              WHEN login_attempts.window_started_at < ? THEN excluded.window_started_at
              ELSE login_attempts.window_started_at
            END,
            blocked_until = CASE
              WHEN login_attempts.window_started_at >= ?
                AND login_attempts.failure_count + 1 >= 5
              THEN ? ELSE NULL
            END,
            updated_at = excluded.updated_at`,
        )
        .bind(
          key,
          now,
          now,
          windowCutoff,
          windowCutoff,
          windowCutoff,
          blockedUntil,
        ),
    ),
  );
}

export async function writeAudit({
  actorAccountId,
  targetAccountId,
  action,
  entityType,
  entityId,
  metadata,
}: {
  actorAccountId?: string;
  targetAccountId?: string;
  action: string;
  entityType: string;
  entityId?: string;
  metadata?: Record<string, unknown>;
}) {
  await (await getD1())
    .prepare(
      `INSERT INTO audit_logs (
        actor_account_id, target_account_id, action, entity_type,
        entity_id, metadata_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      actorAccountId ?? null,
      targetAccountId ?? null,
      action,
      entityType,
      entityId ?? null,
      metadata ? JSON.stringify(metadata) : null,
      Date.now(),
    )
    .run();
}

function mapAuthContext(
  row: AccountRow & SessionRow,
  credentialSource: 'bearer' | 'cookie',
): AuthContext {
  return {
    account: {
      id: row.id,
      username: row.username,
      displayName: row.display_name,
      role: row.role,
      status: row.status,
      mustChangePassword: Boolean(row.must_change_password),
      authVersion: row.auth_version,
    },
    session: {
      id: row.session_id,
      deviceId: row.device_id,
      deviceName: row.device_name,
      platform: row.platform,
      appVersion: row.app_version,
      expiresAt: row.expires_at,
    },
    password: {
      algorithm: row.password_algorithm,
      hash: row.password_hash,
      salt: row.password_salt,
      iterations: row.password_iterations,
    },
    credentialSource,
  };
}

function publicAccount(row: AccountRow) {
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    role: row.role,
    status: row.status,
    mustChangePassword: Boolean(row.must_change_password),
  };
}

function publicQuota(row: QuotaRow) {
  return {
    id: row.id,
    currency: row.currency,
    limitMicros: row.limit_micros,
    spentMicros: row.spent_micros,
    reservedMicros: row.reserved_micros,
    remainingMicros: row.limit_micros - row.spent_micros - row.reserved_micros,
    periodStart: new Date(row.period_start).toISOString(),
    periodEnd: new Date(row.period_end).toISOString(),
  };
}

function passwordIterations() {
  return getIntegerSetting(
    'PASSWORD_PBKDF2_ITERATIONS',
    MAX_PASSWORD_PBKDF2_ITERATIONS,
    100_000,
    MAX_PASSWORD_PBKDF2_ITERATIONS,
  );
}

export async function revealMemberPassword(actor: AuthContext, accountId: string, adminPassword: string) {
  if (actor.account.role !== 'admin') throw new AppError(403, 'admin_required', '需要管理员权限。');
  const keys = ['password-reveal-account:' + actor.account.id, 'password-reveal-session:' + actor.session.id];
  await assertLoginAllowed(keys);
  if (!await verifyPassword(adminPassword, actor.password)) {
    await recordLoginFailure(keys);
    await writeAudit({ actorAccountId: actor.account.id, targetAccountId: actor.account.id, action: 'account.password_reveal_denied', entityType: 'account', entityId: actor.account.id });
    throw new AppError(403, 'invalid_admin_password', '管理员密码错误。');
  }
  const target = await (await getD1()).prepare('SELECT id, role, password_hash, password_ciphertext FROM accounts WHERE id = ?').bind(accountId).first<{id:string;role:string;password_hash:string;password_ciphertext:string|null}>();
  if (!target) throw new AppError(404, 'account_not_found', '账号不存在。');
  if (target.role !== 'member') throw new AppError(403, 'admin_account_protected', '此功能仅支持成员账号。');
  if (!target.password_ciphertext) throw new AppError(409, 'password_unavailable', '旧密码仅保存了哈希，无法查看；需用户修改密码或管理员重置。');
  const password = await decryptPassword(target.password_ciphertext, target.id, target.password_hash, getRequiredSecret('PASSWORD_VAULT_KEY'));
  // Fail closed: do not return the password if its audit record cannot be written.
  await writeAudit({ actorAccountId: actor.account.id, targetAccountId: target.id, action: 'account.password_revealed', entityType: 'account', entityId: target.id });
  return { password };
}
