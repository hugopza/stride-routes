/**
 * In-memory rate limiting for /api/routes.
 *
 * LIMITATION (documented): state lives in the server instance's memory. On
 * Vercel each serverless instance has its own counters and they reset on cold
 * start, so these are best-effort guards, not hard guarantees. The ORS daily
 * quota (≈2,000 directions/day on the free plan) is still enforced upstream
 * and surfaced as `quota_exceeded`. Planned: Supabase-backed counters (table
 * keyed by user/day) per docs/adr/0002.
 */

export interface RateLimitConfig {
  /** Max generations per key within `windowMs`. */
  perKeyLimit: number;
  windowMs: number;
  /** Max ORS-backed generations per calendar day (Europe/Madrid) for this instance. */
  dailyBudget: number;
}

export function rateLimitConfigFromEnv(env: Record<string, string | undefined>): RateLimitConfig {
  const int = (v: string | undefined, d: number) => {
    const n = Number(v);
    return Number.isInteger(n) && n > 0 ? n : d;
  };
  return {
    perKeyLimit: int(env.ROUTES_RATE_LIMIT_PER_MIN, 5),
    windowMs: 60_000,
    // 150 generations × ≤ 8 provider requests ≈ 1,200 < ORS free 2,000/day.
    dailyBudget: int(env.ROUTES_DAILY_BUDGET, 150),
  };
}

export type LimitResult = { ok: true } | { ok: false; reason: "rate_limited" | "daily_budget"; retryAfterS: number };

export class RouteRateLimiter {
  private hits = new Map<string, number[]>();
  private day = "";
  private dayCount = 0;

  constructor(
    private readonly cfg: RateLimitConfig,
    private readonly now: () => number = Date.now,
  ) {}

  private madridDay(ms: number): string {
    return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Madrid" }).format(new Date(ms));
  }

  /** Sliding-window check for one key (user id or IP). Records the hit when allowed. */
  checkKey(key: string): LimitResult {
    const t = this.now();
    const since = t - this.cfg.windowMs;
    const list = (this.hits.get(key) ?? []).filter((x) => x > since);
    if (list.length >= this.cfg.perKeyLimit) {
      this.hits.set(key, list);
      return { ok: false, reason: "rate_limited", retryAfterS: Math.max(1, Math.ceil((list[0] + this.cfg.windowMs - t) / 1000)) };
    }
    list.push(t);
    this.hits.set(key, list);
    // Bound memory: drop stale keys occasionally.
    if (this.hits.size > 5000) {
      for (const [k, v] of this.hits) if (!v.some((x) => x > since)) this.hits.delete(k);
    }
    return { ok: true };
  }

  /** Consume one unit of the daily provider budget. */
  consumeDaily(): LimitResult {
    const t = this.now();
    const d = this.madridDay(t);
    if (d !== this.day) {
      this.day = d;
      this.dayCount = 0;
    }
    if (this.dayCount >= this.cfg.dailyBudget) {
      return { ok: false, reason: "daily_budget", retryAfterS: 3600 };
    }
    this.dayCount++;
    return { ok: true };
  }
}
