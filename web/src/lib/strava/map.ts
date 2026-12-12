import type { NormalizedActivityInput } from "@stride/strava";
import { ACTIVITY_LABEL, heartRate, positive, sportOf } from "../sync/normalize";

/** Columns written for a synced activity. User-owned columns (deleted_at, RPE, effort) are never sent. */
export interface StravaActivityRow {
  user_id: string;
  provenance: "strava";
  external_id: string;
  sport: "run" | "gym" | "other";
  start_local: string;
  timezone: string;
  distance_m: number | null;
  moving_time_sec: number | null;
  elapsed_time_sec: number | null;
  avg_hr: number | null;
  max_hr: number | null;
  notes: string | null;
  fetched_at: string;
  expires_at: string;
}

/** "YYYY-MM-DDTHH:mm" wall-clock time of an instant in a timezone. */
export function toLocal(iso: string, timeZone: string): string {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(new Date(iso))
      .map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

export function toActivityRow(a: NormalizedActivityInput, userId: string, fetchedAtMs: number, retentionDays: number): StravaActivityRow {
  const type = a.sportType ?? "";
  return {
    user_id: userId,
    provenance: "strava",
    external_id: a.externalId,
    sport: sportOf(type),
    start_local: toLocal(a.startTime, a.timezone),
    timezone: a.timezone,
    distance_m: positive(a.distanceM),
    moving_time_sec: positive(a.movingTimeS),
    elapsed_time_sec: positive(a.elapsedTimeS),
    avg_hr: heartRate(a.avgHr),
    max_hr: heartRate(a.maxHr),
    notes: ACTIVITY_LABEL[type] ?? null,
    fetched_at: new Date(fetchedAtMs).toISOString(),
    expires_at: new Date(fetchedAtMs + retentionDays * 86_400_000).toISOString(),
  };
}
