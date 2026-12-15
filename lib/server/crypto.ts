import { AppError } from './http.ts';

const encoder = new TextEncoder();

export const MAX_PASSWORD_PBKDF2_ITERATIONS = 100_000;

export type PasswordDigest = {
  algorithm: 'pbkdf2-sha256';
  hash: string;
  salt: string;
  iterations: number;
};

export function createId(prefix: string) {
  return `${prefix}_${base64Url(randomBytes(12))}`;
}

export function createOpaqueToken(prefix: string) {
  return `${prefix}_${base64Url(randomBytes(32))}`;
}

export function createTemporaryPassword() {
  return base64Url(randomBytes(18));
}

export function normalizeUsername(username: string) {
  const normalized = username.normalize('NFKC').trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9._+@-]{2,63}$/.test(normalized)) {
    throw new AppError(400, 'invalid_username', '账号名需为 3–64 位字母、数字或 . _ + @ -。');
  }
  return normalized;
}

export function validatePassword(password: string) {
  if (password.length < 12 || password.length > 128) {
    throw new AppError(400, 'invalid_password', '密码长度必须为 12–128 个字符。');
  }
}

export async function hashPassword(
  password: string,
  iterations: number,
): Promise<PasswordDigest> {
  validatePassword(password);
  validatePasswordIterations(iterations);
  const saltBytes = randomBytes(16);
  const hashBytes = await derivePassword(password, saltBytes, iterations);
  return {
    algorithm: 'pbkdf2-sha256',
    hash: base64Url(hashBytes),
    salt: base64Url(saltBytes),
    iterations,
  };
}

export async function verifyPassword(password: string, digest: PasswordDigest) {
  if (digest.algorithm !== 'pbkdf2-sha256') return false;
  validatePasswordIterations(digest.iterations);
  const expected = fromBase64Url(digest.hash);
  const actual = await derivePassword(
    password,
    fromBase64Url(digest.salt),
    digest.iterations,
  );
  return timingSafeEqual(expected, actual);
}

function validatePasswordIterations(iterations: number) {
  if (
    !Number.isSafeInteger(iterations) ||
    iterations < 1 ||
    iterations > MAX_PASSWORD_PBKDF2_ITERATIONS
  ) {
    throw new Error(
      `PBKDF2 iterations must be an integer from 1 to ${MAX_PASSWORD_PBKDF2_ITERATIONS}.`,
    );
  }
}

export async function hashSessionToken(token: string, pepper: string) {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(pepper),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign(
    'HMAC',
    key,
    encoder.encode(token),
  );
  return base64Url(new Uint8Array(signature));
}

export async function sha256(value: string) {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(value));
  return base64Url(new Uint8Array(digest));
}

export async function timingSafeStringEqual(left: string, right: string) {
  const [leftHash, rightHash] = await Promise.all([
    sha256(left),
    sha256(right),
  ]);
  return timingSafeEqual(encoder.encode(leftHash), encoder.encode(rightHash));
}

function randomBytes(length: number) {
  const value = new Uint8Array(length);
  crypto.getRandomValues(value);
  return value;
}

async function derivePassword(
  password: string,
  salt: Uint8Array,
  iterations: number,
) {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(password),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      hash: 'SHA-256',
      salt: Uint8Array.from(salt).buffer as ArrayBuffer,
      iterations,
    },
    key,
    256,
  );
  return new Uint8Array(bits);
}

function timingSafeEqual(left: Uint8Array, right: Uint8Array) {
  if (left.byteLength !== right.byteLength) return false;
  let difference = 0;
  for (let index = 0; index < left.byteLength; index += 1) {
    difference |= left[index] ^ right[index];
  }
  return difference === 0;
}

function base64Url(bytes: Uint8Array) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/u, '');
}

function fromBase64Url(value: string) {
  const base64 = value.replaceAll('-', '+').replaceAll('_', '/');
  const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=');
  const binary = atob(padded);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}
