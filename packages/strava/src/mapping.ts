import { StravaError } from "./errors.ts";
import { isRecord, nonEmptyString, recordId } from "./internal.ts";

export interface NormalizedActivityInput {
  source: "strava";
  externalId: string;
  startTime: string;
  timezone: string;
  sportType: string | null;
  distanceM: number | null;
  movingTimeS: number | null;
  elapsedTimeS: number | null;
  elevationGainM: number | null;
  avgHr: number | null;
  maxHr: number | null;
  private: boolean | null;
}

function metric(value: unknown, min = 0): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= min ? value : null;
}

function normalizeStartTime(value: unknown): string {
  if (typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) {
    throw new StravaError("invalid_response");
  }
  const timestamp = new Date(value);
  const date = value.slice(0, 10);
  const midnight = new Date(`${date}T00:00:00Z`);
  if (!Number.isFinite(timestamp.getTime()) || !Number.isFinite(midnight.getTime()) ||
    !midnight.toISOString().startsWith(date)) {
    throw new StravaError("invalid_response");
  }
  return timestamp.toISOString();
}

function normalizeTimezone(value: unknown): string {
  if (nonEmptyString(value)) {
    const zone = value.trim().replace(/^\(GMT[+-]\d{2}:\d{2}\)\s+/, "");
    try {
      new Intl.DateTimeFormat("en", { timeZone: zone });
      return zone;
    } catch {
      // Some old activities do not provide a usable zone.
    }
  }
  return "Europe/Madrid";
}

function privacy(activity: Record<string, unknown>): boolean | null {
  const visibility = typeof activity.visibility === "string" ? activity.visibility.toLowerCase() : null;
  if (activity.private === true || visibility === "only_me") return true;
  if (activity.private === false || visibility === "everyone" || visibility === "followers_only") return false;
  return null;
}

export function mapActivity(activity: unknown): NormalizedActivityInput {
  if (!isRecord(activity)) throw new StravaError("invalid_response");
  const externalId = recordId(activity);
  if (externalId === null) throw new StravaError("invalid_response");
  const sport = nonEmptyString(activity.sport_type) ? activity.sport_type : activity.type;
  return {
    source: "strava",
    externalId,
    startTime: normalizeStartTime(activity.start_date),
    timezone: normalizeTimezone(activity.timezone),
    sportType: nonEmptyString(sport) ? sport.trim() : null,
    distanceM: metric(activity.distance),
    movingTimeS: metric(activity.moving_time),
    elapsedTimeS: metric(activity.elapsed_time),
    elevationGainM: metric(activity.total_elevation_gain),
    avgHr: activity.has_heartrate === false ? null : metric(activity.average_heartrate, 1),
    maxHr: activity.has_heartrate === false ? null : metric(activity.max_heartrate, 1),
    private: privacy(activity),
  };
}
