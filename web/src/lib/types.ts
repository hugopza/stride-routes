import type {
  IllnessSymptom as CoreIllnessSymptom,
  PlanVersion as CorePlanVersion,
  PredictionSnapshot as CorePredictionSnapshot,
  RedFlagSymptom as CoreRedFlagSymptom,
  RunDetail,
} from "@stride/core";

/**
 * Web-side domain types. These mirror the Supabase schema
 * (web/supabase/migrations/0001_init.sql) and the inputs the deterministic
 * engines expect. Units: metres, seconds, bpm. Missing data is `null`, never 0.
 */

export type ISODate = string; // YYYY-MM-DD (calendar date in the user's timezone)
export type ISODateTime = string; // full ISO 8601 with offset

export type Provenance = "manual" | "strava" | "intervals" | "demo";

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
  /** Highest HR of the activity (optional; column `max_hr`). */
  maxHr?: number | null;
  /** User-declared effort: official race, max test or controlled effort. null/undefined = not declared. */
  effort?: ActivityEffort | null;
  /**
   * The runner stopped before the planned end. Never a finished test or race.
   * undefined = this store cannot keep it yet (column of migration 0006).
   */
  stoppedEarly?: boolean;
  /** Splits and stretches computed from the recording. Display only: the engines never read it. undefined = not available. */
  detail?: RunDetail;
}

export interface EffortPatch {
  effort: ActivityEffort | null;
  /** Omit when the store cannot keep it. */
  stoppedEarly?: boolean;
}

export type ActivityEffort = "race" | "test" | "controlled";

export interface NewActivityInput {
  startLocal: string;
  distanceM: number | null;
  movingTimeSec: number | null;
  avgHr: number | null;
  rpeMin: number | null;
  rpeMax: number | null;
  notes: string | null;
  sport?: Activity["sport"];
  maxHr?: number | null;
  effort?: ActivityEffort | null;
}

export type Feeling = 1 | 2 | 3 | 4 | 5;
export type FeelingReason = "legs" | "tired" | "sleep" | "niggle" | "other";

export type RedFlagSymptom = CoreRedFlagSymptom;
export type IllnessSymptom = CoreIllnessSymptom;

/** Pain details (SAFE-001). Every field optional: unknown stays unknown. */
export interface PainDetails {
  /** 0–10 (NRS). null = not given (the engine treats it conservatively). */
  severity?: number | null;
  altersGait?: boolean;
  cannotBearWeight?: boolean;
  swelling?: boolean;
  numbness?: boolean;
  worsening?: boolean;
  /** Answer to the daily question about a pain already reported, not a new report. */
  followUp?: boolean;
  /** With `pain: false`: the runner says the pain at `painNote` is gone. */
  gone?: boolean;
  /**
   * Answer about a PAST discomfort at `painNote`, in a check-in of its own: true = leave it out of
   * the plan, false = count it again. The core decides whether it may be left out.
   */
  setAside?: boolean;
  /**
   * Not a pain: the two answers that end a pause after heat symptoms (SAFE-008 Branch H), in a
   * check-in of their own. They live here because this column holds free JSON: no migration.
   */
  heatReturn?: { symptomFree?: boolean | null; conditionsOk?: boolean | null };
  /** Not a pain either: effort of the work blocks alone (1–10), optional, in the check-in of a key session. `rpe` is the effort of the whole run. */
  blockEffort?: number;
}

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
  /* ---- safety fields (optional; absent = not reported) ---- */
  painDetails?: PainDetails | null;
  /** Red-flag symptoms (SAFE-001 Tier R / SAFE-008 Branch E). */
  symptoms?: RedFlagSymptom[];
  /** Systemic / mild illness symptoms (SAFE-008 Branch I). */
  illness?: IllnessSymptom[];
  /** Heat-exhaustion symptoms during exercise that day (SAFE-008 Branch H). */
  heat?: boolean;
  /** Attestation: free of systemic symptoms without fever-reducing medication. */
  symptomFree?: boolean;
  /** Attestation: a health professional assessed and cleared me. Only way to lift a red-flag hold. */
  medicalClearance?: boolean;
  /** Re-check after acute pain: walking and daily life pain-free, no limp. */
  walkingPainFree?: boolean;
  /** Completed a run today with pain ≤ the return threshold and no gait change. */
  painFreeRun?: boolean;
}

export type SessionType =
  | "race"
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

export type Phase = "base" | "build" | "specific" | "taper" | "race" | "post_race";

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
  /** Core item kind (run / strength / rest / race). Absent on legacy items. */
  kind?: "run" | "strength" | "rest" | "race";
  /** Suspended by a safety hold: never presented as recommended. */
  blockedBySafety?: boolean;
}

/** Who produced a plan version: the engine automatically (rolling update, safety, missed/extra) or the user. */
export type PlanSource = "auto" | "user";

export interface PlanVersion {
  id: string;
  version: number;
  createdAt: ISODateTime;
  reason: string;
  engineVersion: string;
  /** Set while the version is undone (core history `undone` stack). Cleared on redo. */
  revertedAt: ISODateTime | null;
  /** Parent version id (undo target). null for an initial plan. */
  basedOnId: string | null;
  /** Display items derived from `core.items` (+ user statuses). */
  items: PlanItem[];
  /** Canonical @stride/core plan version. null only for legacy (pre-core) versions. */
  core: CorePlanVersion | null;
  source: PlanSource;
  /** Safety state the version was built for (see engine `safetyKey`). */
  safetyKey: string | null;
}

/** Input to persist a new plan version (the repository assigns ids / version numbers). */
export interface NewPlanVersion {
  core: CorePlanVersion;
  items: PlanItem[];
  reason: string;
  source: PlanSource;
  safetyKey: string | null;
}

/**
 * Stored prediction (immutable). `core` is the full @stride/core snapshot.
 * Flat fields are null when the prediction was insufficient (never 0).
 */
export interface PredictionSnapshot {
  id: string;
  createdAt: ISODateTime;
  distanceM: number;
  status: "ok" | "insufficient";
  estimateSec: number | null;
  lowSec: number | null;
  highSec: number | null;
  confidence: "low" | "medium" | "high";
  basis: string;
  engineVersion: string;
  inputHash: string | null;
  core: CorePredictionSnapshot | null;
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
  /** Routes kept in the account. Only exported: an import ignores them. */
  keptRoutes?: Record<string, unknown>[];
}
