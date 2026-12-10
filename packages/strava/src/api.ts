import { setTimeout as sleep } from "node:timers/promises";
import { StravaError, StravaHttpError } from "./errors.ts";
import { discardBody, fetchStrava, readJson } from "./http.ts";
import type { StravaFetch } from "./http.ts";
import { STRAVA_ORIGIN, isInteger, isRecord, nonEmptyString, recordId, stravaId } from "./internal.ts";
import { mapActivity } from "./mapping.ts";
import type { NormalizedActivityInput } from "./mapping.ts";
import { parseRateLimitHeaders, parseRetryAfter, quotaResetAt } from "./rate-limits.ts";
import type { RateLimits } from "./rate-limits.ts";

export interface ActivityQuery {
  after?: number;
  before?: number;
  page?: number;
  per_page?: number;
  signal?: AbortSignal;
}

export interface ActivityPage {
  activities: NormalizedActivityInput[];
  nextPage: number | null;
  rateLimits: RateLimits;
}

export interface ActivityResult {
  activity: NormalizedActivityInput;
  ownerId: string | null;
  rateLimits: RateLimits;
}

export interface RetryOptions {
  maxRetries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  now?: () => number;
  random?: () => number;
  sleep?: (delayMs: number, signal?: AbortSignal) => Promise<void>;
}

export interface StravaClientConfig {
  fetch: StravaFetch;
  retry?: RetryOptions;
  apiHost?: "www.strava.com" | "api-v3.strava.com";
}

export interface StravaClient {
  listActivities(accessToken: string, query?: ActivityQuery): Promise<ActivityPage>;
  getActivity(accessToken: string, activityId: string | number, signal?: AbortSignal): Promise<ActivityResult>;
  getAuthenticatedAthleteId(accessToken: string, signal?: AbortSignal): Promise<string>;
}

export function createStravaClient(config: StravaClientConfig): StravaClient {
  const { fetch } = config;
  const baseUrl = config.apiHost === "api-v3.strava.com" ? "https://api-v3.strava.com/" : `${STRAVA_ORIGIN}/api/v3/`;
  const {
    maxRetries = 3,
    baseDelayMs = 500,
    maxDelayMs = 30_000,
    now = Date.now,
    random = Math.random,
    sleep: wait = (ms: number, signal?: AbortSignal) => sleep(ms, undefined, signal ? { signal } : {}),
  } = config.retry ?? {};
  if (!isInteger(maxRetries, 0, 10) || !isInteger(maxDelayMs, 1, 2_147_483_647) ||
    !isInteger(baseDelayMs, 1, maxDelayMs)) {
    throw new StravaError("invalid_input");
  }

  async function get(url: URL, accessToken: string, signal?: AbortSignal) {
    if (!nonEmptyString(accessToken)) throw new StravaError("invalid_input");
    for (let attempt = 0; ; attempt++) {
      const response = await fetchStrava(fetch, url, {
        method: "GET",
        headers: { Authorization: `Bearer ${accessToken}` },
        signal: signal ?? null,
      });
      const rateLimits = parseRateLimitHeaders(response.headers);
      if (response.ok) return { body: await readJson(response, signal), rateLimits };
      discardBody(response);

      const { status } = response;
      if (status !== 429 && (status < 500 || status > 599)) {
        throw new StravaHttpError(status, rateLimits);
      }

      const observedAt = now();
      const retryAfter = parseRetryAfter(response.headers.get("Retry-After"), observedAt) ?? observedAt;
      const exponentialDelay = Math.min(maxDelayMs, baseDelayMs * 2 ** attempt);
      const delay = Math.ceil(exponentialDelay * (0.5 + random() * 0.5));
      const earliest = status === 429 ? quotaResetAt(observedAt, rateLimits) : observedAt;
      const retryAtMs = Math.max(earliest + delay, retryAfter);
      const waitMs = retryAtMs - observedAt;
      if (attempt >= maxRetries || waitMs > maxDelayMs) {
        throw new StravaHttpError(status, rateLimits, retryAtMs);
      }
      try {
        await wait(waitMs, signal);
      } catch {
        throw new StravaError(signal?.aborted ? "aborted" : "network");
      }
    }
  }

  return {
    async listActivities(accessToken, query = {}) {
      const { after, before, page = 1, per_page = 30, signal } = query;
      if (!isInteger(page, 1, Number.MAX_SAFE_INTEGER - 1) || !isInteger(per_page, 1, 200) ||
        (after !== undefined && !isInteger(after, 0)) ||
        (before !== undefined && !isInteger(before, 0)) ||
        (after !== undefined && before !== undefined && after >= before)) {
        throw new StravaError("invalid_input");
      }
      const url = new URL("athlete/activities", baseUrl);
      url.searchParams.set("page", String(page));
      url.searchParams.set("per_page", String(per_page));
      if (after !== undefined) url.searchParams.set("after", String(after));
      if (before !== undefined) url.searchParams.set("before", String(before));
      const { body, rateLimits } = await get(url, accessToken, signal);
      if (!Array.isArray(body)) throw new StravaError("invalid_response");
      return {
        activities: body.map(mapActivity),
        nextPage: body.length < per_page ? null : page + 1,
        rateLimits,
      };
    },
    async getActivity(accessToken, activityId, signal) {
      const id = stravaId(activityId);
      if (id === null) throw new StravaError("invalid_input");
      const url = new URL(`activities/${id}`, baseUrl);
      const { body, rateLimits } = await get(url, accessToken, signal);
      if (!isRecord(body)) throw new StravaError("invalid_response");
      const activity = mapActivity(body);
      if (activity.externalId !== id) throw new StravaError("invalid_response");
      return { activity, ownerId: recordId(body.athlete), rateLimits };
    },
    async getAuthenticatedAthleteId(accessToken, signal) {
      const { body } = await get(new URL("athlete", baseUrl), accessToken, signal);
      const id = recordId(body);
      if (id === null) throw new StravaError("invalid_response");
      return id;
    },
  };
}
