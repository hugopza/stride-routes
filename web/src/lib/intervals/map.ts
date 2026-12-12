import { ACTIVITY_LABEL, heartRate, positive, sportOf } from "../sync/normalize";
import { DEFAULT_TZ } from "../time";

/** Columns written for a synced activity. User-owned columns (deleted_at, RPE, effort) are never sent. */
export interface IntervalsActivityRow {
  user_id: string;
  provenance: "intervals";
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
}

export type Mapped =
  | { kind: "activity"; row: IntervalsActivityRow }
  /** Strava-sourced: Intervals.icu may not share its data through the API. */
  | { kind: "strava" }
  /** Unexpected shape: skipped, and nothing is deleted on the strength of that response. */
  | { kind: "invalid" };

function timezoneOf(v: unknown): string {
  if (typeof v !== "string" || !v) return DEFAULT_TZ;
  try {
    new Intl.DateTimeFormat("en", { timeZone: v });
    return v;
  } catch {
    return DEFAULT_TZ;
  }
}

/** "2027-01-12T18:30:05" → "2027-01-12T18:30"; null when not a real date-time. */
function localStart(v: unknown): string | null {
  const s = typeof v === "string" ? /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d)/.exec(v) : null;
  if (!s) return null;
  const d = new Date(`${s[1]}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(s[1]) ? `${s[1]}T${s[2]}:${s[3]}` : null;
}

export function mapActivity(value: unknown, userId: string): Mapped {
  if (typeof value !== "object" || value === null) return { kind: "invalid" };
  const a = value as Record<string, unknown>;
  if (a.source === "STRAVA" || (typeof a._note === "string" && /strava/i.test(a._note))) return { kind: "strava" };
  const id = typeof a.id === "string" || typeof a.id === "number" ? String(a.id) : "";
  const start = localStart(a.start_date_local);
  if (!id || !start) return { kind: "invalid" };
  const type = typeof a.type === "string" ? a.type : null;
  const sport = sportOf(type);
  const elapsed = positive(a.elapsed_time);
  return {
    kind: "activity",
    row: {
      user_id: userId,
      provenance: "intervals",
      external_id: id,
      sport,
      start_local: start,
      timezone: timezoneOf(a.timezone),
      distance_m: positive(a.distance),
      // "Moving" means nothing indoors: a gym session lasts what it lasted.
      moving_time_sec: positive(a.moving_time) ?? (sport === "gym" ? elapsed : null),
      elapsed_time_sec: elapsed,
      avg_hr: heartRate(a.average_heartrate),
      max_hr: heartRate(a.max_heartrate),
      notes: (type && ACTIVITY_LABEL[type]) ?? null,
    },
  };
}
