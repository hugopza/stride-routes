/**
 * In-memory rate limiting for /api/routes.
 *
 * State lives in the server instance's memory: each Vercel instance has its own
 * counters and they reset on cold start. The shared count per person and day is in
 * the database (`take_route_quota()`, migration 0011); these are the first guard, and
 * the only one until that migration is applied. The ORS quota is still enforced
 * upstream and surfaced as `quota_exceeded`.
 */

export interface RateLimitConfig {
  /** Max generations per key within `windowMs`. */
  perKeyLimit: number;
  windowMs: number;
  /** Max ORS-backed generations per calendar day (Europe/Madrid) for this instance. */
  dailyBudget: number;
  /** Max generations per person and calendar day. Absent = only the shared budget. */
  perKeyDaily?: number;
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
    // Same share as in take_route_quota() (migration 0011).
    perKeyDaily: int(env.ROUTES_DAILY_PER_PERSON, 30),
  };
}

export type LimitResult = { ok: true } | { ok: false; reason: "rate_limited" | "daily_budget" | "daily_person"; retryAfterS: number };

export class RouteRateLimiter {
  private hits = new Map<string, number[]>();
  private day = "";
  private dayCount = 0;
  private dayByKey = new Map<string, number>();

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

  /** Consume one unit of the daily provider budget, and of this person's share of it. */
  consumeDaily(key = ""): LimitResult {
    const t = this.now();
    const d = this.madridDay(t);
    if (d !== this.day) {
      this.day = d;
      this.dayCount = 0;
      this.dayByKey.clear();
    }
    const mine = this.dayByKey.get(key) ?? 0;
    if (mine >= (this.cfg.perKeyDaily ?? Infinity)) return { ok: false, reason: "daily_person", retryAfterS: 3600 };
    if (this.dayCount >= this.cfg.dailyBudget) {
      return { ok: false, reason: "daily_budget", retryAfterS: 3600 };
    }
    this.dayCount++;
    this.dayByKey.set(key, mine + 1);
    return { ok: true };
  }
}
