/**
 * @stride/core — public type contracts.
 *
 * Conventions
 * - Units: metres, seconds, bpm. Pace is seconds per kilometre.
 * - `LocalDate` is a calendar date `YYYY-MM-DD` in the user's timezone (default Europe/Madrid).
 * - `IsoInstant` is an ISO-8601 instant with explicit offset or `Z`.
 * - Missing data is `null`, never `0`. Unknown RPE is `null`.
 * - Nothing here is specific to any user: everything comes from inputs or `RulesConfig`.
 */

import type { RunDetail } from './splits';

// ───────────────────────────── primitives ─────────────────────────────

export type LocalDate = string;
export type IsoInstant = string;
export type Weekday = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';

/** Inclusive numeric range. */
export interface Range {
  min: number;
  max: number;
}

/** Minutes from local midnight, `startMin < endMin`. */
export interface TimeWindow {
  startMin: number;
  endMin: number;
}

/** Human-readable explanation with a stable key. `text` is Catalan. */
export interface Reason {
  key: string;
  text: string;
  ruleId?: string;
  params?: Record<string, string | number | boolean | null>;
}

export type Severity = 'error' | 'warning' | 'info';
export type ConfidenceLevel = 'low' | 'medium' | 'high';

// ───────────────────────────── units ─────────────────────────────

export type DistanceUnit = 'm' | 'km' | 'mi';
export type RoundingMode = 'nearest' | 'down' | 'up';
export type TimeBasis = 'moving' | 'elapsed';

export interface PauseStats {
  movingTimeS: number | null;
  elapsedTimeS: number | null;
  pausedTimeS: number | null;
  /** paused / elapsed, 0..1 */
  pauseRatio: number | null;
}

// ───────────────────────────── fitness ─────────────────────────────

export type ActivitySource = 'manual' | 'strava' | 'intervals' | 'demo';
export type Sport = 'run' | 'trail_run' | 'ride' | 'walk' | 'hike' | 'strength' | 'other';
export type ActivityKind =
  | 'easy'
  | 'quality'
  | 'test'
  | 'long'
  | 'trail'
  | 'bike'
  | 'walk'
  | 'strength'
  | 'unknown';
/** How an effort may be used as evidence of performance. */
export type EffortKind = 'max_test' | 'controlled' | 'estimate';
/** RPE 1–10 as a single value or a range. Unknown is `null` (never 0). */
export type RpeValue = number | Range;
export type MuscleGroup = 'chest' | 'back' | 'legs' | 'shoulders' | 'arms' | 'core';
export type LegsLoad = 'none' | 'light' | 'moderate' | 'heavy';

/** Loosely-typed activity as entered manually or mapped from a provider. */
export interface RawActivity {
  id: string;
  source: ActivitySource;
  externalId?: string | null;
  /** Free sport label: 'run', 'Run', 'TrailRun', 'Ride', 'Walk', 'Hike', 'WeightTraining', ... */
  sport: string;
  /** ISO instant with offset/Z, or a local date `YYYY-MM-DD` (interpreted at local noon). */
  start: string;
  timezone?: string;
  distance?: { value: number; unit: DistanceUnit } | null;
  /** Seconds, or a string `mm:ss` / `h:mm:ss`. */
  movingTime?: number | string | null;
  elapsedTime?: number | string | null;
  /** Alternative to time: average pace `m:ss` per km/mi (moving). */
  avgPace?: { value: string | number; per: 'km' | 'mi' } | null;
  avgHr?: number | null;
  maxHr?: number | null;
  elevationGainM?: number | null;
  rpe?: RpeValue | null;
  /** User-declared classification; wins over heuristics. */
  declaredKind?: ActivityKind | null;
  declaredEffort?: EffortKind | null;
  /** True when the time is a provider estimate (e.g. GPS best effort), not a real effort. */
  isEstimate?: boolean;
  /** True for an official race result. */
  isOfficialRace?: boolean;
  muscleGroups?: MuscleGroup[] | null;
  legsLoad?: LegsLoad | null;
  fatiguedContext?: boolean;
  /** The runner stopped before the planned end: never a max test, whatever was declared. */
  stoppedEarly?: boolean;
  notes?: string | null;
}

export type ValidationFlagCode =
  | 'missing_distance'
  | 'missing_duration'
  | 'missing_hr'
  | 'missing_rpe'
  | 'implausible_pace'
  | 'implausible_hr'
  | 'avg_hr_above_max_hr'
  | 'moving_exceeds_elapsed'
  | 'long_pauses'
  | 'invalid_rpe'
  | 'invalid_distance'
  | 'invalid_duration'
  | 'invalid_date'
  | 'future_date';

export interface ValidationFlag {
  code: ValidationFlagCode;
  severity: Severity;
  message: string;
  field?: string;
}

export interface NormalizedActivity {
  /** SAFE-005: key effort done within the block window after heavy legs → ineligible for prediction. */
  fatiguedContext: boolean;
  /** Stopped before the planned end: real evidence of pace, never a max test. */
  stoppedEarly: boolean;
  id: string;
  source: ActivitySource;
  externalId: string | null;
  sport: Sport;
  /** UTC instant (`...Z`). `null` only when the date was invalid. */
  startInstant: IsoInstant | null;
  /** Written down with its day only: `startInstant` is local noon, not a real hour. */
  hourUnknown?: true;
  timezone: string;
  localDate: LocalDate | null;
  weekday: Weekday | null;
  distanceM: number | null;
  movingTimeS: number | null;
  elapsedTimeS: number | null;
  pausedTimeS: number | null;
  avgSpeedMps: number | null;
  /** Moving pace, s/km. */
  paceSPerKm: number | null;
  avgHrBpm: number | null;
  maxHrBpm: number | null;
  elevationGainM: number | null;
  rpe: RpeValue | null;
  declaredKind: ActivityKind | null;
  declaredEffort: EffortKind | null;
  isEstimate: boolean;
  isOfficialRace: boolean;
  muscleGroups: MuscleGroup[];
  legsLoad: LegsLoad | null;
  notes: string | null;
  flags: ValidationFlag[];
}

export interface Classification {
  kind: ActivityKind;
  /** 0..1 */
  confidence: number;
  confidenceLevel: ConfidenceLevel;
  effortKind: EffortKind | null;
  /** Whether the effort was stated by the runner (or is an official race) or guessed from pace, HR and RPE. */
  effortDeclared: boolean;
  /** True for demanding days: quality, test, long, or RPE at/above the hard threshold. */
  isHard: boolean;
  /**
   * Fast work inside easy running, seen in its stretches or planned for that day and not ruled
   * out: the average pace of the whole says nothing about easy pace nor about form.
   */
  mixedPace?: true;
  /** Only true when the ambiguity would materially change load/plan/prediction. */
  needsConfirmation: boolean;
  /** Question to show when `needsConfirmation`. */
  question: Reason | null;
  reasons: Reason[];
}

export interface ClassifiedActivity extends NormalizedActivity {
  classification: Classification;
}

/** Context the classifier needs; all optional (less context → lower confidence). */
export interface ClassificationContext {
  /** "Today" in the user's timezone; used to decide whether ambiguity is material. */
  asOf?: LocalDate;
  /** Reference threshold pace (s/km), typically from `deriveFitnessProfile`. */
  thresholdPaceSPerKm?: number | null;
  /** Highest HR seen so far. Observed, not a true HRmax. */
  observedHrMaxBpm?: number | null;
  /** Longest run in the previous 30 days (m). */
  longestRecentRunM?: number | null;
  /** What was run inside this activity, or what had been planned for it. */
  work?: RunWork | null;
}

/** What is known about the fast work inside one run. */
export interface RunWork {
  /** `blocks`: the planned ones came out. `stretches`: its own fast stretches. `planned`: no detail, and the average fits the planned session. `none`: nothing says it was. */
  evidence: 'blocks' | 'stretches' | 'planned' | 'none';
  /** The average pace mixes fast work and easy running, or may do so. */
  mixed: boolean;
}

/** Evidence for `classifyActivities`, kept out of the activities: it is only read. */
export interface WorkEvidence {
  /** Detail per activity id. */
  details?: Record<string, Pick<RunDetail, 'sections'> | undefined>;
  /** Key session planned for a day (not the tests). */
  planned?: Record<LocalDate, Pick<RunSessionSpec, 'blocks' | 'estDistanceM' | 'estDurationMin'> | undefined>;
}

/** `goal` is the pace of the user's race goal. It comes from the goal, never from the fitness profile. */
export type PaceZone = 'easy' | 'steady' | 'threshold' | 'interval' | 'hm' | 'test' | 'goal';

export interface PaceRange {
  zone: PaceZone;
  /** s/km; `min` is the faster bound. `null` when no qualifying effort exists (use RPE only). */
  paceSPerKm: Range | null;
  rpe: Range;
  revisable: true;
}

export interface BestEffort {
  activityId: string;
  localDate: LocalDate;
  distanceM: number;
  timeS: number;
  paceSPerKm: number;
  effortKind: EffortKind;
  source: ActivitySource;
  isOfficialRace: boolean;
}

export interface ObservedHrMax {
  bpm: number;
  /** Always 'observed': the highest value recorded, never claimed as true HRmax. */
  kind: 'observed';
  activityId: string;
  localDate: LocalDate;
}

export interface FitnessProfile {
  asOf: LocalDate;
  observedHrMax: ObservedHrMax | null;
  bestEfforts: BestEffort[];
  /** Effort the pace ranges were derived from. */
  basis: BestEffort | null;
  thresholdPaceSPerKm: number | null;
  paceRanges: PaceRange[];
  confidence: ConfidenceLevel;
  notes: Reason[];
  rulesVersion: string;
}

// ───────────────────────────── prediction ─────────────────────────────

/**
 * - `measured`: a real mark at (≈) the target distance.
 * - `theoretical_equivalent`: Riegel transform of a mark at another distance.
 * - `current_form_estimate`: engine's estimate of today's form from selected efforts.
 * - `conditional_projection`: scenario for a future date, conditional on stated assumptions.
 */
export type PredictionKind =
  | 'measured'
  | 'theoretical_equivalent'
  | 'current_form_estimate'
  | 'conditional_projection';

export type ScenarioName = 'conservative' | 'expected' | 'optimistic';

export interface PredictionScenario {
  name: ScenarioName;
  kind: PredictionKind;
  /** Label by resulting time (HEUR-004): slower / expected / faster bound. */
  bound: 'slower' | 'expected' | 'faster';
  timeS: number;
  paceSPerKm: number;
  exponent: number;
  /** Stated assumptions. Never a probability. */
  assumptions: Reason[];
}

export interface PredictionContribution {
  activityId: string;
  localDate: LocalDate;
  distanceM: number;
  timeS: number;
  effortKind: EffortKind;
  kind: 'measured' | 'theoretical_equivalent';
  equivalentTimeS: number;
  /** Informative 0..1 factors. Selection is by priority: kind, then proximity, then recency. */
  factors: { quality: number; recency: number; proximity: number };
  score: number;
  ageDays: number;
  isOfficialRace: boolean;
  /** Distance ratio to target beyond `maxDistanceRatio`: ineligible, shown as exploratory only. */
  extrapolationExceeded: boolean;
  /** True for ratio-excluded efforts: an exploratory calculation with no confidence level. */
  exploratory: boolean;
  /** Selected source of the estimate. */
  primary: boolean;
}

export interface ConfidenceCriterion {
  id: string;
  met: boolean;
  text: string;
}

export interface IntermediateTarget {
  key: string;
  distanceM: number | null;
  /** Time needed at `distanceM` to be Riegel-equivalent to the goal; `null` for non-time targets. */
  timeS: number | null;
  paceSPerKm: number | null;
  text: string;
}

export interface PredictionInput {
  /** Candidate efforts. Only those with an effort kind, distance and time are used. */
  efforts: ClassifiedActivity[];
  targetDistanceM: number;
  asOf: LocalDate;
  /** Optional goal used for intermediate targets and gap. */
  goalTimeS?: number | null;
  /** Optional race date: scenarios become conditional projections for that date. */
  raceDate?: LocalDate | null;
  /** Optional load summary; improves the confidence assessment. */
  load?: LoadSummary | null;
  /** True while a SAFE-001/SAFE-008 hold is active: no High confidence, no test suggestion, card "on hold". */
  safetyHoldActive?: boolean;
  /** Confirmed break ≥ disruptionDays since the selected source: confidence drops one level. */
  confirmedInactivity?: InactivityPeriod[];
  /** Days with illness, heat or marked fatigue: easy runs on them say nothing about form. */
  excludeDates?: LocalDate[];
  /** Start of the plan: see `FormOptions.startedOn`. */
  startedOn?: LocalDate | null;
}

export interface Prediction {
  status: 'ok' | 'insufficient';
  kind: PredictionKind;
  targetDistanceM: number;
  asOf: LocalDate;
  raceDate: LocalDate | null;
  /** Riegel exponent used for the expected scenario. */
  exponent: number;
  expectedTimeS: number | null;
  /** Only ratio-excluded (exploratory) efforts exist. */
  extrapolationExceeded: boolean;
  /** A safety hold is active: the prediction card is "on hold" and no test is suggested. */
  onHold: boolean;
  range: { fastS: number; slowS: number } | null;
  scenarios: PredictionScenario[];
  /** A real mark at the target distance, if any. */
  measured: { activityId: string; timeS: number; localDate: LocalDate } | null;
  confidence: { level: ConfidenceLevel; criteria: ConfidenceCriterion[]; reasons: string[] };
  contributions: PredictionContribution[];
  assumptions: Reason[];
  /** Goal gap: expected − goal (positive = slower than goal). */
  goalGapS: number | null;
  intermediateTargets: IntermediateTarget[];
  insufficiency: Reason[];
  engineVersion: string;
  rulesVersion: string;
}

export interface PredictionSnapshot {
  readonly id: string;
  readonly createdAt: IsoInstant;
  readonly inputHash: string;
  readonly inputsSummary: {
    readonly targetDistanceM: number;
    readonly asOf: LocalDate;
    readonly raceDate: LocalDate | null;
    readonly goalTimeS: number | null;
    readonly effortCount: number;
    readonly effortIds: readonly string[];
    readonly primaryEffortId: string | null;
    readonly exponent: number;
  };
  readonly engineVersion: string;
  readonly rulesVersion: string;
  readonly reason: string;
  readonly prediction: Readonly<Prediction>;
}

export interface BacktestCase {
  activityId: string;
  localDate: LocalDate;
  distanceM: number;
  actualTimeS: number;
  predictedTimeS: number | null;
  errorS: number | null;
  /** Ids of the efforts available to the predictor: all strictly before `localDate`. */
  usedEffortIds: string[];
  insideRange: boolean | null;
}

export interface BacktestResult {
  n: number;
  skipped: number;
  /** Mean absolute error, seconds. `null` when n = 0. */
  maeS: number | null;
  /** Mean signed error (predicted − actual), seconds. Positive = predictions too slow. */
  biasS: number | null;
  mapePct: number | null;
  /** Share of cases whose actual time fell inside the scenario range. */
  rangeCoverage: number | null;
  cases: BacktestCase[];
}

// ───────────────────────────── load / recovery ─────────────────────────────

/** SAFE-001 Tier R / SAFE-008 Branch E: emergency red flags. */
export type RedFlagSymptom =
  | 'chest_pain'
  | 'dizziness'
  | 'fainting'
  | 'unusual_breathlessness'
  | 'palpitations'
  | 'confusion'
  | 'seizure'
  | 'collapse';

/** SAFE-008 Branch I. `head_cold` alone is the mild path (easy, shorter, no quality). */
export type IllnessSymptom = 'fever' | 'chills' | 'body_aches' | 'vomiting_diarrhoea' | 'chest_cough' | 'head_cold';

export type SafetyHoldKind = 'red_flag' | 'illness' | 'heat';

export interface PainReport {
  location: string;
  /** 0–10 (NRS). Missing → treated conservatively as at/above the acute threshold. */
  severity?: number | null;
  persistent?: boolean;
  worsening?: boolean;
  /** Pain that rises during the run. */
  risesDuringRun?: boolean;
  cannotBearWeight?: boolean;
  swelling?: boolean;
  numbness?: boolean;
  /** Pain that changes the running gait. */
  altersGait?: boolean;
  /** Answer to the app's daily question, not a session: it counts as a day with pain, not as a painful session. */
  followUp?: boolean;
}

/** SAFE-001: a pain report not closed yet, by site. */
export interface PainEpisode {
  location: string;
  startDate: LocalDate;
  lastDate: LocalDate;
  lastSeverity: number | null;
  /** Calendar days with a report. */
  painDays: number;
  /** A Tier S report stands: only the re-check ("walking without pain") opens the return path. */
  stop: boolean;
  /** Tier S only because no level was given: closing it needs no return path (from `reviewFrom`). */
  unknownLevel: boolean;
  /** Reported as worse and not said to be gone since: the pause of hard sessions does not expire. */
  worsening: boolean;
  /** First day on which a re-check counts; null when `stop` is false. */
  reviewFrom: LocalDate | null;
  /** The runner already said it is gone, but the re-check is still missing. */
  goneSince: LocalDate | null;
}

export interface CheckIn {
  date: LocalDate;
  /** Instant it was recorded. Orders a red-flag symptom and a medical clearance; unknown order keeps the hold. */
  at?: IsoInstant | null;
  sleepHours?: number | null;
  /** 1 (fresh) – 5 (exhausted) */
  fatigue?: number | null;
  /** 1 (none) – 5 (very sore/heavy legs) */
  legFatigue?: number | null;
  /** 1 (very bad) – 5 (very good) */
  mood?: number | null;
  pain?: PainReport | null;
  symptoms?: RedFlagSymptom[];
  /** User attests that a health professional assessed and cleared them: the only way to clear a red-flag hold. */
  medicalClearance?: boolean;
  /** SAFE-008 Branch I symptoms reported that day. */
  illnessSymptoms?: IllnessSymptom[];
  /** SAFE-008 Branch H: heat-exhaustion symptoms during exercise that day. */
  heatSymptoms?: boolean;
  /**
   * SAFE-008 Branch H, the two answers that end the pause: no symptoms left, and conditions (heat,
   * humidity, shade, hour) that allow running THAT day. Missing = not answered; null = the runner does not know, and it replaces an earlier yes.
   */
  heatReturn?: { symptomFree?: boolean | null; conditionsOk?: boolean | null } | null;
  /** User attests being free of systemic illness symptoms (without fever-reducing medication). */
  symptomFree?: boolean;
  /** SAFE-001 Tier S re-check: walking and daily activity are pain-free, no limp. */
  walkingPainFree?: boolean;
  /** The runner says the pain at these sites is gone (PainReport.location). */
  painResolved?: string[];
  /** The runner sets a past discomfort aside for the plan, or (`ignored: false`) counts it again. See `withoutPainSetAside`. */
  painSetAside?: { location: string; ignored: boolean };
  /** Only in the copy the plan is made from: that day had a discomfort the runner has set aside. */
  hadPainSetAside?: boolean;
  /** A run completed that day at pain ≤ returnMaxPainNrs with no gait change. */
  painFreeRun?: boolean;
  notes?: string | null;
}

export interface WindowLoad {
  days: number;
  runDistanceM: number;
  runMinutes: number;
  /** All sports. */
  totalMinutes: number;
  runCount: number;
  sessionCount: number;
  activeDays: number;
}

export type CoverageStatus = 'none' | 'insufficient' | 'partial' | 'complete';

/** SAFE-007: coverage of one metric with its own denominator. */
export interface MetricCoverage {
  have: number;
  total: number;
  ratio: number | null;
  status: CoverageStatus;
  /** e.g. "parcial: 3/5 sessions". Never presented as a total unless complete. */
  label: string;
}


export interface SessionRpeLoad {
  /** Σ minutes × RPE over sessions that have RPE (range → midpoint). `null` if none. */
  load7: number | null;
  load28: number | null;
  /** Share of sessions with RPE, 0..1. `null` when there are no sessions. */
  coverage7: number | null;
  coverage28: number | null;
  /** Partial sums over the sessions that have RPE, whatever the coverage. */
  partial7: number | null;
  partial28: number | null;
  detail7: MetricCoverage;
  detail28: MetricCoverage;
}

export type LoadAlertCode = 'session_distance_spike' | 'no_recent_data' | 'red_flag' | 'pain';

export interface LoadAlert {
  code: LoadAlertCode;
  severity: Severity;
  ruleId: string;
  text: string;
  /** True for configurable heuristics (not universal thresholds). */
  heuristic: boolean;
  /** Spike level: 1 (>10–30 %), 2 (>30–100 %), 3 (>100 %) with default thresholds. */
  level?: 1 | 2 | 3;
  params?: Record<string, string | number | null>;
}

export interface Comeback {
  /** Last run before the break, and first one after it (`null` while nothing has been run yet). */
  lastBefore: LocalDate;
  firstAfter: LocalDate | null;
  /** Usual week before the break. */
  beforeWeeklyM: number;
  /** Best week since the return, one step over the mean of the two best at most. */
  sinceWeeklyM: number;
}

export interface LoadSummary {
  asOf: LocalDate;
  last7: WindowLoad;
  last28: WindowLoad;
  /** Real assimilated weekly running volume: 28-day distance / 4. */
  weeklyAvgRunDistanceM: number;
  /**
   * Usual weekly volume: mean of the two highest of the last four rolling weeks (a level
   * reached twice, not a single peak), so a light or unrecorded week does not shrink the start.
   */
  usualWeeklyRunDistanceM: number;
  /** Usual long run: mean of the two highest weekly longest runs of the last four rolling weeks. */
  usualLongRunM: number | null;
  /**
   * Highest of the last four rolling weeks, never more than 10 % above the usual one.
   * Used once the plan is under way: each week grows from the last one completed.
   */
  peakWeeklyRunDistanceM: number;
  peakLongRunM: number | null;
  longestRun30d: { distanceM: number; activityId: string; localDate: LocalDate } | null;
  /** Longest run of the last 42 days (m), used by prediction confidence. */
  longestRun42dM: number | null;
  /** Number of the last 8 weeks (7-day buckets ending at `asOf`) with at least one run. */
  weeksWithRuns8: number;
  lastRunDate: LocalDate | null;
  /** Days with a recorded run, oldest first (dates only). */
  runDates: LocalDate[];
  /** Start of the runs of each day, for the days on which every hour is known. */
  runStarts?: Record<LocalDate, IsoInstant[]>;
  /** Highest recent week, for a season already running: a missed week or two does not pull it down. */
  bestWeeklyRunDistanceM: number;
  /** Running again after a break of a week or more (HEUR-022): what was done before and since. */
  comeback?: Comeback | null;
  /** Metres run on each day with a believable record. */
  runByDate: Record<LocalDate, number>;
  /** Last all-out run: max test or race, a hard run that was stopped, or one rated at the top of the scale. */
  lastAllOutDate: LocalDate | null;
  sessionRpe: SessionRpeLoad;
  hardDays7: number;
  hardDays28: number;
  /**
   * Days in the last 7 with no recorded activity. Not proof of rest:
   * missing data is not treated as confirmed rest.
   */
  daysWithoutActivity7: number;
  /** Days in the last 7 confirmed by the user as rest/inactivity. A no-data day is never rest. */
  restDays7: number;
  /** Days in the last 7 with no activity and no confirmation (`noData`). */
  noDataDays7: number;
  /** True when there are ≥ gapDays without data, or without a run, up to `asOf` and nobody confirmed it: ask the user. */
  unknownGap: boolean;
  /** Days since the last recorded run (null when none). */
  daysSinceLastRun: number | null;
  legStrengthSessions7: number;
  legStrengthSessions28: number;
  strengthSessions7: number;
  lastHardDate: LocalDate | null;
  lastMaxTestDate: LocalDate | null;
  /** Last strength session logged with heavy leg load (unknown load is not assumed heavy). */
  lastHeavyLegsDate: LocalDate | null;
  /** Average moving pace of runs in the last 28 days (s/km), if computable. */
  avgRunPaceSPerKm28: number | null;
  /** Same, counting only runs known to be easy. Missing in copies saved before 0.5.0. */
  easyRunPaceSPerKm28?: number | null;
  dataNotes: Reason[];
  alerts: LoadAlert[];
  rulesVersion: string;
}

/** SAFE-009 */
export interface TestReadiness {
  ok: boolean;
  /** More than a day ahead: it is confirmed the day before. */
  provisional: boolean;
  /** What is missing, in plain words. */
  missing: Reason[];
}

export type RecoveryState = 'ok' | 'caution' | 'stop';

export interface RecoveryStatus {
  asOf: LocalDate;
  status: RecoveryState;
  redFlags: Reason[];
  /** When `stop`: recommendation to stop and seek professional evaluation. */
  advice: Reason[];
  reasons: Reason[];
  /** Active safety hold (SAFE-001 Tier R, SAFE-008): ALL exercise is suspended, locked sessions included. */
  hold: { active: boolean; kind: SafetyHoldKind | null; ruleId: string | null; suppressFluidAdvice: boolean };
  /** Red flag without later attested medical clearance. */
  clearanceRequired: boolean;
  /** SAFE-001 Tier S: all running suspended until the re-check opens the return path. */
  runningSuspended: boolean;
  /** Return path / reduced duration: only easy runs of at most this many minutes. */
  maxRunMinutes: number | null;
  /** Multiplier on session duration during an illness return (≤ 1). */
  durationFactor: number;
  /** Maximum duration and duration factor apply through this date; `null` = until the user reports progress. */
  limitsUntil: LocalDate | null;
  /** Quality sessions and tests paused until the return path is completed. */
  qualityPaused: boolean;
  /**
   * SAFE-001 mild pain (below the stop level) with no clean answer yet: no interval, threshold or
   * race-pace session and no test. Easy running, the long run included, goes on.
   */
  intensityPaused: boolean;
  /** Sites of that mild pain, as reported. */
  mildPainSites: string[];
  /** The race is not recommended on or before this date (easy days after an illness or the heat). */
  raceHoldUntil: LocalDate | null;
  /** SAFE-008 Branch H: no exercise at all through this date (no same-day return). */
  noExerciseUntil: LocalDate | null;
  /** Check-in coverage in the lookback window (SAFE-007). */
  checkInCoverage: MetricCoverage;
  /** Persistent or worsening pain: evaluation by a health professional is recommended. */
  evaluationRecommended: boolean;
  /** No progression of volume or intensity while true. */
  freezeProgression: boolean;
  /** No running at all on or before this date (acute pain: 48 h). */
  restUntil: LocalDate | null;
  /** No hard sessions on or before this date. */
  noHardUntil: LocalDate | null;
  /** Leg strength reduced to light on or before this date. */
  reduceLegsUntil: LocalDate | null;
  /** Multiplier ≤ 1 applied to planned running volume. */
  volumeFactor: number;
  /**
   * Last day reached by a caution that comes only from feeling tired, with no pain, illness or heat
   * behind it. Weeks that start later are planned as usual. `null` in any other case.
   */
  tiredUntil?: LocalDate | null;
  /** Days in the lookback without a check-in. Informative only. */
  missingCheckInDays: number;
  /** Always false: missing check-ins never penalize. */
  penalizedForMissing: false;
}

// ───────────────────────────── training ─────────────────────────────

export type PlanPhase = 'base' | 'aerobic_development' | 'specific' | 'taper' | 'post_race';

export type RunSessionType =
  | 'easy'
  | 'recovery'
  | 'long'
  | 'tempo'
  | 'intervals'
  | 'progressive'
  | 'hm_specific'
  | 'goal_pace'
  | 'test'
  | 'taper';

export type SessionType = RunSessionType | 'strength' | 'rest' | 'race';
export type PlanItemKind = 'run' | 'strength' | 'rest' | 'race';
export type Intensity = 'rest' | 'easy' | 'moderate' | 'hard';

export interface RunBlock {
  reps: number;
  workMin: number | null;
  workDistanceM: number | null;
  zone: PaceZone;
  paceSPerKm: Range | null;
  rpe: Range;
  recoveryMin: number;
  recoveryType: 'jog' | 'walk' | 'none';
}

export interface RunSessionSpec {
  type: RunSessionType;
  warmupMin: number;
  blocks: RunBlock[];
  cooldownMin: number;
  estDistanceM: number;
  estDurationMin: number;
  /** Overall pace guidance (easy portion for structured sessions). */
  paceSPerKm: Range | null;
  rpe: Range;
  purpose: Reason;
  /** How to shorten the session when needed. */
  shortening: Reason;
  adaptations: Reason[];
  intensityMinutes: { low: number; moderate: number; high: number };
}

export interface StrengthExercise {
  name: string;
  muscleGroup: MuscleGroup;
  sets: number;
  reps: Range;
  /** Reps in reserve. */
  rir: number;
  loadKg?: number | null;
  notes?: string;
}

export interface StrengthTemplate {
  key: string;
  title: string;
  muscleGroups: MuscleGroup[];
  /** Leg load of the full version of this session. */
  legsLoad: LegsLoad;
  preferredWeekday?: Weekday;
  durationMin: number;
  exercises: StrengthExercise[];
}

export interface StrengthSessionSpec {
  templateKey: string;
  muscleGroups: MuscleGroup[];
  legsLoad: LegsLoad;
  exercises: StrengthExercise[];
  estDurationMin: number;
}

export interface PlanItem {
  /** `${date}:${kind}` — at most one item of each kind per day. */
  id: string;
  date: LocalDate;
  weekday: Weekday;
  kind: PlanItemKind;
  sessionType: SessionType;
  title: string;
  durationMin: number;
  distanceM: number | null;
  intensity: Intensity;
  /** Demanding session: quality, test, long run or race. */
  isHard: boolean;
  legsLoad: LegsLoad;
  /** Assigned time slot inside the day's availability. `null` for rest and race. */
  window: TimeWindow | null;
  run: RunSessionSpec | null;
  strength: StrengthSessionSpec | null;
  phase: PlanPhase;
  reasons: Reason[];
  locked: boolean;
  optional: boolean;
  /** Suspended by a safety hold (e.g. the race under a red flag). Never presented as recommended. */
  blockedBySafety?: boolean;
}

export interface DayAvailability {
  /** Personal time windows. Empty = not available that day. */
  windows: TimeWindow[];
  gymOpen: boolean;
  /** Gym opening hours; when omitted and `gymOpen`, the gym is usable in all `windows`. */
  gymWindows?: TimeWindow[];
}

export type WeeklyAvailability = Record<Weekday, DayAvailability>;

export interface RaceGoal {
  raceDate: LocalDate;
  distanceM: number;
  targetTimeS?: number | null;
  name?: string;
}

export interface TrainingPreferences {
  longRunWeekday: Weekday;
  qualityWeekday?: Weekday;
  /** Running days per week: start at `min`, move to `max` only when tolerated. */
  runDaysPerWeek: Range;
  /** Gym sessions per week (e.g. 4–5). */
  gymSessionsPerWeek: Range;
  /** Ordered by priority. Defaults to `DEFAULT_STRENGTH_SPLIT`. */
  strengthSplit?: StrengthTemplate[];
  /** Weekly frequency targets per muscle group (e.g. chest: 2). */
  muscleFrequencyTargets?: Partial<Record<MuscleGroup, number>>;
  allowDoubles: boolean;
  /** Allow the generator to schedule max tests. Default true. */
  allowTests?: boolean;
}

/** User-confirmed period without running (SAFE-007: a gap is never assumed to be rest). */
export interface InactivityPeriod {
  from: LocalDate;
  to: LocalDate;
  /** Mean weekly distance of the known weeks before the break, if known. */
  preBreakWeeklyM?: number | null;
  preBreakLongestM?: number | null;
}

export interface PlanInput {
  /** Confirmed inactivity periods (HEUR-022 needs confirmation; unknown gaps only prompt). */
  confirmedInactivity?: InactivityPeriod[];
  startDate: LocalDate;
  createdAt: IsoInstant;
  timezone?: string;
  horizonDays?: number;
  goal: RaceGoal | null;
  availability: WeeklyAvailability;
  /** Date-specific availability (holidays, trips, closures). */
  availabilityOverrides?: Record<LocalDate, DayAvailability>;
  preferences: TrainingPreferences;
  load: LoadSummary;
  fitness?: FitnessProfile | null;
  checkIns?: CheckIn[];
  /** Locked items inside the horizon; preserved verbatim. */
  lockedItems?: PlanItem[];
  /** How the hard sessions went, from `assessSessions`. */
  outcomes?: SessionOutcome[];
  /** Start of this season, from `PlanSummary.anchor`: keeps the aim still while the volume grows. */
  anchor?: SeasonAnchor | null;
  /**
   * Days up to this date are already planned: they are passed in `lockedItems` as context
   * and nothing is added to them. Used to extend a rolling plan one day at a time.
   */
  keepUntil?: LocalDate | null;
  /** Items planned immediately before `startDate` (context for spacing and rest). */
  priorItems?: PlanItem[];
}

/** Volume at the start of a season for one race. */
export interface SeasonAnchor {
  weeklyM: number;
  setOn: LocalDate;
  raceDate: LocalDate;
  distanceM: number;
}

/**
 * - `done`: completed as planned with a normal effort; `borderline`: completed at the limit.
 * - `failed`: the work was too hard or the blocks did not come out; `cut_short`: stopped before the end.
 * - `paused_for_pain`: pain that day. `not_recorded`: the day passed without a run.
 * - `unknown`: there is a run, but nothing says how it went. It is neither a success nor a failure.
 */
export type SessionStatus = 'done' | 'borderline' | 'failed' | 'cut_short' | 'paused_for_pain' | 'not_recorded' | 'unknown';

export interface SessionOutcome {
  itemId: string;
  date: LocalDate;
  sessionType: SessionType;
  isKey: boolean;
  status: SessionStatus;
  /** Minutes above easy that were planned. */
  workMin: number;
  activityId: string | null;
  /** How the body took it. Not the same as having done it; missing = unknown, neither good nor bad. */
  assimilated?: Assimilation;
}

/** `no`: pain afterwards, the next key session not coming out, or several weak signs. `yes`: a good sign and no bad one. */
export type Assimilation = 'yes' | 'no' | 'unknown';

/** Pace of the race-pace sessions. The goal is never changed by it. */
export interface RacePaceInfo {
  goalPaceSPerKm: number | null;
  /** Pace that current form supports at the race distance. */
  formPaceSPerKm: number | null;
  workingPaceSPerKm: number | null;
  basis: 'goal' | 'form' | 'none';
  /** Time at the working pace (s). */
  workingTimeS: number | null;
  /** Last weeks: race pace proposed for the runner to decide. `null` before that or without evidence. */
  proposal: { paceSPerKm: number; timeS: number } | null;
}

export type SeasonFocus = 'goal_pace' | 'faster' | 'tempo' | 'test' | 'taper' | 'race';

/** One week of the outline from today to race day (HEUR-016). Computed, never stored as sessions. */
export interface SeasonWeek {
  index: number;
  startDate: LocalDate;
  endDate: LocalDate;
  phase: PlanPhase;
  /** Build weeks left after this one before the taper; `null` in the taper. */
  buildWeeksLeft: number | null;
  /** Lighter week: less volume and a shorter long run. */
  recoveryWeek: boolean;
  /** Target running volume of the week, race excluded (m). */
  targetWeeklyM: number;
  longRunM: number | null;
  /** Minutes at goal pace in the main session; `null` without a goal time. */
  goalPaceMin: number | null;
  /** Minutes near threshold in the main session of a capacity week. */
  thresholdMin: number | null;
  /** Distance of the test of this week (m). */
  testDistanceM: number | null;
  /** Minutes at goal pace inside the long run. */
  longRunGoalPaceMin: number;
  focus: SeasonFocus | null;
}

export interface SeasonCheckpoint {
  key: string;
  date: LocalDate;
  text: string;
}

export interface SeasonPlan {
  weeks: SeasonWeek[];
  taperDays: number;
  goalPaceSPerKm: number | null;
  racePace: RacePaceInfo;
  /** Volume and long run the plan aims at, and what safe progression reaches. */
  aimWeeklyM: number;
  aimLongRunM: number;
  peakWeeklyM: number;
  peakLongRunM: number;
  startWeeklyM: number;
  checkpoints: SeasonCheckpoint[];
  notes: Reason[];
}

export interface PlanWeekSummary {
  index: number;
  startDate: LocalDate;
  endDate: LocalDate;
  phase: PlanPhase;
  runDistanceM: number;
  runMinutes: number;
  runCount: number;
  strengthCount: number;
  hardCount: number;
  restDays: number;
  /** Shares of running time, 0..1. `null` when there is no running. */
  intensityShare: { low: number; moderate: number; high: number } | null;
  muscleGroupCounts: Partial<Record<MuscleGroup, number>>;
}

export interface PlanSummary {
  weeks: PlanWeekSummary[];
  daysToRace: number | null;
  runDaysPerWeek: number;
  /** Assimilated weekly volume the plan was built from (m). */
  baseWeeklyDistanceM: number;
  notes: Reason[];
  anchor?: SeasonAnchor | null;
}

export type PlanEvent =
  | { type: 'missed'; date: LocalDate; itemId: string; note?: string }
  | {
      type: 'extra';
      date: LocalDate;
      activity: {
        kind: ActivityKind;
        distanceM?: number | null;
        durationMin?: number | null;
        isHard?: boolean;
        effortKind?: EffortKind | null;
        legsLoad?: LegsLoad | null;
      };
      note?: string;
    }
  | { type: 'poor_recovery'; date: LocalDate; checkIn?: CheckIn; note?: string }
  | { type: 'availability_change'; date: LocalDate; availability: DayAvailability; note?: string };

export interface PlanVersion {
  id: string;
  version: number;
  parentId: string | null;
  createdAt: IsoInstant;
  engineVersion: string;
  rulesVersion: string;
  timezone: string;
  /** First planned (non-past) day of this version. */
  startDate: LocalDate;
  endDate: LocalDate;
  /**
   * Sorted by date. Replanned versions also carry the parent's items dated before
   * `startDate`, verbatim (the past is never rewritten).
   */
  items: PlanItem[];
  summary: PlanSummary;
  /** Safety messages (e.g. stop & seek professional advice). */
  advisories: Reason[];
  /** Events that produced this version from its parent. */
  events: PlanEvent[];
  reason: string;
  /** Written by the app: the pains its sessions were planned with, by date (1 mild, 2 stronger or unknown). */
  painBasis?: Record<LocalDate, 1 | 2>;
}

export interface PlanChange {
  type: 'added' | 'removed' | 'modified';
  date: LocalDate;
  itemId: string;
  before: PlanItem | null;
  after: PlanItem | null;
  /** Changed field names for `modified`. */
  fields: string[];
  why: Reason[];
}

export interface PlanDiff {
  fromVersionId: string;
  toVersionId: string;
  changes: PlanChange[];
  /** True when the diff contains changes to hard sessions, long runs, race or removals. */
  important: boolean;
  summary: string[];
}

export interface ReplanInput {
  previous: PlanVersion;
  events: PlanEvent[];
  /** Current inputs (updated load, check-ins, availability). `startDate` is ignored: `today` is used. */
  input: PlanInput;
  today: LocalDate;
  createdAt: IsoInstant;
  reason?: string;
}

export interface ReplanResult {
  version: PlanVersion;
  diff: PlanDiff;
  /** Input actually used (availability overrides and check-ins from events merged in). */
  effectiveInput: PlanInput;
  /** Ready-made context to validate `version` with `validatePlan`. */
  validationContext: ValidationContext;
}

export interface PlanHistory {
  versions: PlanVersion[];
  currentId: string;
  /** Ids undone, most recent last (enables redo). */
  undone: string[];
}

// ───────────────────────────── validator ─────────────────────────────

export interface ValidationContext {
  availability: WeeklyAvailability;
  availabilityOverrides?: Record<LocalDate, DayAvailability>;
  preferences?: TrainingPreferences;
  goal?: RaceGoal | null;
  load?: LoadSummary | null;
  checkIns?: CheckIn[];
  /** Items before this date are history and only checked for immutability. Defaults to `plan.startDate`. */
  today?: LocalDate;
  /** Parent version: enables locked-preserved and past-not-rewritten checks. */
  previous?: PlanVersion | null;
  /** Extra activities logged outside the plan (hard days count for spacing). */
  externalHardDates?: LocalDate[];
}

export interface Violation {
  ruleId: string;
  severity: Severity;
  category: 'safety' | 'heuristic' | 'preference';
  date: LocalDate | null;
  itemIds: string[];
  message: string;
  explanation: string;
}

export interface ValidationResult {
  /** True when there are no `error` violations. */
  ok: boolean;
  violations: Violation[];
  errors: Violation[];
  warnings: Violation[];
  infos: Violation[];
  /**
   * Locked items that violate a safety constraint or sit under a safety hold. They are
   * never changed automatically and can never be "accepted": edit, move or unlock them.
   */
  blockedBySafety: string[];
  rulesVersion: string;
}

// ───────────────────────────── rules config ─────────────────────────────

export interface RuleDescriptor {
  id: string;
  category: 'safety' | 'heuristic' | 'preference';
  title: string;
  /** Short evidence/assumption note. Never a clinical claim. */
  basis: string;
}

export interface RulesConfig {
  version: string;
  timezone: string;
  fitness: {
    plausibility: {
      minRunPaceSPerKm: number;
      maxRunPaceSPerKm: number;
      minHrBpm: number;
      maxHrBpm: number;
      /** paused/elapsed above this is flagged. */
      longPauseRatio: number;
    };
    classification: {
      trailGainMPerKm: number;
      hikeTrailGainMPerKm: number;
      /** RPE (lower bound) at/above which a session is hard. */
      hardRpeMin: number;
      /** RPE (lower bound) at/above which an undeclared session may be a max test. */
      testRpeMin: number;
      /** pace ≤ threshold × this → quality. */
      qualityPaceFactorMax: number;
      /** pace ≥ threshold × this → easy. */
      easyPaceFactorMin: number;
      /** avgHr / observed HRmax ≥ this → quality evidence. Observed max, not true max. */
      qualityHrFractionMin: number;
      easyHrFractionMax: number;
      /** §1.4 classifier: duration from which a run is a long run. */
      longRunMinMin: number;
      longRunShareOfLongest: number;
      /** Ambiguity is material only for activities this recent. */
      materialWindowDays: number;
      confirmBelowConfidence: number;
      /** Fast work inside a run: stretches of at least `minBoutS`, this much faster than the rest of it. */
      work: { minBoutS: number; minContrast: number; hardS: number; mixedS: number; minRestShare: number; minBlocksShare: number; minDistanceShare: number; averageMargin: number; jogRpe: number };
    };
    zones: {
      /** Threshold pace ≈ pace of the Riegel-equivalent effort of this duration. */
      thresholdEffortSeconds: number;
      /** Multipliers on threshold pace (s/km). */
      easyFactor: Range;
      steadyFactor: Range;
      thresholdFactor: Range;
      /** Multipliers on Riegel-equivalent 5K pace. */
      intervalFactor: Range;
      /** Multipliers on Riegel-equivalent half-marathon pace. */
      hmFactor: Range;
      rpe: Record<PaceZone, Range>;
    };
  };
  prediction: {
    riegelK: number;
    /** HEUR-004 exponent sensitivity: kLow ≤ riegelK ≤ kHigh. */
    kLow: number;
    kHigh: number;
    /** Allowed range for any Riegel exponent. */
    kRange: Range;
    maxAgeDays: number;
    /** A mark older than `maxAgeDays` still counts this long for someone who keeps running. */
    keepDays: number;
    /** Days without a run after which the runner no longer keeps running. */
    keepWhileRunningDays: number;
    recencyHalfLifeDays: number;
    minSourceDistanceM: number;
    /** Extrapolation limit (ratio between target and source distance). */
    maxDistanceRatio: number;
    /** With nothing recorded for this long, what came before no longer describes the runner. */
    restartGapDays: number;
    /** A real mark at the target distance rules alone for this many days. */
    measuredDays: number;
    /** A new mark up to `fullDropPct` worse counts in full; beyond it, `firstShare` until confirmed. */
    mark: { fullDropPct: number; firstShare: number };
    /** Undeclared hard runs: they show what the runner can do at least. */
    training: { clusterPct: number; windowDays: number; floorK: number; shortStopPct: number; /** Hard runs on different days, over at least `agreeSpanDays`, that must agree before form goes up without a mark. */ agreeRuns: number; agreeSpanDays: number; /** Days after the first evidence in which the first reading still takes shape, whatever order the runs came in. */ startDays: number };
    /** Confirmed days without running beyond `freeDays`. */
    break: { freeDays: number; pctPerDay: number; maxPct: number };
    /** Comparable easy runs that cost more heartbeats per kilometre. */
    comparable: { runs: number; windowDays: number; minSpanDays: number; baselineDays: number; slowerPct: number;
      /** Share of the usual heart rate a run must reach to be comparable. */
      sameHrShare: number; maxPct: number; minMinutes: number; maxGainMPerKm: number };
    /** Old evidence widens the slow end of the range; it never moves the value. */
    stale: { freeDays: number; pctPer14Days: number; maxPct: number };
    range: { fastPct: number; slowPct: number; measuredPct: number };
    qualityWeights: Record<EffortKind, number>;
    /** Stated day-to-day variability applied to scenario bounds (assumption, not probability). */
    dayToDayVariationPct: number;
    /** |ln(D2/D1)| tolerance to call a mark "measured" at the target distance. */
    measuredDistanceTolerancePct: number;
    confidence: {
      highMaxAgeDays: number;
      highMaxRatio: number;
      highWeeksWithData: number;
      /** Percent of target distance. */
      /** Percent of target distance. */
      highLongRunPct: number;
      mediumMaxAgeDays: number;
      mediumWeeksWithData: number;
    };
    intermediateDistancesM: number[];
  };
  load: {
    hardRpeMin: number;
    /** SAFE-002. Alert from an observational 2025 cohort; not a universal threshold. */
    sessionSpike: { windowDays: number; thresholdPct: number; bandUpperPct: [number, number]; staleRefDays: number };
    /** Session cap used by the planner when there is no run in the window (no baseline). */
    starterMaxSessionM: number;
    checkInLookbackDays: number;
    /** SAFE-001 */
    pain: {
      redFlagSymptoms: RedFlagSymptom[];
      acutePainNrs: number;
      stopReviewHours: number;
      returnTestRunMin: number;
      returnMaxPainNrs: number;
      returnPainFreeRuns: number;
      persistentDays: number;
      persistentSessions: number;
      emergencyNumber: string;
    };
    /** SAFE-008 */
    illness: { illnessSymptomFreeHours: number; illnessReturnDays: number; illnessReturnDurationPct: number; hotTempC: number };
    /** SAFE-007 */
    data: { minCoverage: number; gapDays: number };
    poorRecoveryFatigueMin: number;
    poorRecoveryLegFatigueMin: number;
    poorRecoverySleepHoursMax: number;
    poorRecoveryNoHardDays: number;
    cautionVolumeFactor: number;
  };
  training: {
    horizonDays: number;
    /** A rolling plan is extended, a whole week at a time, when fewer days than this are left. */
    extendBelowDays: number;
    /** HEUR-014 soft weekly growth target (not a cap). */
    weeklyGrowthTargetPct: number;
    /** HEUR-014: one weekly step is never longer than this. */
    maxWeeklyStepM: number;
    /** Starting volume: at most this times the mean of the known weeks. */
    startMeanFactor: number;
    /** HEUR-018: any seven days, done plus planned, against the four windows before. */
    rolling: { maxPct: number; minStepM: number; compareWindows: number; longKeepShare: number; keyKeepShare: number; /** Minutes of the shortest run a very small week may be split into. */ splitMinutes: number };
    /** HEUR-019: shortest easy run worth a day, once the week has this volume. */
    easy: { minMinutes: number; minMinutesFromWeeklyM: number };
    /** HEUR-021: what follows a key session that did not go well. */
    outcomes: {
      lookbackDays: number;
      cutShortShare: number;
      borderlineRpe: number; /** Up to here a planned hard session feels like a jog. */ easyRpe: number;
      failedRpe: number;
      reduceFactor: number;
      /** Least work of a key session; a reduction never goes below it: there it is an easy run or the same again. */
      minKeyMin: number;
      maxStepMin: number;
      maxStepPct: number;
      easeDays: number;
      easeVolumeFactor: number;
      easeKeyFactor: number;
      /** How the body took a key session: days its answers count, weak signs needed for a "no", and days without volume steps after it. */
      response: { days: number; weakSigns: number; easyRunDays: number; easyRpeHigh: number; goodMood: number; baselineDays: number; baselineRuns: number; holdDays: number };
    };
    /** HEUR-022 (percent) */
    return: { disruptionDays: number; /** Days off up to which `returnWeekPct` applies in full; after longer breaks it shrinks in proportion. */ fullShareDays: number; /** HEUR-022: the long run takes `longRunMaxShare` of the week while under `regainShare` of the week before the break, for `regainDays` at most. */ regainShare: number; regainDays: number; /** Days to look back for a break. */ lookbackDays: number; returnWeekPct: number; noQualityDays: number; minKnownWeeks: number; sparseStartRunsPerWeek: number; sparseStartRunMin: number };
    /** SAFE-004 (end → start hours) */
    spacing: { minHoursBetweenHard: number; minHoursAfterHighIntensity: number };
    /** HEUR-015 planning ceiling from completed runs (percent). */
    longRun: { stepPct: number };
    starterWeeklyM: number;
    minRunM: number;
    minRunMinutes: number;
    maxLongRunMinutes: number;
    longRunShare: { threeRuns: number; fourRuns: number };
    /** Upper limit of the long run as a share of the planned week; more in the specific phase. */
    longRunMaxShare: number;
    longRunMaxShareSpecific: number;
    /** Warm-up and cool-down used when the usual ones do not fit the day or the week. */
    /** Part of the long run kept, at least, to leave room for one easy run in a test week. */
    testWeekLongKeep: number;
    shortWarmup: { warmupMin: number; cooldownMin: number };
    /** With more than three runs, an easy run shorter than this is dropped. */
    usefulEasyM: number;
    /** HEUR-016: outline backwards from race day. */
    season: {
      /** Volume and long run to aim at, by race distance (first row whose `upToM` covers it). */
      /** Useful running minutes a week; the long run is a share of the race time, within limits. */
      aims: Array<{ upToM: number; weeklyMin: number }>;
      /** With more volume than the useful one, the aim is this times the starting volume. */
      overAnchorFactor: number;
      /** Share of the run-day windows the aim may fill. */
      windowShare: number;
      longRun: { raceTimeFactor: number; minMin: number; maxMin: number; maxDistanceShare: number };
      /** From this distance on: capacity, test, race-specific work and taper (strategy D). */
      blocksFromM: number;
      test: { weekStartsDaysBefore: number; retryDays: number; distanceM: number; maxMinutes: number; minGapDays: number };
      /** Minutes near threshold: share of the weekly running time, within limits. */
      threshold: { shareOfWeek: number; startMin: number; maxMin: number };
      /** Part of its dose the key session keeps when the long run needs the room (HEUR-016). */
      keyFloorShare: { build: number; specific: number };
      /** Pain in this many days halves the volume steps and makes the first key session a short one (see `painBrake`). */
      afterPainDays: number;
      /** Pain at the same site this many days before makes it a recurring one. */
      painRecurrenceDays: number;
      /** Every this many build weeks, counted back from the taper, one is lighter. */
      recoveryEvery: number; /** Share of the starter week from which it counts as done. */ starterReachedShare: number;
      recoveryVolumeFactor: number;
      recoveryLongFactor: number;
      minBuildWeeksForRecovery: number;
    };
    /** HEUR-017: work at goal pace. */
    goalPace: {
      startMin: number;
      /** Peak minutes at goal pace = this share of the goal time, within the limits below. */
      peakShareOfGoalTime: number;
      peakMinMin: number;
      peakMaxMin: number;
      /** The dose grows over this many build weeks before the taper. */
      rampWeeks: number;
      /** A goal up to this much faster than current form is trained as it is; beyond it, current form sets the pace. */
      reachablePct: number;
      /** The race pace is proposed this many days before the race. */
      proposalDays: number;
      recoveryFactor: number;
      paceTolerancePct: number;
      /** Longest repetition and total by race pace ÷ threshold pace; straight lines between points. */
      repLimits: Array<{ ratio: number; maxRepMin: number; maxTotalMin: number }>;
      /** Ratio assumed while the threshold is not known. */
      unknownRatio: number;
      /** Minutes at goal pace in the first taper week and in race week. */
      taperMin: { early: number; final: number };
      /** HEUR-012: share of the long run at goal pace in the last build weeks. */
      longRunShare: number;
    };
    easyVsLongMaxShare: number;
    fallbackEasyPaceSPerKm: number;
    /** Zone pace ÷ easy pace, used only when no fitness profile exists. */
    fallbackPaceRatios: Record<PaceZone, number>;
    phases: { taperMinDays: number; taperMaxDays: number; specificDays: number; aerobicDays: number };
    taper: {
      /** Weekly volume (m) at/above which the taper uses `taperMaxDays`. */
      longTaperWeeklyM: number;
      midTaperWeeklyM: number;
      earlyFactor: number;
      /** Days 14 to 8 before the race hold at most this share of the seven before them. */
      firstWeekMaxShare: number; /** Most the last two weeks together may hold, against the two before them. */ lastTwoWeeksMaxShare: number;
      finalWeekFactor: number;
      longRunShareOfLongest: number;
    };
    postRace: { restDays: number; volumeFactor: number };
    quality: {
      perWeek: number;
      minWeeklyM: number;
      minRunsIn28d: number;
      /** Max share of weekly running minutes above low intensity. */
      maxNonLowShare: number;
    };
    /** Target share by time, a configurable hypothesis, not an exact quota. */
    intensityTarget: { low: number; moderate: number; high: number };
    tests: {
      intervalDays: number;
      distanceM: number;
      recoveryDays: number;
      /** SAFE-009: everything a max test needs. */
      gate: { painFreeDays: number; painFreeRuns: number; runsIn7Days: number; daysBetweenAllOut: number; allOutRpeMin: number; askPainWithinDays: number };
    };
    runDays: { toleranceRunsIn28dPerDay: number };
    strength: {
      defaultMinutes: number;
      minMinutes: number;
      maxDoublesPerWeek: number;
      noStrengthDaysBeforeRace: number;
      /** HEUR-020 strengthStopDays */
      noLegsDaysBeforeRace: number;
      /** SAFE-005 (end → start hours) */
      keyAfterHeavyLegsHours: number;
      /** HEUR-040 */
      legMinRir: number;
      controlledLegRir: number;
      /** HEUR-041 */
      sameDayMinGapHours: number;
    };
    raceWeek: { noHardDaysBeforeRace: number; restDaysBeforeRace: number; noTestDaysBeforeRace: number };
  };
  validator: {
    /** HEUR-014: informational note above this growth vs recent weekly mean. Not a cap. */
    weeklyNotePct: number;
    /** HEUR-010 minLowPct as a share. */
    intensityLowShareMin: number;
    /** SAFE-006 */
    maxWeeklyVolumeVsPlanned: number;
    distanceToleranceM: number;
    maxQualityPerWeek: number;
  };
  rules: RuleDescriptor[];
}
