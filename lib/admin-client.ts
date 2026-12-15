import type { ConfirmedAccountSpend } from './core/account-confirmed-spend';
import type { PricingPolicy } from './core/pricing';

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
  }
}

export async function apiRequest<T>(url: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set('Accept', 'application/json');
  if (init.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const response = await fetch(url, {
    ...init,
    headers,
    cache: 'no-store',
    credentials: 'same-origin',
    signal: init.signal ?? AbortSignal.timeout(20_000),
  });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const error = readApiError(payload);
    throw new ApiClientError(
      response.status,
      error?.code ?? 'request_failed',
      error?.message ?? '请求失败，请稍后重试。',
    );
  }
  return payload as T;
}

export async function endAdminSession() {
  try {
    await apiRequest('/api/web/auth/logout', { method: 'POST' });
  } catch (error) {
    // An expired session is already signed out; other failures must stay visible.
    if (!(error instanceof ApiClientError && error.status === 401)) throw error;
  }
}

export function amountToMicros(value: string) {
  const normalized = value.trim();
  if (!/^\d+(?:\.\d{0,6})?$/.test(normalized)) {
    throw new Error('金额最多保留 6 位小数，且不能为负数。');
  }
  const [whole, fraction = ''] = normalized.split('.');
  const wholeUnits = Number(whole);
  const fractionalMicros = Number(fraction.padEnd(6, '0'));
  const micros = wholeUnits * 1_000_000 + fractionalMicros;
  if (!Number.isSafeInteger(wholeUnits) || !Number.isSafeInteger(micros)) {
    throw new Error('金额超出系统可处理范围。');
  }
  return micros;
}

export function microsToInput(micros: number) {
  const whole = Math.trunc(micros / 1_000_000);
  const fraction = String(Math.abs(micros % 1_000_000)).padStart(6, '0');
  return `${whole}.${fraction}`.replace(/\.?0+$/u, '');
}

export function formatMoney(micros: number, currency = 'CNY') {
  return new Intl.NumberFormat('zh-CN', {
    style: 'currency',
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 6,
  }).format(Number(micros || 0) / 1_000_000);
}

export function formatInteger(value: number) {
  return new Intl.NumberFormat('zh-CN').format(Number(value || 0));
}

export function formatModelRequestTime(value: string | null | undefined) {
  if (!value) return '暂无';
  return new Date(value).toLocaleString('zh-CN', {
    timeZone: 'Asia/Shanghai',
    hour12: false,
  });
}

export function formatDate(value: string | null | undefined) {
  if (!value) return '—';
  return new Intl.DateTimeFormat('zh-CN', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value));
}

export function errorMessage(error: unknown) {
  if (error instanceof Error && error.name === 'TimeoutError') {
    return '请求超时。若刚提交了修改，操作可能已生效，请刷新确认后再重试。';
  }
  return error instanceof Error ? error.message : '操作失败，请稍后重试。';
}

export function formString(data: FormData, name: string) {
  const value = data.get(name);
  return typeof value === 'string' ? value : '';
}

function readApiError(payload: unknown) {
  if (!payload || typeof payload !== 'object' || !('error' in payload))
    return null;
  const error = payload.error;
  if (!error || typeof error !== 'object') return null;
  const code =
    'code' in error && typeof error.code === 'string' ? error.code : undefined;
  const message =
    'message' in error && typeof error.message === 'string'
      ? error.message
      : undefined;
  return { code, message };
}

export type AccountQuota = {
  id: string;
  currency: string;
  limitMicros: number;
  spentMicros: number;
  reservedMicros: number;
  remainingMicros: number;
  periodStart: string;
  periodEnd: string;
};

export type AccountRecord = {
  confirmedSpend?: ConfirmedAccountSpend[];
  passwordAvailable: boolean;
  lastModelRequestAt: string | null;
  id: string;
  username: string;
  displayName: string;
  role: 'admin' | 'member';
  status: 'active' | 'disabled';
  mustChangePassword: boolean;
  authVersion: number;
  createdAt: string;
  quota: AccountQuota | null;
  quotas?: AccountQuota[];
};

export type ModelRecord = {
  id: string;
  displayName: string;
  provider: string;
  upstreamModel: string;
  upstreamBaseUrl: string;
  secretName: string;
  contextWindow: number;
  maxOutputTokens: number;
  status: 'active' | 'disabled';
  price: null | {
    id: string;
    currency: string;
    inputMicrosPerMillion: number;
    outputMicrosPerMillion: number;
    pricingPolicy: PricingPolicy | null;
    effectiveAt: string;
  };
};
