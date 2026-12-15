import type { PriceSnapshot, Usage } from './gateway.ts';

export type RateTier = {
  label: string;
  inputMicrosPerMillion: number;
  cachedInputMicrosPerMillion: number;
  outputMicrosPerMillion: number;
  promptLessThan?: number;
  completionLessThan?: number;
  period?: 'peak' | 'offpeak';
};

// Stored in each immutable price version, not inferred from the current model ID.
export type PricingPolicy = {
  version: 1;
  kind: 'cache' | 'token-tiers' | 'deepseek-time' | 'openai-cache';
  source: string;
  verifiedAt: string;
  tiers: RateTier[];
  reviewRequired?: string[];
  calendar?: { years: number[]; holidays: string[]; source: string };
};

export function parsePricingPolicy(json: unknown): PricingPolicy | null {
  if (json == null) return null;
  const p = typeof json === 'string' ? JSON.parse(json) : json;
  if (!p || p.version !== 1 || !['cache', 'token-tiers', 'deepseek-time', 'openai-cache'].includes(p.kind)
    || typeof p.source !== 'string' || !p.source.startsWith('https://')
    || typeof p.verifiedAt !== 'string' || !Array.isArray(p.tiers) || !p.tiers.length || p.tiers.length > 16) {
    throw new Error('Invalid pricing policy');
  }
  for (const t of p.tiers) {
    if (!t || typeof t.label !== 'string') throw new Error('Invalid price tier');
    for (const k of ['inputMicrosPerMillion', 'cachedInputMicrosPerMillion', 'outputMicrosPerMillion']) {
      if (!Number.isSafeInteger(t[k]) || t[k] < 0) throw new Error('Invalid price rate');
    }
    if (t.cachedInputMicrosPerMillion > t.inputMicrosPerMillion) throw new Error('Cache price exceeds input price');
    for (const k of ['promptLessThan', 'completionLessThan']) {
      if (t[k] !== undefined && (!Number.isSafeInteger(t[k]) || t[k] <= 0)) throw new Error('Invalid tier boundary');
    }
  }
  if (p.kind === 'deepseek-time') {
    if (p.tiers.length !== 2 || !['peak', 'offpeak'].every(period => p.tiers.some((t: RateTier) => t.period === period))
      || p.tiers.some((t: RateTier) => t.promptLessThan || t.completionLessThan)
      || !Array.isArray(p.calendar?.years) || !p.calendar.years.length
      || !p.calendar.years.every((y: number) => Number.isInteger(y) && y >= 2026)
      || !Array.isArray(p.calendar?.holidays)
      || !p.calendar.holidays.every((d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d))) throw new Error('Invalid peak calendar');
  } else if (p.tiers.some((t: RateTier) => t.period)
    || p.tiers.at(-1).promptLessThan || p.tiers.at(-1).completionLessThan) {
    throw new Error('Pricing tiers need a final catch-all tier');
  }
  return p as PricingPolicy;
}

export function deepSeekPeriod(at: number, calendar: NonNullable<PricingPolicy['calendar']>) {
  if (!Number.isSafeInteger(at) || at < 0) throw new Error('Invalid pricing timestamp');
  // Beijing has a fixed UTC+8 offset. Never use the server's local timezone.
  const date = new Date(at + 8 * 60 * 60 * 1000);
  const calendarKnown = calendar.years.includes(date.getUTCFullYear());
  const day = date.getUTCDay();
  const hour = date.getUTCHours();
  const holiday = calendar.holidays.includes(date.toISOString().slice(0, 10));
  // Without a verified year's calendar charge the lower rate and flag it in the
  // audit snapshot. Do not silently charge holiday requests at the higher rate.
  const peak = calendarKnown && day >= 1 && day <= 5 && !holiday
    && ((hour >= 9 && hour < 12) || (hour >= 14 && hour < 18));
  return { period: peak ? 'peak' as const : 'offpeak' as const, calendarKnown };
}

export function resolvePrice(usage: Usage, price: PriceSnapshot): RateTier & { calendarKnown?: boolean } {
  const policy = price.pricingPolicy;
  if (!policy) return { label: 'legacy-fixed', inputMicrosPerMillion: price.inputMicrosPerMillion,
    outputMicrosPerMillion: price.outputMicrosPerMillion, cachedInputMicrosPerMillion: price.inputMicrosPerMillion };
  let selected: RateTier | undefined;
  let calendarKnown: boolean | undefined;
  if (policy.kind === 'deepseek-time') {
    const period = deepSeekPeriod(price.pricingAt!, policy.calendar!);
    calendarKnown = period.calendarKnown;
    selected = policy.tiers.find(t => t.period === period.period);
  } else {
    selected = policy.tiers.find(t => (t.promptLessThan === undefined || usage.promptTokens < t.promptLessThan)
      && (t.completionLessThan === undefined || usage.completionTokens < t.completionLessThan));
  }
  if (!selected) throw new Error('No matching price tier');
  return { ...selected, calendarKnown };
}

export function reservationRates(price: PriceSnapshot) {
  const tiers = price.pricingPolicy?.tiers;
  if (!tiers) return price;
  // A reservation must cover every length tier; the final bill uses actual usage.
  const applicable = price.pricingPolicy?.kind === 'deepseek-time'
    ? [resolvePrice({ promptTokens: 0, completionTokens: 0, totalTokens: 0 }, price)] : tiers;
  return { inputMicrosPerMillion: Math.ceil(Math.max(...applicable.map(t => t.inputMicrosPerMillion)) * (price.pricingPolicy?.kind === 'openai-cache' ? 2.5 : 1)),
    outputMicrosPerMillion: Math.max(...applicable.map(t => t.outputMicrosPerMillion)) };
}
