import type { RuleDescriptor, RulesConfig } from './types';
import { DEFAULT_TIMEZONE } from './dates';
import { RULES_VERSION } from './version';

export type DeepPartial<T> = T extends Array<infer U>
  ? Array<U>
  : T extends object
    ? { [K in keyof T]?: DeepPartial<T[K]> }
    : T;

/**
 * Stable rule identifiers, aligned with `docs/training-rules.md` (rules v0.3.0).
 * SAFE = safety, HEUR = configurable heuristic, PREF = user preference.
 * Ids ≥ 100 are engine-local rules not (yet) in the catalog.
 */
export const RULE_IDS = {
  // SAFE-001 Pain / red-flag stop rule
  redFlagStop: 'SAFE-001',
  painNoHard: 'SAFE-001',
  // SAFE-002 Session-distance spike alert
  sessionSpike: 'SAFE-002',
  // SAFE-003 ACWR is not used as an injury predictor
  noAcwr: 'SAFE-003',
  // SAFE-004 No consecutive hard days; spacing after high intensity
  noConsecutiveHard: 'SAFE-004',
  recoveryAfterTest: 'SAFE-004',
  // SAFE-005 No max test or key quality right after heavy legs
  noTestAfterLegs: 'SAFE-005',
  heavyLegsBeforeHard: 'SAFE-005',
  // SAFE-006 No massive compensation of missed sessions
  noCompensation: 'SAFE-006',
  // SAFE-007 Missing data ≠ rest; coverage per metric
  missingData: 'SAFE-007',
  // SAFE-008 Illness, heat illness and overdrinking
  illnessHold: 'SAFE-008',
  // SAFE-009 A max test only for a runner who is ready
  testGate: 'SAFE-009',
  // engine-local safety
  availability: 'SAFE-101',
  raceWeekPriority: 'SAFE-102',
  // prediction
  riegel: 'HEUR-001',
  predictionSource: 'HEUR-002',
  predictionConfidence: 'HEUR-003',
  predictionScenarios: 'HEUR-004',
  // training structure
  intensityDistribution: 'HEUR-010',
  oneQualityPerWeek: 'HEUR-011',
  longRunEasy: 'HEUR-012',
  realRestDay: 'HEUR-013',
  weeklyIncrement: 'HEUR-014',
  longRunCeiling: 'HEUR-015',
  season: 'HEUR-016',
  goalPace: 'HEUR-017',
  rollingLoad: 'HEUR-018',
  minEasyRun: 'HEUR-019',
  sessionOutcome: 'HEUR-021',
  taper: 'HEUR-020',
  rebaseline: 'HEUR-022',
  // load and recovery
  sessionRpe: 'HEUR-030',
  subjectiveTrends: 'HEUR-031',
  strengthDosing: 'HEUR-040',
  sameDayOrdering: 'HEUR-041',
  // engine-local heuristics
  classification: 'HEUR-101',
  paceRanges: 'HEUR-102',
  phases: 'HEUR-103',
  // preferences
  weeklyTemplate: 'PREF-001',
  longRunWeekday: 'PREF-001',
  gymSessions: 'PREF-001',
  muscleFrequency: 'PREF-001',
  runDays: 'PREF-001',
  lockedPreserved: 'PREF-002',
  pastImmutable: 'PREF-002',
  volumeOrientation: 'PREF-020',
} as const;

const RULE_LIST: RuleDescriptor[] = [
  { id: 'SAFE-001', category: 'safety', title: 'Pain / red-flag stop rule', basis: 'Prudence (D) + research definition of persistence (B). Not a diagnosis or validated triage.' },
  { id: 'SAFE-002', category: 'safety', title: 'Session-distance spike alert (>10 % vs longest run in last 30 days)', basis: 'Single large observational cohort (B). Alert, not a prohibition; not universal.' },
  { id: 'SAFE-003', category: 'safety', title: 'ACWR is not used as an injury predictor', basis: 'Governance: 7/28-day figures are descriptive trends only.' },
  { id: 'SAFE-004', category: 'safety', title: 'No consecutive hard days; spacing after high intensity', basis: 'Recovery-time studies and practice (C).' },
  { id: 'SAFE-005', category: 'safety', title: 'No max test or key quality right after heavy legs', basis: 'Narrative review and acute studies (C).' },
  { id: 'SAFE-006', category: 'safety', title: 'No massive compensation of missed sessions', basis: 'Indirect (B) / practice (D).' },
  { id: 'SAFE-007', category: 'safety', title: 'Missing-data handling (null, never 0; no penalty for skipped check-ins)', basis: 'Data-integrity design (D).' },
  { id: 'SAFE-008', category: 'safety', title: 'Illness, heat illness and overdrinking: stop and return', basis: 'Consensus recognition principles (B/A−); return parameters are product defaults (D).' },
  { id: 'SAFE-101', category: 'safety', title: 'Sessions respect availability windows, gym closures and durations (engine-local)', basis: 'Calendar feasibility.' },
  { id: 'SAFE-102', category: 'safety', title: 'Race-week priority: nothing else on race day, no hard sessions or strength right before it (engine-local)', basis: 'Taper practice; complements HEUR-020.' },
  { id: 'HEUR-001', category: 'heuristic', title: 'Riegel baseline prediction, k = 1.07 configurable', basis: 'Well calibrated up to half marathon (B); low-volume recreational runners lose more pace with distance (k about 1.10 in the Vickers open data).' },
  { id: 'HEUR-002', category: 'heuristic', title: 'One form estimate for paces and prediction; it worsens only on real evidence', basis: 'Calibration ≤ HM (B); detraining after breaks (B/C); limits and shares are design choices (D).' },
  { id: 'HEUR-003', category: 'heuristic', title: 'Prediction confidence = data-coverage criteria (not probability)', basis: 'Design (D).' },
  { id: 'HEUR-004', category: 'heuristic', title: 'Prediction scenarios without probabilities', basis: 'k 1.05–1.10 across populations (C/D), with a minimum margin either side.' },
  { id: 'HEUR-010', category: 'heuristic', title: '~80/15/5 pyramidal intensity distribution by time (hypothesis); ≥70 % low floor note', basis: 'Low intensity predominant (B); exact split weak.' },
  { id: 'HEUR-011', category: 'heuristic', title: 'One main quality session per week by default', basis: 'Practice (C/D).' },
  { id: 'HEUR-012', category: 'heuristic', title: 'Long run is easy by default', basis: 'Practice (C/D).' },
  { id: 'HEUR-013', category: 'heuristic', title: 'Real rest; never delay rest to force a test', basis: 'Practice (C/D).' },
  { id: 'HEUR-014', category: 'heuristic', title: 'Weekly volume change note (no universal 10 % rule)', basis: '10 %-rule RCT null (B); 30 % note (C).' },
  { id: 'HEUR-015', category: 'heuristic', title: 'Long-run progression step: planning ceiling from completed runs', basis: 'Product scheduling choice inspired by the cohort reference category (D).' },
  { id: 'HEUR-016', category: 'heuristic', title: 'Season outline backwards from race day: volume, long run and lighter weeks', basis: 'Volume and long run associated with HM time (B, observational); weekly numbers and lighter weeks are product defaults (D).' },
  { id: 'HEUR-017', category: 'heuristic', title: 'Progressive work at race pace: the goal when form supports it, current form otherwise', basis: 'Coaching practice (D). No trial in research/ tests a goal-pace dose for the half marathon.' },
  { id: 'HEUR-018', category: 'heuristic', title: 'No seven days in a row above +20 % or +1.5 km over the best of the four windows before', basis: 'Large sudden increases go with more injuries in some cohorts (B/C, not consistent); the exact cap is a product default (D).' },
  { id: 'HEUR-019', category: 'heuristic', title: 'Easy runs of 25 minutes or more once there is enough weekly volume', basis: 'Coaching practice (D).' },
  { id: 'HEUR-021', category: 'heuristic', title: 'The next key session follows how the last one went', basis: 'Autoregulation practice (C/D).' },
  { id: 'HEUR-020', category: 'heuristic', title: 'Taper 10–14 days (allowed 7–21)', basis: 'Meta-analyses (A).' },
  { id: 'HEUR-022', category: 'heuristic', title: 'Re-baseline after disruption of 7 days or more', basis: 'Detraining evidence (B/C); return percentages are D.' },
  { id: 'HEUR-030', category: 'heuristic', title: 'Session-RPE internal load (duration × RPE, only when RPE present)', basis: 'B.' },
  { id: 'HEUR-031', category: 'heuristic', title: 'Subjective trends, never diagnoses', basis: 'A−/C.' },
  { id: 'HEUR-040', category: 'heuristic', title: 'Strength dosing for runners (no routine failure on legs; no injury-prevention claim)', basis: 'A/B.' },
  { id: 'HEUR-041', category: 'heuristic', title: 'Same-day run and strength ordering (run first)', basis: 'A/C.' },
  { id: 'HEUR-101', category: 'heuristic', title: 'Activity classification thresholds (pace vs threshold, HR vs observed max, RPE) (engine-local)', basis: 'Heuristic; asks the user only when material.' },
  { id: 'HEUR-102', category: 'heuristic', title: 'Revisable pace/RPE ranges from best recent efforts (engine-local)', basis: 'No age-formula HR zones; observed HRmax is not true HRmax.' },
  { id: 'HEUR-103', category: 'heuristic', title: 'Phases computed backwards from race date (engine-local)', basis: 'Periodisation practice.' },
  { id: 'PREF-001', category: 'preference', title: 'Weekly template (long-run day, quality day, strength split, running days)', basis: 'User preference.' },
  { id: 'PREF-002', category: 'preference', title: 'Locked sessions and change acceptance; the past is never rewritten', basis: 'UX governance.' },
  { id: 'PREF-020', category: 'preference', title: 'Eventual weekly volume orientation range (never forces a spike)', basis: 'Anchor only (C).' },
];

/** Default rule parameters, v0.3.0. Everything here is configurable; none of it is clinically validated. */
export const DEFAULT_RULES: RulesConfig = {
  version: RULES_VERSION,
  timezone: DEFAULT_TIMEZONE,
  fitness: {
    plausibility: {
      minRunPaceSPerKm: 150,
      maxRunPaceSPerKm: 900,
      minHrBpm: 30,
      maxHrBpm: 230,
      longPauseRatio: 0.2,
    },
    classification: {
      trailGainMPerKm: 40,
      hikeTrailGainMPerKm: 60,
      hardRpeMin: 7,
      testRpeMin: 9,
      qualityPaceFactorMax: 1.06,
      easyPaceFactorMin: 1.16,
      qualityHrFractionMin: 0.88,
      easyHrFractionMax: 0.8,
      longRunMinMin: 75,
      longRunShareOfLongest: 0.9,
      materialWindowDays: 28,
      confirmBelowConfidence: 0.6,
      work: { minBoutS: 60, minContrast: 0.07, hardS: 480, mixedS: 120, minRestShare: 0.1, minBlocksShare: 0.5, minDistanceShare: 0.8, averageMargin: 0.02, jogRpe: 3 },
    },
    zones: {
      thresholdEffortSeconds: 3600,
      easyFactor: { min: 1.16, max: 1.29 },
      steadyFactor: { min: 1.08, max: 1.16 },
      thresholdFactor: { min: 0.98, max: 1.04 },
      intervalFactor: { min: 0.97, max: 1.02 },
      hmFactor: { min: 0.99, max: 1.03 },
      rpe: {
        easy: { min: 2, max: 4 },
        steady: { min: 5, max: 6 },
        threshold: { min: 6, max: 7 },
        hm: { min: 6, max: 7 },
        interval: { min: 8, max: 9 },
        test: { min: 9, max: 10 },
        goal: { min: 6, max: 8 },
      },
    },
  },
  prediction: {
    riegelK: 1.07,
    kLow: 1.05,
    kHigh: 1.1,
    kRange: { min: 1.01, max: 1.15 },
    maxAgeDays: 120,
    keepDays: 365,
    keepWhileRunningDays: 28,
    recencyHalfLifeDays: 42,
    minSourceDistanceM: 3000,
    maxDistanceRatio: 4.5,
    restartGapDays: 90,
    measuredDays: 60,
    mark: { fullDropPct: 2, firstShare: 0.5 },
    training: { clusterPct: 5, windowDays: 42, floorK: 1.1, shortStopPct: 3, agreeRuns: 3, agreeSpanDays: 7, startDays: 14 },
    break: { freeDays: 10, pctPerDay: 0.15, maxPct: 6 },
    comparable: { runs: 3, windowDays: 21, minSpanDays: 7, baselineDays: 63, slowerPct: 4, sameHrShare: 0.98, maxPct: 2, minMinutes: 20, maxGainMPerKm: 15 },
    stale: { freeDays: 28, pctPer14Days: 0.75, maxPct: 5 },
    range: { fastPct: 2.5, slowPct: 5, measuredPct: 2 },
    qualityWeights: { max_test: 1, controlled: 0.6, estimate: 0.3 },
    dayToDayVariationPct: 0,
    measuredDistanceTolerancePct: 0.02,
    confidence: {
      highMaxAgeDays: 60,
      highMaxRatio: 2.2,
      highWeeksWithData: 6,
      highLongRunPct: 75,
      mediumMaxAgeDays: 120,
      mediumWeeksWithData: 4,
    },
    intermediateDistancesM: [5000, 10000],
  },
  load: {
    hardRpeMin: 7,
    sessionSpike: { windowDays: 30, thresholdPct: 10, bandUpperPct: [30, 100], staleRefDays: 21 },
    starterMaxSessionM: 5000,
    checkInLookbackDays: 7,
    pain: {
      redFlagSymptoms: ['chest_pain', 'fainting', 'collapse', 'confusion', 'seizure', 'unusual_breathlessness', 'palpitations', 'dizziness'],
      acutePainNrs: 4,
      stopReviewHours: 48,
      returnTestRunMin: 20,
      returnMaxPainNrs: 2,
      returnPainFreeRuns: 3,
      persistentDays: 5,
      persistentSessions: 3,
      emergencyNumber: '112',
    },
    illness: { illnessSymptomFreeHours: 24, illnessReturnDays: 3, illnessReturnDurationPct: 50, hotTempC: 25 },
    data: { minCoverage: 0.5, gapDays: 7 },
    poorRecoveryFatigueMin: 4,
    poorRecoveryLegFatigueMin: 4,
    poorRecoverySleepHoursMax: 5,
    poorRecoveryNoHardDays: 2,
    cautionVolumeFactor: 0.8,
  },
  training: {
    horizonDays: 14,
    extendBelowDays: 8,
    weeklyGrowthTargetPct: 0.1,
    maxWeeklyStepM: 3000,
    startMeanFactor: 1.25,
    rolling: { maxPct: 20, minStepM: 1500, compareWindows: 4, longKeepShare: 0.75, keyKeepShare: 0.5, splitMinutes: 10 },
    easy: { minMinutes: 25, minMinutesFromWeeklyM: 15000 },
    outcomes: { lookbackDays: 28, cutShortShare: 0.8, borderlineRpe: 9, easyRpe: 3, failedRpe: 10, reduceFactor: 0.8, minKeyMin: 12, maxStepMin: 8, maxStepPct: 25, easeDays: 7, easeVolumeFactor: 0.75, easeKeyFactor: 0.6, response: { days: 3, weakSigns: 2, easyRunDays: 5, easyRpeHigh: 6, goodMood: 4, baselineDays: 42, baselineRuns: 3, holdDays: 7 } },
    return: { disruptionDays: 7, fullShareDays: 14, regainShare: 0.8, regainDays: 84, lookbackDays: 180, returnWeekPct: 70, noQualityDays: 7, minKnownWeeks: 2, sparseStartRunsPerWeek: 3, sparseStartRunMin: 30 },
    spacing: { minHoursBetweenHard: 36, minHoursAfterHighIntensity: 48 },
    longRun: { stepPct: 10 },
    starterWeeklyM: 9000,
    minRunM: 2000,
    minRunMinutes: 15,
    maxLongRunMinutes: 150,
    longRunShare: { threeRuns: 0.4, fourRuns: 0.34 },
    longRunMaxShare: 0.5,
    longRunMaxShareSpecific: 0.55,
    shortWarmup: { warmupMin: 10, cooldownMin: 5 },
    usefulEasyM: 3500,
    testWeekLongKeep: 0.92,
    season: {
      aims: [
        { upToM: 7500, weeklyMin: 160 },
        { upToM: 15000, weeklyMin: 190 },
        { upToM: 25000, weeklyMin: 215 },
        { upToM: 1e9, weeklyMin: 270 },
      ],
      overAnchorFactor: 1.1,
      windowShare: 0.9,
      longRun: { raceTimeFactor: 1.15, minMin: 75, maxMin: 150, maxDistanceShare: 0.9 },
      blocksFromM: 15000,
      test: { weekStartsDaysBefore: 35, retryDays: 28, distanceM: 10000, maxMinutes: 60, minGapDays: 21 },
      threshold: { shareOfWeek: 0.155, startMin: 16, maxMin: 32 },
      keyFloorShare: { build: 0.5, specific: 0.85 },
      afterPainDays: 21,
      painRecurrenceDays: 28,
      recoveryEvery: 4,
      starterReachedShare: 0.9,
      recoveryVolumeFactor: 0.8,
      recoveryLongFactor: 0.75,
      minBuildWeeksForRecovery: 5,
    },
    goalPace: {
      startMin: 10,
      peakShareOfGoalTime: 0.44,
      peakMinMin: 12,
      peakMaxMin: 45,
      rampWeeks: 9,
      reachablePct: 2.5,
      proposalDays: 20,
      recoveryFactor: 0.6,
      taperMin: { early: 24, final: 12 },
      paceTolerancePct: 1,
      repLimits: [
        { ratio: 0.85, maxRepMin: 0, maxTotalMin: 0 },
        { ratio: 0.91, maxRepMin: 2, maxTotalMin: 8 },
        { ratio: 0.96, maxRepMin: 5, maxTotalMin: 18 },
        { ratio: 1, maxRepMin: 10, maxTotalMin: 32 },
        { ratio: 1.03, maxRepMin: 15, maxTotalMin: 45 },
      ],
      unknownRatio: 0.96,
      longRunShare: 0,
    },
    easyVsLongMaxShare: 0.8,
    fallbackEasyPaceSPerKm: 400,
    fallbackPaceRatios: { easy: 1, steady: 0.88, hm: 0.82, threshold: 0.79, interval: 0.73, test: 0.72, goal: 0.82 },
    phases: { taperMinDays: 10, taperMaxDays: 14, specificDays: 28, aerobicDays: 35 },
    taper: {
      longTaperWeeklyM: 40000,
      midTaperWeeklyM: 25000,
      earlyFactor: 0.75,
      firstWeekMaxShare: 0.9,
      lastTwoWeeksMaxShare: 0.7,
      finalWeekFactor: 0.5,
      longRunShareOfLongest: 0.7,
    },
    postRace: { restDays: 2, volumeFactor: 0.4 },
    quality: { perWeek: 1, minWeeklyM: 15000, minRunsIn28d: 6, maxNonLowShare: 0.25 },
    intensityTarget: { low: 0.8, moderate: 0.15, high: 0.05 },
    tests: {
      intervalDays: 42,
      distanceM: 5000,
      recoveryDays: 2,
      gate: { painFreeDays: 7, painFreeRuns: 3, runsIn7Days: 2, daysBetweenAllOut: 10, allOutRpeMin: 9, askPainWithinDays: 21 },
    },
    runDays: { toleranceRunsIn28dPerDay: 3.5 },
    strength: {
      defaultMinutes: 60,
      minMinutes: 30,
      maxDoublesPerWeek: 2,
      noStrengthDaysBeforeRace: 2,
      noLegsDaysBeforeRace: 7,
      keyAfterHeavyLegsHours: 48,
      legMinRir: 2,
      controlledLegRir: 3,
      sameDayMinGapHours: 3,
    },
    raceWeek: { noHardDaysBeforeRace: 3, restDaysBeforeRace: 1, noTestDaysBeforeRace: 7 },
  },
  validator: {
    weeklyNotePct: 0.3,
    intensityLowShareMin: 0.7,
    maxWeeklyVolumeVsPlanned: 1,
    distanceToleranceM: 50,
    maxQualityPerWeek: 1,
  },
  rules: RULE_LIST,
};

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function merge<T>(base: T, patch: unknown): T {
  if (!isPlainObject(base) || !isPlainObject(patch)) return (patch === undefined ? base : patch) as T;
  const out: Record<string, unknown> = { ...base };
  for (const key of Object.keys(patch)) {
    const p = patch[key];
    if (p === undefined) continue;
    out[key] = merge((base as Record<string, unknown>)[key], p);
  }
  return out as T;
}

/** Joint validation of settings the catalog declares inconsistent. Returns the list of problems. */
export function validateRules(rules: RulesConfig): string[] {
  const out: string[] = [];
  const p = rules.prediction;
  for (const [name, k] of [['riegelK', p.riegelK], ['kLow', p.kLow], ['kHigh', p.kHigh]] as const) {
    if (!(k >= p.kRange.min && k <= p.kRange.max)) out.push(`${name} ${k} outside ${p.kRange.min}–${p.kRange.max}`);
  }
  if (!(p.kLow <= p.riegelK && p.riegelK <= p.kHigh)) out.push('kLow ≤ riegelK ≤ kHigh must hold');
  if (p.confidence.mediumMaxAgeDays > p.maxAgeDays) out.push('confidence.mediumMaxAgeDays must be ≤ maxAgeDays');
  const sp = rules.load.sessionSpike;
  if (!(sp.bandUpperPct[0] > sp.thresholdPct)) out.push('sessionSpike.bandUpperPct[0] must be > thresholdPct');
  if (!(sp.bandUpperPct[1] > sp.bandUpperPct[0])) out.push('sessionSpike.bandUpperPct must be ascending');
  const sc = rules.training.spacing;
  if (sc.minHoursAfterHighIntensity < sc.minHoursBetweenHard) out.push('spacing.minHoursAfterHighIntensity must be ≥ minHoursBetweenHard');
  const t = rules.training.phases;
  if (t.taperMinDays > t.taperMaxDays) out.push('phases.taperMinDays must be ≤ taperMaxDays');
  return out;
}

/**
 * Returns a new rules object with `patch` deep-merged over `base` (arrays replaced).
 * Throws when the result fails joint validation (e.g. kLow > riegelK).
 */
export function mergeRules(patch: DeepPartial<RulesConfig>, base: RulesConfig = DEFAULT_RULES): RulesConfig {
  const merged = merge(base, patch);
  const problems = validateRules(merged);
  if (problems.length > 0) throw new Error(`Invalid rules config: ${problems.join('; ')}`);
  return merged;
}
