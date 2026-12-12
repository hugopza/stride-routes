export * from "./api";
export * from "./crypto";
export * from "./errors";
export type { StravaFetch } from "./http";
export * from "./mapping";
export * from "./oauth";
export { parseRateLimitHeaders } from "./rate-limits";
export type { RateLimitBucket, RateLimitPair, RateLimits } from "./rate-limits";
export * from "./retention";
export * from "./webhook";

/** Off unless the server sets STRAVA_ENABLED=1 (see docs/strava-compliance.md before enabling). */
export function isStravaEnabled(env: Readonly<Record<string, string | undefined>>): boolean {
  return env.STRAVA_ENABLED === "1" || env.STRAVA_ENABLED === "true";
}
