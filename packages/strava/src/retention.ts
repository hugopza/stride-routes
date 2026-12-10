import { StravaError } from "./errors.ts";
import { isInteger } from "./internal.ts";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

export const DEFAULT_RETENTION_POLICY = Object.freeze({
  maxCacheDays: 7,
  activityDeletionSlaHours: 48,
  disconnectDeletionSlaDays: 30,
});

export type RetentionPolicy = Partial<{ [K in keyof typeof DEFAULT_RETENTION_POLICY]: number }>;

export interface RetentionRecord {
  /** Unix epoch milliseconds when the data was acquired, or null for a deletion-only record. */
  cachedAtMs: number | null;
  /** Supply only after deletion or loss of access has been confirmed. */
  deletion?: {
    kind: "activity_deleted" | "disconnect" | "account_deleted";
    requestedAtMs: number;
  };
}

/** Latest permissible purge time, using the earlier cache or deletion deadline. */
export function getPurgeDeadline(record: RetentionRecord, policy: RetentionPolicy = {}): number {
  const { maxCacheDays, activityDeletionSlaHours, disconnectDeletionSlaDays } = {
    ...DEFAULT_RETENTION_POLICY, ...policy,
  };
  if (!isInteger(maxCacheDays, 0, DEFAULT_RETENTION_POLICY.maxCacheDays) ||
    !isInteger(activityDeletionSlaHours, 0, DEFAULT_RETENTION_POLICY.activityDeletionSlaHours) ||
    !isInteger(disconnectDeletionSlaDays, 0, DEFAULT_RETENTION_POLICY.disconnectDeletionSlaDays)) {
    throw new StravaError("invalid_input");
  }
  const { cachedAtMs } = record;
  const cacheLifetimeMs = maxCacheDays * DAY_MS;
  if (cachedAtMs === null ? record.deletion === undefined :
    !isInteger(cachedAtMs, 0, Number.MAX_SAFE_INTEGER - cacheLifetimeMs)) {
    throw new StravaError("invalid_input");
  }
  const cacheDeadline = cachedAtMs === null ? Infinity : cachedAtMs + cacheLifetimeMs;
  if (!record.deletion) return cacheDeadline;

  const { kind, requestedAtMs } = record.deletion;
  if (kind !== "activity_deleted" && kind !== "disconnect" && kind !== "account_deleted") {
    throw new StravaError("invalid_input");
  }
  const slaMs = kind === "activity_deleted" ? activityDeletionSlaHours * HOUR_MS : disconnectDeletionSlaDays * DAY_MS;
  if (!isInteger(requestedAtMs, 0, Number.MAX_SAFE_INTEGER - slaMs)) throw new StravaError("invalid_input");
  return Math.min(cacheDeadline, requestedAtMs + slaMs);
}

/** Purge on cache expiry or as soon as a confirmed deletion request is due. */
export function shouldPurge(record: RetentionRecord, policy: RetentionPolicy = {}, nowMs = Date.now()): boolean {
  if (!isInteger(nowMs, 0)) throw new StravaError("invalid_input");
  const deadline = getPurgeDeadline(record, policy);
  return nowMs >= deadline || (record.deletion !== undefined && nowMs >= record.deletion.requestedAtMs);
}
