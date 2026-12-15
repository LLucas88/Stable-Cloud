import { WEB_SESSION_COOKIE } from './http.ts';

export const WEB_ADMIN_DEVICE = {
  id: 'stable-cloud-web',
  name: 'Stable Cloud 管理后台',
  platform: 'web',
  appVersion: '0.1.0',
} as const;

export function createWebSessionCookie(
  request: Request,
  token: string,
  expiresAt: number,
) {
  const maxAge = Math.max(0, Math.floor((expiresAt - Date.now()) / 1_000));
  return serializeCookie(request, encodeURIComponent(token), maxAge);
}

export function clearWebSessionCookie(request: Request) {
  return serializeCookie(request, '', 0);
}

function serializeCookie(request: Request, value: string, maxAge: number) {
  const attributes = [
    `${WEB_SESSION_COOKIE}=${value}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${maxAge}`,
  ];
  const forwardedProtocol = request.headers.get('x-forwarded-proto');
  if (
    new URL(request.url).protocol === 'https:' ||
    forwardedProtocol === 'https'
  ) {
    attributes.push('Secure');
  }
  return attributes.join('; ');
}
