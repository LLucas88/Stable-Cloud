import { env } from 'cloudflare:workers';

import { initializeD1Invariants } from './d1-invariants';

let invariantInitialization: Promise<void> | undefined;

export function getRuntimeEnv(): Cloudflare.Env {
  return env as unknown as Cloudflare.Env;
}

export async function getD1(): Promise<D1Database> {
  const database = getRuntimeEnv().DB;
  if (!database) {
    throw new Error('D1 binding DB is not configured.');
  }
  invariantInitialization ??= initializeD1Invariants(database).catch(
    (error) => {
      invariantInitialization = undefined;
      throw error;
    },
  );
  await invariantInitialization;
  return database;
}

export function getRequiredSecret(name: string): string {
  const value = getRuntimeEnv()[name];
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`Required server value ${name} is not configured.`);
  }
  return value;
}

export function getProviderSecret(name: string): string {
  if (!/^[A-Z][A-Z0-9_]*_API_KEY$/.test(name)) {
    throw new Error('Model secret name is not allowed.');
  }
  return getRequiredSecret(name);
}

export function getIntegerSetting(
  name: string,
  fallback: number,
  minimum: number,
  maximum: number,
) {
  const raw = getRuntimeEnv()[name];
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < minimum || parsed > maximum) {
    throw new Error(
      `${name} must be an integer from ${minimum} to ${maximum}.`,
    );
  }
  return parsed;
}

export function assertAllowedUpstream(baseUrl: string): URL {
  const url = new URL(baseUrl);
  if (url.protocol !== 'https:') {
    throw new Error('Model upstream must use HTTPS.');
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error(
      'Model upstream cannot contain credentials, query, or fragment.',
    );
  }
  const configured = getRequiredSecret('ALLOWED_UPSTREAM_ORIGINS')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const allowed = new URL(entry);
      if (allowed.protocol !== 'https:') {
        throw new Error('Allowed upstream origins must use HTTPS.');
      }
      return allowed.origin;
    });
  if (!configured.includes(url.origin)) {
    throw new Error('Model upstream origin is not allowlisted.');
  }
  return url;
}
