export interface RateLimitPair {
  fifteenMinute: number;
  daily: number;
}

export interface RateLimitBucket {
  limit: RateLimitPair | null;
  usage: RateLimitPair | null;
}

export interface RateLimits {
  overall: RateLimitBucket;
  read: RateLimitBucket;
}

const FIFTEEN_MINUTES_MS = 15 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

function parsePair(value: string | null): RateLimitPair | null {
  if (value === null || !/^\s*\d+\s*,\s*\d+\s*$/.test(value)) return null;
  const [short, day] = value.split(",");
  const fifteenMinute = Number(short);
  const daily = Number(day);
  return Number.isSafeInteger(fifteenMinute) && Number.isSafeInteger(daily)
    ? { fifteenMinute, daily }
    : null;
}

export function parseRateLimitHeaders(headers: Pick<Headers, "get">): RateLimits {
  return {
    overall: {
      limit: parsePair(headers.get("X-RateLimit-Limit")),
      usage: parsePair(headers.get("X-RateLimit-Usage")),
    },
    read: {
      limit: parsePair(headers.get("X-ReadRateLimit-Limit")),
      usage: parsePair(headers.get("X-ReadRateLimit-Usage")),
    },
  };
}

export function quotaResetAt(nowMs: number, limits: RateLimits): number {
  const dailyExhausted = [limits.overall, limits.read].some(({ limit, usage }) =>
    limit !== null && usage !== null && usage.daily >= limit.daily,
  );
  const interval = dailyExhausted ? DAY_MS : FIFTEEN_MINUTES_MS;
  return (Math.floor(nowMs / interval) + 1) * interval;
}

export function parseRetryAfter(value: string | null, nowMs: number): number | null {
  if (value === null) return null;
  const retryAt = /^\d+$/.test(value) ? nowMs + Number(value) * 1000 : Date.parse(value);
  return Number.isSafeInteger(retryAt) ? Math.max(nowMs, retryAt) : null;
}
