/**
 * Web-side domain types. These mirror the Supabase schema
 * (web/supabase/migrations/0001_init.sql) and the inputs the deterministic
 * engines expect. Units: metres, seconds, bpm. Missing data is `null`, never 0.
 */

export type ISODate = string; // YYYY-MM-DD (calendar date in the user's timezone)
export type ISODateTime = string; // full ISO 8601 with offset

export type Provenance = "manual" | "strava" | "demo";

export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6; // 0 = Monday … 6 = Sunday (ISO order)

export interface Profile {
  id: string;
  displayName: string;
  timezone: string; // IANA, default Europe/Madrid
  locale: "ca" | "es" | "en";
  birthYear: number | null;
  maxHr: number | null;
  restingHr: number | null;
  units: "metric";
  updatedAt: ISODateTime;
}

export interface Race {
  id: string;
  name: string;
  /** Local start date-time in the race timezone, e.g. 2027-03-21T09:00 */
  startLocal: string;
  timezone: string;
  distanceM: number;
  goalTimeSec: number | null;
  /** Free text: elevation, course notes. */
  notes: string | null;
  isPrimary: boolean;
}

export interface DayAvailability {
  weekday: Weekday;
  available: boolean;
  maxMinutes: number | null;
  /** Gym preferred on this day */
  gym: boolean;
}

export type Availability = DayAvailability[];

export interface Preferences {
  longRunWeekday: Weekday;
  gymSessionsPerWeek: number;
  runDaysPerWeek: number;
  theme: "system" | "light" | "dark";
}

export interface Activity {
  id: string;
  provenance: Provenance;
  externalId: string | null;
  startLocal: string; // local date-time "YYYY-MM-DDTHH:mm"
  distanceM: number | null;
  movingTimeSec: number | null;
  elapsedTimeSec: number | null;
  avgHr: number | null;
  /** RPE 1–10. A range is kept as a range (rpeMin..rpeMax). */
  rpeMin: number | null;
  rpeMax: number | null;
  notes: string | null;
  sport: "run" | "gym" | "other";
  createdAt: ISODateTime;
}

export interface NewActivityInput {
  startLocal: string;
  distanceM: number | null;
  movingTimeSec: number | null;
  avgHr: number | null;
  rpeMin: number | null;
  rpeMax: number | null;
  notes: string | null;
  sport?: Activity["sport"];
}

export type Feeling = 1 | 2 | 3 | 4 | 5;
export type FeelingReason = "legs" | "tired" | "sleep" | "niggle" | "other";

export interface CheckIn {
  id: string;
  date: ISODate;
  kind: "pre" | "post";
  feeling: Feeling | null;
  reasons: FeelingReason[];
  pain: boolean;
  painNote: string | null;
  rpe: number | null;
  activityId: string | null;
  createdAt: ISODateTime;
}

export type SessionType =
  | "easy"
  | "long"
  | "tempo"
  | "intervals"
  | "recovery"
  | "gym"
  | "rest";

export type PlanItemStatus =
  | "planned"
  | "done"
  | "modified"
  | "missed"
  | "rescheduled"
  | "skipped";

export type Phase = "base" | "build" | "specific" | "taper" | "race";

export interface PlanItem {
  id: string;
  date: ISODate;
  type: SessionType;
  title: string;
  targetDistanceM: number | null;
  targetDurationSec: number | null;
  /** Pace guidance in s/km, as a range. */
  paceMinSecPerKm: number | null;
  paceMaxSecPerKm: number | null;
  description: string;
  /** Deterministic, human-readable reason for this session. */
  reason: string;
  phase: Phase;
  status: PlanItemStatus;
  key: boolean;
}

export interface PlanVersion {
  id: string;
  version: number;
  createdAt: ISODateTime;
  reason: string;
  engineVersion: string;
  /** Set when the version was undone; the previous one becomes active again. */
  revertedAt: ISODateTime | null;
  /** Version this one was derived from (undo target). null for an initial plan. */
  basedOnId: string | null;
  items: PlanItem[];
}

export interface PredictionSnapshot {
  id: string;
  createdAt: ISODateTime;
  distanceM: number;
  estimateSec: number;
  lowSec: number;
  highSec: number;
  confidence: "low" | "medium" | "high";
  basis: string;
  engineVersion: string;
}

export interface ExportBundle {
  exportedAt: ISODateTime;
  schema: "stride-export-v1";
  mode: "demo" | "supabase";
  profile: Profile | null;
  race: Race | null;
  availability: Availability;
  preferences: Preferences;
  activities: Activity[];
  checkins: CheckIn[];
  planVersions: PlanVersion[];
  predictions: PredictionSnapshot[];
}
