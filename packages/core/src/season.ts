import type {
  LoadSummary,
  LocalDate,
  PlanPhase,
  RaceGoal,
  RacePaceInfo,
  Range,
  Reason,
  RulesConfig,
  SeasonCheckpoint,
  SeasonFocus,
  SeasonPlan,
  SeasonWeek,
  SeasonAnchor,
} from './types';
import { DEFAULT_RULES, RULE_IDS } from './rules';
import { addDays, diffDays } from './dates';
import { longestStillCounting, sessionDistanceCap } from './load';
import { bestRecentWindowM, starterLevelM } from './rolling';
import { formatDistance, formatDuration, formatPace } from './units';

/** Taper length individualised by weekly volume (10–14 days by default). */
export function taperDaysFor(weeklyDistanceM: number, rules: RulesConfig = DEFAULT_RULES): number {
  const { taperMinDays, taperMaxDays } = rules.training.phases;
  if (weeklyDistanceM >= rules.training.taper.longTaperWeeklyM) return taperMaxDays;
  if (weeklyDistanceM >= rules.training.taper.midTaperWeeklyM) return Math.round((taperMinDays + taperMaxDays) / 2);
  return taperMinDays;
}

/** Phase of a date, computed backwards from the race date. No goal → base. */
export function phaseForDate(
  date: LocalDate,
  goal: RaceGoal | null | undefined,
  weeklyDistanceM = 0,
  rules: RulesConfig = DEFAULT_RULES,
): PlanPhase {
  if (!goal) return 'base';
  const d = diffDays(goal.raceDate, date);
  if (d < 0) return 'post_race';
  const taper = taperDaysFor(weeklyDistanceM, rules);
  if (d <= taper) return 'taper';
  if (d <= taper + rules.training.phases.specificDays) return 'specific';
  if (d <= taper + rules.training.phases.specificDays + rules.training.phases.aerobicDays) return 'aerobic_development';
  return 'base';
}

/**
 * Starting weekly volume. Normally the usual recent week; the plain 28-day mean
 * (which counts empty weeks) after a break or an unexplained gap.
 * In the first four weeks of a season the volume it started from still holds, as long as a week
 * like that was run lately: building the plan again must not lower it just because days go by.
 */
export function startingWeeklyM(load: LoadSummary, conservative: boolean, underWay = false, anchor: SeasonAnchor | null = null, today: LocalDate = load.asOf, keptWeekM: number | null = null): number {
  // Weeks run since a break are a level of their own: the empty ones before do not lower it.
  const since = load.comeback?.sinceWeeklyM ?? 0;
  // Coming back from a gap, the week after the first one back is not smaller than that one.
  if (conservative) return Math.max(underWay ? since : 0, load.weeklyAvgRunDistanceM, Math.min(keptWeekM ?? 0, load.usualWeeklyRunDistanceM));
  if (!underWay) return load.usualWeeklyRunDistanceM;
  if (isSettled(anchor, today)) return Math.max(since, load.bestWeeklyRunDistanceM);
  return Math.max(since, load.peakWeeklyRunDistanceM, anchor ? Math.min(anchor.weeklyM, bestRecentWindowM(load, today)) : 0);
}

/** The season has run long enough for its own weeks to be the reference. */
export function isSettled(anchor: { setOn: LocalDate } | null | undefined, date: LocalDate): boolean {
  return Boolean(anchor && diffDays(date, anchor.setOn) >= 28);
}

export function goalPaceSPerKm(goal: RaceGoal | null | undefined): number | null {
  return goal?.targetTimeS && goal.targetTimeS > 0 && goal.distanceM > 0 ? goal.targetTimeS / (goal.distanceM / 1000) : null;
}

export function goalPaceRange(goal: RaceGoal | null | undefined, rules: RulesConfig = DEFAULT_RULES): Range | null {
  const p = goalPaceSPerKm(goal);
  if (p === null) return null;
  const tol = rules.training.goalPace.paceTolerancePct / 100;
  return { min: p * (1 - tol), max: p * (1 + tol) };
}

/**
 * Minutes at race pace for a week with `buildWeeksLeft` build weeks after it (HEUR-017).
 * `raceTimeS` is the time at the pace really trained (`racePaceInfo`); without it, the goal's.
 */
export function goalPaceDose(goal: RaceGoal, buildWeeksLeft: number, recoveryWeek: boolean, rules: RulesConfig = DEFAULT_RULES, raceTimeS: number | null | undefined = goal.targetTimeS): number | null {
  if (!raceTimeS) return null;
  const g = rules.training.goalPace;
  const peak = Math.min(g.peakMaxMin, Math.max(g.peakMinMin, (raceTimeS / 60) * g.peakShareOfGoalTime));
  const start = Math.min(g.startMin, peak);
  const left = Math.min(1, Math.max(0, buildWeeksLeft) / g.rampWeeks);
  return Math.round((peak - (peak - start) * left) * (recoveryWeek ? g.recoveryFactor : 1));
}

/**
 * Repetition limits by how race pace compares with threshold pace, without steps: a pace much
 * faster than what the runner has shown gets short repetitions, or none.
 */
export function goalRepLimit(racePace: number, thresholdPaceSPerKm: number | null | undefined, rules: RulesConfig = DEFAULT_RULES): { maxRepMin: number; maxTotalMin: number } {
  const rows = rules.training.goalPace.repLimits;
  type Row = (typeof rows)[number];
  const ratio = thresholdPaceSPerKm ? racePace / thresholdPaceSPerKm : rules.training.goalPace.unknownRatio;
  const first = rows[0] as Row;
  const last = rows[rows.length - 1] as Row;
  if (ratio <= first.ratio) return { maxRepMin: first.maxRepMin, maxTotalMin: first.maxTotalMin };
  if (ratio >= last.ratio) return { maxRepMin: last.maxRepMin, maxTotalMin: last.maxTotalMin };
  const i = rows.findIndex((r) => r.ratio >= ratio - 1e-9);
  const a = rows[Math.max(0, i - 1)] as Row;
  const b = rows[i] as Row;
  const t = b.ratio > a.ratio ? (ratio - a.ratio) / (b.ratio - a.ratio) : 1;
  return { maxRepMin: Math.round((a.maxRepMin + (b.maxRepMin - a.maxRepMin) * t) * 10) / 10, maxTotalMin: Math.round(a.maxTotalMin + (b.maxTotalMin - a.maxTotalMin) * t) };
}

/** Time over a distance at the form given by a threshold pace (the pace of one hour). */
function timeFromThreshold(distanceM: number, thresholdPaceSPerKm: number, rules: RulesConfig): number {
  return 3600 * Math.pow(distanceM / (3_600_000 / thresholdPaceSPerKm), rules.prediction.riegelK);
}

/**
 * HEUR-017: the goal and the pace trained are two different things. The goal sets the pace
 * while form is close to it; a goal well beyond current form is trained at the pace form
 * supports, which goes up as form does. The goal itself never changes here: in the last weeks
 * a race pace is proposed and the runner decides.
 */
export function racePaceInfo(goal: RaceGoal | null | undefined, thresholdPaceSPerKm: number | null | undefined, asOf: LocalDate, rules: RulesConfig = DEFAULT_RULES): RacePaceInfo {
  const G = rules.training.goalPace;
  const goalPace = goalPaceSPerKm(goal);
  const formTime = goal && thresholdPaceSPerKm ? timeFromThreshold(goal.distanceM, thresholdPaceSPerKm, rules) : null;
  const form = goal && formTime !== null ? formTime / (goal.distanceM / 1000) : null;
  let working = goalPace;
  let basis: RacePaceInfo['basis'] = goalPace !== null ? 'goal' : 'none';
  if (form !== null && (goalPace === null ? (goal as RaceGoal).distanceM >= rules.training.season.blocksFromM : goalPace < form * (1 - G.reachablePct / 100))) {
    working = form;
    basis = 'form';
  }
  const days = goal ? diffDays(goal.raceDate, asOf) : null;
  const workingTimeS = goal && working !== null ? working * (goal.distanceM / 1000) : null;
  return {
    goalPaceSPerKm: goalPace,
    formPaceSPerKm: form,
    workingPaceSPerKm: working,
    basis,
    workingTimeS,
    proposal: form !== null && working !== null && workingTimeS !== null && days !== null && days >= 0 && days <= G.proposalDays ? { paceSPerKm: working, timeS: workingTimeS } : null,
  };
}

/** Range of the race-pace sessions. */
export function workingPaceRange(info: RacePaceInfo, rules: RulesConfig = DEFAULT_RULES): Range | null {
  const p = info.workingPaceSPerKm;
  if (p === null) return null;
  const tol = rules.training.goalPace.paceTolerancePct / 100;
  return { min: p * (1 - tol), max: p * (1 + tol) };
}

export interface SeasonInput {
  startDate: LocalDate;
  goal: RaceGoal | null;
  load: LoadSummary;
  easyPaceSPerKm: number;
  /** Current threshold pace; unknown without evidence. */
  thresholdPaceSPerKm?: number | null;
  runDaysPerWeek: number;
  /** Window of the long-run day, in minutes: the long run must fit in it. */
  maxRunMinutes?: number | null;
  /** Start of the season: its level holds for the first four weeks. */
  anchor?: SeasonAnchor | null;
  /** The plan is already under way: its second week may be a lighter one. */
  underWay?: boolean;
  /** Volume already planned for the current week. Below the usual one it is a lighter week, not a step up. */
  currentWeekM?: number | null;
  /** After a break or an unexplained gap: start from the plain 28-day mean. */
  conservative?: boolean;
  /** Safety freeze: no growth of volume or long run. */
  frozen?: boolean;
  /** Volume when the season started: the aim for a high-volume runner does not move with every week. */
  anchorWeeklyM?: number | null;
  /** Minutes of the longest windows, one per run day. */
  weeklyWindowMin?: number | null;
  /** Volume grows at half speed until this date (recent pain). */
  slowUntil?: LocalDate | null;
  /** HEUR-022: back from a break without pain or illness, the long run takes a larger share up to this volume. */
  regainToM?: number | null;
  /** The runner does not want tests. */
  allowTests?: boolean;
}

/**
 * Outline from `startDate` to race day, built backwards from the goal (HEUR-016).
 *
 * The goal sets the destination: useful volume and long run to reach before the taper. Recent
 * training sets only the start and the size of each step. For races from 15 km on the weeks
 * come in four blocks: capacity (volume and threshold work), a test about five weeks before the
 * race, race-specific work, and the taper. When the steps allowed do not reach the destination
 * the outline stays below it and says so; the goal is never changed.
 */
export function buildSeason(input: SeasonInput, rules: RulesConfig = DEFAULT_RULES): SeasonPlan | null {
  const { goal, startDate, load } = input;
  if (!goal || goal.raceDate < startDate) return null;
  const T = rules.training;
  const S = T.season;
  const recent = startingWeeklyM(load, input.conservative === true, input.underWay === true, input.anchor ?? null, startDate, input.currentWeekM ?? null);
  const daysToRace = diffDays(goal.raceDate, startDate);
  const threshold = input.thresholdPaceSPerKm ?? null;
  const racePace = racePaceInfo(goal, threshold, startDate, rules);
  const pace = racePace.workingPaceSPerKm;
  const limit = pace !== null ? goalRepLimit(pace, threshold, rules) : null;
  const metres = (min: number) => (min * 60 * 1000) / input.easyPaceSPerKm;

  // Destination in minutes: a slower runner needs fewer kilometres for the same stimulus.
  const useful = S.aims.find((a) => goal.distanceM <= a.upToM) ?? (S.aims[S.aims.length - 1] as (typeof S.aims)[number]);
  const aimWeeklyM = Math.min(
    Math.max(metres(useful.weeklyMin), (input.anchorWeeklyM ?? recent) * S.overAnchorFactor),
    input.weeklyWindowMin ? metres(input.weeklyWindowMin * S.windowShare) : Infinity,
  );
  const raceMin = (racePace.workingTimeS ?? (goal.distanceM / 1000) * input.easyPaceSPerKm * T.fallbackPaceRatios.goal) / 60;
  const aimLongRunM = Math.min(
    metres(Math.min(S.longRun.maxMin, T.maxLongRunMinutes, Math.max(S.longRun.minMin, raceMin * S.longRun.raceTimeFactor))),
    goal.distanceM >= S.blocksFromM ? goal.distanceM * S.longRun.maxDistanceShare : Infinity,
  );
  const inBlocks = goal.distanceM >= S.blocksFromM;

  const run = (taperDays: number) => {
    const taperStart = addDays(goal.raceDate, -taperDays);
    const blocks = Array.from({ length: Math.ceil((daysToRace + 1) / 7) }, (_, i) => {
      const start = addDays(startDate, i * 7);
      const last = addDays(start, 6);
      // A week belongs to the build when at least half of it comes before the taper.
      const left = Math.round(diffDays(taperStart, start) / 7) - 1;
      const toRace = diffDays(goal.raceDate, start);
      /** Whole weeks before the test week: 0 is the one right before it. */
      const beforeTest = inBlocks && toRace >= S.test.weekStartsDaysBefore + 7 ? Math.floor((toRace - S.test.weekStartsDaysBefore) / 7) - 1 : null;
      return { start, end: last < goal.raceDate ? last : goal.raceDate, left: left >= 0 ? left : null, toRace, beforeTest };
    });
    type Block = (typeof blocks)[number];
    const measuredRecently = (b: Block) => load.lastMaxTestDate !== null && diffDays(b.end, load.lastMaxTestDate) < S.test.minGapDays + 7;
    const isTestWeek = (b: Block, i: number) =>
      inBlocks &&
      input.allowTests !== false &&
      b.left !== null &&
      !measuredRecently(b) &&
      ((b.toRace >= S.test.weekStartsDaysBefore && b.toRace < S.test.weekStartsDaysBefore + 7) ||
        // Not done in its week: one more chance while there is still time to use it.
        (i === 0 && b.toRace >= S.test.retryDays && b.toRace < S.test.weekStartsDaysBefore));
    const builds = blocks.filter((b) => b.left !== null).length;
    const recoveryAt = (i: number) => {
      const b = blocks[i];
      const left = b?.left ?? null;
      if (!b || left === null) return false;
      if (inBlocks && b.toRace < S.test.weekStartsDaysBefore + 7) return false;
      // A small volume that is still being built needs no lighter week.
      if (inBlocks && recent < T.quality.minWeeklyM) return false;
      // Days without running were already the rest: the first weeks back are not lighter again.
      if (input.conservative && i < S.recoveryEvery - 1) return false;
      const due = b.beforeTest !== null ? b.beforeTest % S.recoveryEvery === 0 : left % S.recoveryEvery === S.recoveryEvery - 1;
      return (i >= (input.underWay ? 1 : 2) || (i === 0 && input.underWay === true && (input.currentWeekM ?? Infinity) < recent)) && (input.underWay || builds >= S.minBuildWeeksForRecovery) && due;
    };
    const steps = blocks.filter((b, i) => b.left !== null && !recoveryAt(i)).length;
    const growth = (from: number, to: number) => (from > 0 && steps > 0 ? Math.max(0, Math.pow(to / from, 1 / steps) - 1) : 0);
    const starter = starterLevelM(load, recent, startDate, rules);
    // A week that came out a little short of the starter one was that week: the next one is a step.
    const belowStarter = recent < starter * S.starterReachedShare;
    let level = Math.max(recent, starter);
    const g = input.frozen ? 0 : Math.min(T.weeklyGrowthTargetPct, growth(level, aimWeeklyM));
    const regainTo = input.frozen ? 0 : Math.min(input.regainToM ?? 0, aimWeeklyM);
    const shareAt = (m: number) => m < Math.min(regainTo, T.quality.minWeeklyM) ? T.longRunMaxShare : input.runDaysPerWeek >= 4 ? T.longRunShare.fourRuns : T.longRunShare.threeRuns;
    const timeCap = metres(Math.min(T.maxLongRunMinutes, input.maxRunMinutes || Infinity));
    let longLevel = (input.conservative ? null : input.underWay ? load.peakLongRunM : load.usualLongRunM) ?? 0;
    const longG = input.frozen ? 0 : growth(longLevel, aimLongRunM);
    /** Longest run planned so far; the completed ones count while they stay in the window. */
    let plannedRef: number | null = null;
    let ceilingRef = load.longestRun30d?.distanceM ?? null;
    let grown = 0;

    const weeks: SeasonWeek[] = blocks.map((b, i) => {
      const days = diffDays(b.end, b.start) + 1;
      const base = { index: i, startDate: b.start, endDate: b.end, thresholdMin: null, testDistanceM: null };
      if (b.left === null) {
        let m = 0;
        for (let d = 0; d < days; d++) {
          const toRace = diffDays(goal.raceDate, addDays(b.start, d));
          if (toRace > 0) m += (level / 7) * (toRace <= 7 ? T.taper.finalWeekFactor : T.taper.earlyFactor);
        }
        const hasRace = b.end === goal.raceDate;
        const long = hasRace ? null : Math.round(Math.min(m * T.longRunMaxShare, (ceilingRef ?? Infinity) * T.taper.longRunShareOfLongest));
        return { ...base, phase: 'taper', buildWeeksLeft: null, recoveryWeek: false, targetWeeklyM: Math.round(m), longRunM: long, goalPaceMin: pace !== null ? Math.min(hasRace || diffDays(goal.raceDate, b.end) < 7 ? T.goalPace.taperMin.final : T.goalPace.taperMin.early, limit?.maxTotalMin ?? Infinity) : null, longRunGoalPaceMin: 0, focus: hasRace ? 'race' : 'taper' };
      }
      const left = b.left;
      const recoveryWeek = recoveryAt(i);
      const daysBeforeTaper = (left + 1) * 7;
      const phase: PlanPhase = daysBeforeTaper <= T.phases.specificDays ? 'specific' : daysBeforeTaper <= T.phases.specificDays + T.phases.aerobicDays ? 'aerobic_development' : 'base';
      if (!recoveryWeek) {
        const pacedBy = input.slowUntil && b.start <= input.slowUntil ? 0.5 : 1;
        // The starter volume is a first step in itself: growth begins after it.
        if (!(belowStarter && grown === 0)) level += Math.min(level * g, T.maxWeeklyStepM) * pacedBy;
        longLevel *= 1 + longG * pacedBy;
        grown++;
      }
      const counting = longestStillCounting(load, b.end, rules);
      ceilingRef = counting === null && plannedRef === null ? ceilingRef : Math.max(counting ?? 0, plannedRef ?? 0);
      const weekly = level * (recoveryWeek ? S.recoveryVolumeFactor : 1);
      const ceiling = input.frozen && ceilingRef ? ceilingRef : sessionDistanceCap(ceilingRef, rules);
      const blockTest = isTestWeek(b, i);
      // Shorter races: the test slot falls in a lighter week, or early on when there has been no time to build.
      const testSlot = inBlocks ? blockTest : phase !== 'specific' && (recoveryWeek || (i === 1 && left % S.recoveryEvery === S.recoveryEvery - 1));
      const wanted = Math.min(Math.max(level * shareAt(level), longLevel) * (recoveryWeek || blockTest ? S.recoveryLongFactor : 1), weekly * (phase === 'specific' ? T.longRunMaxShareSpecific : T.longRunMaxShare));
      const long = Math.min(wanted, ceiling, timeCap);
      const before = ceilingRef;
      ceilingRef = Math.max(ceilingRef ?? 0, long);
      plannedRef = Math.max(plannedRef ?? 0, long);
      const focus: SeasonFocus | null = testSlot
        ? 'test'
        : b.beforeTest !== null || (inBlocks && b.toRace >= S.test.weekStartsDaysBefore)
          ? b.beforeTest !== null && b.beforeTest % S.recoveryEvery === 2
            ? 'faster'
            : 'tempo'
          : recoveryWeek
            ? 'tempo'
            : pace === null
              ? null
              : !inBlocks && left % S.recoveryEvery === 1
                ? 'faster'
                : 'goal_pace';
      const dose = focus === 'goal_pace' ? Math.min(goalPaceDose(goal, left, false, rules, racePace.workingTimeS) ?? 0, limit?.maxTotalMin ?? 0) : 0;
      const thresholdMin = inBlocks && focus === 'tempo' ? (recoveryWeek ? S.threshold.startMin : Math.round(Math.min(S.threshold.maxMin, Math.max(S.threshold.startMin, ((weekly / 1000) * input.easyPaceSPerKm * S.threshold.shareOfWeek) / 60)))) : null;
      const finish = pace !== null && focus === 'faster' && phase === 'specific' && (limit?.maxRepMin ?? 0) >= 10 ? Math.round((((long * T.goalPace.longRunShare) / 1000) * pace) / 60) : 0;
      let testDistanceM: number | null = null;
      if (testSlot) {
        testDistanceM = T.tests.distanceM;
        const around = metres(T.shortWarmup.warmupMin + T.shortWarmup.cooldownMin);
        const testMin = threshold ? timeFromThreshold(S.test.distanceM, threshold, rules) / 60 : Infinity;
        if (inBlocks && testMin <= S.test.maxMinutes && S.test.distanceM + around <= sessionDistanceCap(before, rules) && testMin + T.shortWarmup.warmupMin + T.shortWarmup.cooldownMin <= (input.maxRunMinutes || Infinity)) testDistanceM = S.test.distanceM;
      }
      return { ...base, phase, buildWeeksLeft: left, recoveryWeek, targetWeeklyM: Math.round((weekly * days) / 7), longRunM: Math.round(long), goalPaceMin: pace !== null ? dose : null, thresholdMin, testDistanceM, longRunGoalPaceMin: finish, focus };
    });
    const build = weeks.filter((w) => w.buildWeeksLeft !== null);
    return {
      weeks,
      peakWeeklyM: build.length > 0 ? Math.max(...build.map((w) => w.targetWeeklyM)) : recent,
      peakLongRunM: build.length > 0 ? Math.max(...build.map((w) => w.longRunM ?? 0)) : (load.longestRun30d?.distanceM ?? 0),
    };
  };

  // Taper length depends on the volume reached, which depends on the taper: one refinement is enough.
  const taperDays = taperDaysFor(run(taperDaysFor(recent, rules)).peakWeeklyM, rules);
  const { weeks, peakWeeklyM, peakLongRunM } = run(taperDays);

  const notes: Reason[] = [];
  const windowM = input.maxRunMinutes ? (input.maxRunMinutes * 60 * 1000) / input.easyPaceSPerKm : Infinity;
  if (windowM < aimLongRunM * 0.97 && peakLongRunM >= windowM * 0.97) {
    const needMin = Math.ceil(((aimLongRunM / 1000) * input.easyPaceSPerKm) / 60 / 5) * 5;
    notes.push({
      key: 'season_long_day',
      ruleId: RULE_IDS.availability,
      params: { maxRunMinutes: input.maxRunMinutes as number, needMin },
      text: `El dia de la tirada llarga tens ${input.maxRunMinutes} min, que donen per a uns ${formatDistance(windowM, { decimals: 0 })}. Per arribar als ${formatDistance(aimLongRunM, { decimals: 0 })} orientatius en caldrien uns ${needMin}.`,
    });
  }
  const short = (reached: number, wanted: number) => reached < wanted * 0.97;
  if (weeks.some((w) => w.buildWeeksLeft !== null) && (short(peakWeeklyM, aimWeeklyM) || short(peakLongRunM, aimLongRunM))) {
    const km = (m: number) => formatDistance(m, { decimals: 0 });
    notes.push({
      key: 'season_limited',
      ruleId: RULE_IDS.season,
      params: { peakWeeklyM, aimWeeklyM, peakLongRunM, aimLongRunM },
      text: `Si tot va bé, amb les setmanes que queden i augments prudents s’arriba a uns ${km(peakWeeklyM)} setmanals i una tirada de ${km(peakLongRunM)}; l’orientació per a aquesta distància és de ${km(aimWeeklyM)} i ${km(aimLongRunM)}. L’objectiu no canvia, però els augments no es forcen.`,
    });
  }
  return {
    weeks,
    taperDays,
    goalPaceSPerKm: racePace.goalPaceSPerKm,
    racePace,
    aimWeeklyM,
    aimLongRunM,
    peakWeeklyM,
    peakLongRunM,
    startWeeklyM: recent,
    checkpoints: checkpoints(goal, weeks, racePace, rules),
    notes,
  };
}

/** Moments that show whether the goal is getting closer. Times come from the goal (Riegel), not from a prediction. */
function checkpoints(goal: RaceGoal, weeks: SeasonWeek[], racePace: RacePaceInfo, rules: RulesConfig): SeasonCheckpoint[] {
  if (racePace.goalPaceSPerKm === null || racePace.workingPaceSPerKm === null) return [];
  const out: SeasonCheckpoint[] = [];
  const pace = `${formatPace(racePace.workingPaceSPerKm)}`;
  const test = weeks.find((w) => w.focus === 'test');
  const dt = test?.testDistanceM ?? rules.training.tests.distanceM;
  if (test && goal.distanceM > dt * 1.5) {
    const time = formatDuration((goal.targetTimeS as number) * Math.pow(dt / goal.distanceM, rules.prediction.riegelK), { round: 'down' });
    out.push({ key: 'test', date: test.startDate, text: `Test de ${formatDistance(dt, { decimals: 0 })}. El temps equivalent a l’objectiu és ${time}: com més a prop, millor. El resultat ajusta els ritmes i el pla; l’objectiu no canvia.` });
  }
  const goalWeeks = weeks.filter((w) => w.focus === 'goal_pace' && (w.goalPaceMin ?? 0) > 0);
  const mid = goalWeeks[Math.floor((goalWeeks.length - 1) / 2)];
  const last = goalWeeks[goalWeeks.length - 1];
  if (mid && mid !== last) out.push({ key: 'goal_pace_mid', date: mid.startDate, text: `Uns ${mid.goalPaceMin} min a ${pace} en blocs, amb un esforç de 7 sobre 10 com a màxim i l’últim bloc igual que el primer.` });
  const longWeek = weeks.reduce<SeasonWeek | null>((m, w) => ((w.longRunM ?? 0) > (m?.longRunM ?? 0) ? w : m), null);
  if (longWeek?.longRunM) out.push({ key: 'long_run', date: longWeek.startDate, text: `Si tot va bé, tirada llarga d’uns ${formatDistance(longWeek.longRunM, { decimals: 0 })}. No és cap obligació: s’hi arriba si el cos assimila les setmanes d’abans, i si se’n perd alguna no es recupera.` });
  if (last) out.push({ key: 'goal_pace_last', date: last.startDate, text: `Si tot va bé, uns ${last.goalPaceMin} min a ${pace} en blocs llargs sense arribar al límit.` });
  return out.sort((a, b) => a.date.localeCompare(b.date));
}
