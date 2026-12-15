export class AppError extends Error {
  readonly status: number;
  readonly code: string;
  readonly type: string;

  constructor(
    status: number,
    code: string,
    message: string,
    type = 'request_error',
  ) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.type = type;
  }
}

export function openAiError(error: unknown) {
  if (error instanceof AppError) {
    return applyNoStore(
      Response.json(
        {
          error: {
            message: error.message,
            type: error.type,
            code: error.code,
            param: null,
          },
        },
        { status: error.status },
      ),
    );
  }
  console.error('Unhandled request error', sanitizeError(error));
  return applyNoStore(
    Response.json(
      {
        error: {
          message: '服务暂时不可用。',
          type: 'server_error',
          code: 'internal_error',
          param: null,
        },
      },
      { status: 500 },
    ),
  );
}

export function noStoreJson(body: unknown, init?: ResponseInit) {
  return applyNoStore(Response.json(body, init));
}

export function applyNoStore(response: Response) {
  response.headers.set('Cache-Control', 'private, no-store');
  response.headers.set('Pragma', 'no-cache');
  return response;
}

export async function readJson(
  request: Request,
  maximumBytes = 64 * 1024,
): Promise<unknown> {
  const declaredLength = Number(request.headers.get('content-length') ?? 0);
  if (declaredLength > maximumBytes) {
    throw new AppError(413, 'request_too_large', '请求内容过大。');
  }
  const reader = request.body?.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let bytes = 0;
  try {
    if (reader) {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > maximumBytes) {
          void reader.cancel().catch(() => undefined);
          throw new AppError(413, 'request_too_large', '请求内容过大。');
        }
        text += decoder.decode(value, { stream: true });
      }
    }
    text += decoder.decode();
  } finally {
    reader?.releaseLock();
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new AppError(400, 'invalid_json', '请求体不是有效 JSON。');
  }
}

export function assertRecord(
  value: unknown,
  message = '请求体必须是 JSON 对象。',
): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new AppError(400, 'invalid_request', message);
  }
}

export function readRequiredString(
  value: unknown,
  field: string,
  maximumLength = 256,
) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new AppError(400, 'invalid_request', `${field} 不能为空。`);
  }
  const result = value.trim();
  if (result.length > maximumLength) {
    throw new AppError(400, 'invalid_request', `${field} 长度超出限制。`);
  }
  return result;
}

export function readSafeInteger(
  value: unknown,
  field: string,
  minimum = 0,
  maximum = Number.MAX_SAFE_INTEGER,
) {
  if (
    !Number.isSafeInteger(value) ||
    Number(value) < minimum ||
    Number(value) > maximum
  ) {
    throw new AppError(
      400,
      'invalid_request',
      `${field} 必须是 ${minimum}–${maximum} 之间的整数。`,
    );
  }
  return Number(value);
}

export function readBearerToken(request: Request) {
  const authorization = request.headers.get('authorization') ?? '';
  const match = /^Bearer\s+(.+)$/iu.exec(authorization);
  if (!match) {
    throw new AppError(
      401,
      'invalid_authentication',
      '请先登录。',
      'authentication_error',
    );
  }
  return match[1];
}

export const WEB_SESSION_COOKIE = 'stable_admin_session';

export type AuthenticationToken = {
  token: string;
  source: 'bearer' | 'cookie';
};

export function readAuthenticationToken(request: Request): AuthenticationToken {
  const authorization = request.headers.get('authorization');
  if (authorization) {
    const match = /^Bearer\s+(.+)$/iu.exec(authorization);
    if (!match) {
      throw new AppError(
        401,
        'invalid_authentication',
        '登录凭证格式不正确。',
        'authentication_error',
      );
    }
    return { token: match[1], source: 'bearer' };
  }

  const cookieValue = readCookie(
    request.headers.get('cookie'),
    WEB_SESSION_COOKIE,
  );
  if (!cookieValue) {
    throw new AppError(
      401,
      'invalid_authentication',
      '请先登录。',
      'authentication_error',
    );
  }
  return { token: cookieValue, source: 'cookie' };
}

export async function assertSameOriginMutation(request: Request) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(request.method.toUpperCase())) return;
  const origin = request.headers.get('origin');
  const requestOrigin = new URL(request.url).origin;
  if (!origin || origin !== requestOrigin) {
    // Reject without draining an untrusted, potentially unbounded upload.
    void request.body?.cancel().catch(() => undefined);
    throw new AppError(
      403,
      'invalid_request_origin',
      '请求来源校验失败，请刷新页面后重试。',
      'permission_error',
    );
  }
}

function readCookie(header: string | null, name: string) {
  if (!header) return null;
  let found: string | null = null;
  for (const part of header.split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0) continue;
    const key = part.slice(0, separator).trim();
    if (key !== name) continue;
    const value = part.slice(separator + 1).trim();
    if (found !== null) return null;
    try {
      found = decodeURIComponent(value);
    } catch {
      return null;
    }
  }
  return found;
}

function sanitizeError(error: unknown) {
  if (error instanceof Error) {
    return { name: error.name, message: error.message.slice(0, 300) };
  }
  return { name: 'UnknownError' };
}
