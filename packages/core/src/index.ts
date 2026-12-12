/**
 * @stride/core — deterministic engines for Stride v2.
 * Pure TypeScript, no runtime dependencies, no I/O, no clock access:
 * "now" is always an explicit input.
 */
export * from './types';
export { ENGINE_VERSION, RULES_VERSION, SAME_PLAN_VERSIONS } from './version';
export { DEFAULT_RULES, RULE_IDS, mergeRules, validateRules } from './rules';
export type { DeepPartial } from './rules';

// dates (Europe/Madrid by default, DST-safe)
export {
  DEFAULT_TIMEZONE,
  WEEKDAYS,
  isLocalDate,
  toLocalDate,
  addDays,
  diffDays,
  weekdayOf,
  compareDates,
  maxDate,
  minDate,
  dateRange,
  tzOffsetMinutes,
  startOfLocalDay,
  localDayLengthHours,
  localDateTimeToInstant,
  daysUntil,
} from './dates';

// units
export {
  HALF_MARATHON_M,
  MARATHON_M,
  METERS_PER_KM,
  METERS_PER_MILE,
  parseDuration,
  formatDuration,
  parsePace,
  formatPace,
  toMeters,
  fromMeters,
  formatDistance,
  paceToSpeed,
  speedToPace,
  paceFrom,
  timeFromPace,
  roundTo,
  pauseStats,
  paceOn,
  rpeMid,
  rpeMin,
  rpeMax,
  normalizeRpe,
} from './units';

// fitness
export {
  normalizeActivity,
  normalizeActivities,
  classifyActivity,
  classifyActivities,
  deriveFitnessProfile,
  dedupeActivities,
  markFatiguedEfforts,
} from './fitness';

// prediction
export {
  riegel,
  riegelRequiredTime,
  riegelOrNull,
  predict,
  createPredictionSnapshot,
  backtest,
} from './prediction';

// load / recovery
export { computeLoad, evaluateRecovery, openPainEpisodes, checkSessionSpike, sessionDistanceCap, metricCoverage } from './load';

// training
export {
  SESSION_LIBRARY,
  DEFAULT_STRENGTH_SPLIT,
  DEFAULT_AVAILABILITY,
  DEFAULT_PREFERENCES,
  buildRunSession,
} from './library';
export type { RunSessionTemplate, BuildRunSessionOptions } from './library';
export { buildSeason, goalPaceDose, goalPaceRange, goalPaceSPerKm } from './season';
export { generatePlan, planSeason, phaseForDate, taperDaysFor, availabilityFor, strengthWindows } from './training';
export {
  replan,
  diffPlans,
  createHistory,
  appendVersion,
  undo,
  redo,
  currentVersion,
} from './versions';

// validator (independent of the generator)
export { validatePlan } from './validator';

// misc
export { stableStringify, hashString } from './hash';

// splits and work blocks of a recorded run (display only, own version)
export { SPLITS_VERSION, SPLIT_RULES, analyzeRun, evaluateWorkBlocks } from './splits';
export type { RunStreams, KmSplit, RunSection, HrDrift, RunDetail, DoneBlock, WorkBlocksResult } from './splits';
