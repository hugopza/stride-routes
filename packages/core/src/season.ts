import type {
  FitnessProfile,
  LoadSummary,
  LocalDate,
  PlanPhase,
  RaceGoal,
  Range,
  Reason,
  RulesConfig,
  SeasonCheckpoint,
  SeasonFocus,
  SeasonPlan,
  SeasonWeek,
} from './types';
import { DEFAULT_RULES, RULE_IDS } from './rules';
import { addDays, diffDays } from './dates';
import { sessionDistanceCap } from './load';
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
 */
export function startingWeeklyM(load: LoadSummary, conservative: boolean, underWay = false): number {
  return conservative ? load.weeklyAvgRunDistanceM : underWay ? load.peakWeeklyRunDistanceM : load.usualWeeklyRunDistanceM;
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
 * Minutes at goal pace for a week with `buildWeeksLeft` build weeks after it (HEUR-017).
 * Depends only on the goal and on the weeks left, never on a prediction.
 */
export function goalPaceDose(goal: RaceGoal, buildWeeksLeft: number, recoveryWeek: boolean, rules: RulesConfig = DEFAULT_RULES): number | null {
  if (!goal.targetTimeS) return null;
  const g = rules.training.goalPace;
  const peak = Math.min(g.peakMaxMin, Math.max(g.peakMinMin, (goal.targetTimeS / 60) * g.peakShareOfGoalTime));
  const start = Math.min(g.startMin, peak);
  const left = Math.min(1, Math.max(0, buildWeeksLeft) / g.rampWeeks);
  return Math.round((peak - (peak - start) * left) * (recoveryWeek ? g.recoveryFactor : 1));
}

/**
 * Repetition limits while goal pace is much faster than what the runner has shown:
 * the goal stays, the repetitions get shorter. Unknown threshold → the second row.
 */
export function goalRepLimit(goalPace: number, thresholdPaceSPerKm: number | null | undefined, rules: RulesConfig = DEFAULT_RULES): { maxRepMin: number; maxTotalMin: number } {
  const rows = rules.training.goalPace.repLimits;
  const ratio = thresholdPaceSPerKm ? goalPace / thresholdPaceSPerKm : null;
  const row = (ratio === null ? rows[1] : rows.find((r) => ratio >= r.minRatioToThreshold)) ?? rows[rows.length - 1];
  return row as { maxRepMin: number; maxTotalMin: number };
}

/** Threshold pace used for the repetition limits. A training run shows what the runner can do at least. */
export function limitThreshold(fitness: FitnessProfile | null | undefined, rules: RulesConfig = DEFAULT_RULES): number | null {
  const thr = fitness?.thresholdPaceSPerKm ?? null;
  if (thr === null) return null;
  return fitness?.basis?.effortKind === 'max_test' ? thr : thr * (1 - rules.training.goalPace.trainingEvidenceMarginPct / 100);
}

export interface SeasonInput {
  startDate: LocalDate;
  goal: RaceGoal | null;
  load: LoadSummary;
  easyPaceSPerKm: number;
  /** From `limitThreshold`. */
  thresholdPaceSPerKm?: number | null;
  runDaysPerWeek: number;
  /** Window of the long-run day, in minutes: the long run must fit in it. */
  maxRunMinutes?: number | null;
  /** The plan is already under way: its second week may be a lighter one. */
  underWay?: boolean;
  /** Volume already planned for the current week. Below the usual one it is a lighter week, not a step up. */
  currentWeekM?: number | null;
  /** After a break or an unexplained gap: start from the plain 28-day mean. */
  conservative?: boolean;
  /** Safety freeze: no growth of volume or long run. */
  frozen?: boolean;
}

/**
 * Outline from `startDate` to race day, built backwards from the goal (HEUR-016).
 *
 * The goal sets the destination: volume and long run to reach before the taper, the taper
 * itself and the minutes at goal pace of each week. Recent training sets only the start
 * and the size of each step. When the steps allowed do not reach the destination the
 * outline stays below it and says so; the goal is never changed.
 */
export function buildSeason(input: SeasonInput, rules: RulesConfig = DEFAULT_RULES): SeasonPlan | null {
  const { goal, startDate, load } = input;
  if (!goal || goal.raceDate < startDate) return null;
  const T = rules.training;
  const S = T.season;
  const aim = S.aims.find((a) => goal.distanceM <= a.upToM) ?? (S.aims[S.aims.length - 1] as (typeof S.aims)[number]);
  const recent = startingWeeklyM(load, input.conservative === true, input.underWay === true);
  const daysToRace = diffDays(goal.raceDate, startDate);
  const goalPace = goalPaceSPerKm(goal);
  const limit = goalPace !== null ? goalRepLimit(goalPace, input.thresholdPaceSPerKm, rules) : null;

  const run = (taperDays: number) => {
    const taperStart = addDays(goal.raceDate, -taperDays);
    const blocks = Array.from({ length: Math.ceil((daysToRace + 1) / 7) }, (_, i) => {
      const start = addDays(startDate, i * 7);
      const last = addDays(start, 6);
      // A week belongs to the build when at least half of it comes before the taper.
      const left = Math.round(diffDays(taperStart, start) / 7) - 1;
      return { start, end: last < goal.raceDate ? last : goal.raceDate, left: left >= 0 ? left : null };
    });
    const builds = blocks.filter((b) => b.left !== null).length;
    const recoveryAt = (i: number) => {
      const left = blocks[i]?.left ?? null;
      return left !== null && (i >= (input.underWay ? 1 : 2) || (i === 0 && input.underWay === true && (input.currentWeekM ?? Infinity) < recent)) && (input.underWay || builds >= S.minBuildWeeksForRecovery) && left % S.recoveryEvery === S.recoveryEvery - 1;
    };
    const steps = blocks.filter((b, i) => b.left !== null && !recoveryAt(i)).length;
    const growth = (from: number, to: number) => (from > 0 && steps > 0 ? Math.max(0, Math.pow(to / from, 1 / steps) - 1) : 0);
    const belowStarter = recent < T.starterWeeklyM;
    let level = Math.max(recent, T.starterWeeklyM);
    const g = input.frozen ? 0 : Math.min(T.weeklyGrowthTargetPct, growth(level, aim.weeklyM));
    const share = input.runDaysPerWeek >= 4 ? T.longRunShare.fourRuns : T.longRunShare.threeRuns;
    const timeCap = (Math.min(T.maxLongRunMinutes, input.maxRunMinutes || Infinity) * 60 * 1000) / input.easyPaceSPerKm;
    let longLevel = (input.conservative ? null : input.underWay ? load.peakLongRunM : load.usualLongRunM) ?? 0;
    const longG = input.frozen ? 0 : growth(longLevel, aim.longRunM);
    let ceilingRef = load.longestRun30d?.distanceM ?? null;
    let grown = 0;

    const weeks: SeasonWeek[] = blocks.map((b, i) => {
      const days = diffDays(b.end, b.start) + 1;
      const base = { index: i, startDate: b.start, endDate: b.end };
      if (b.left === null) {
        let m = 0;
        for (let d = 0; d < days; d++) {
          const toRace = diffDays(goal.raceDate, addDays(b.start, d));
          if (toRace > 0) m += (level / 7) * (toRace <= 7 ? T.taper.finalWeekFactor : T.taper.earlyFactor);
        }
        const hasRace = b.end === goal.raceDate;
        const long = hasRace ? null : Math.round(Math.min(m * T.longRunMaxShare, (ceilingRef ?? Infinity) * T.taper.longRunShareOfLongest));
        return { ...base, phase: 'taper', buildWeeksLeft: null, recoveryWeek: false, targetWeeklyM: Math.round(m), longRunM: long, goalPaceMin: goalPace !== null ? Math.min(hasRace || diffDays(goal.raceDate, b.end) < 7 ? T.goalPace.taperMin.final : T.goalPace.taperMin.early, limit?.maxTotalMin ?? Infinity) : null, longRunGoalPaceMin: 0, focus: hasRace ? 'race' : 'taper' };
      }
      const left = b.left;
      const recoveryWeek = recoveryAt(i);
      const daysBeforeTaper = (left + 1) * 7;
      const phase: PlanPhase = daysBeforeTaper <= T.phases.specificDays ? 'specific' : daysBeforeTaper <= T.phases.specificDays + T.phases.aerobicDays ? 'aerobic_development' : 'base';
      if (!recoveryWeek) {
        // The starter volume is a first step in itself: growth begins after it.
        if (!(belowStarter && grown === 0)) level *= 1 + g;
        longLevel *= 1 + longG;
        grown++;
      }
      const weekly = level * (recoveryWeek ? S.recoveryVolumeFactor : 1);
      const ceiling = input.frozen && ceilingRef ? ceilingRef : sessionDistanceCap(ceilingRef, rules);
      const wanted = Math.min(Math.max(level * share, longLevel) * (recoveryWeek ? S.recoveryLongFactor : 1), weekly * (phase === 'specific' ? T.longRunMaxShareSpecific : T.longRunMaxShare));
      const long = Math.min(wanted, ceiling, timeCap);
      ceilingRef = Math.max(ceilingRef ?? 0, long);
      // The test slot falls in a lighter week, or early on when there has been no time to build.
      const testSlot = phase !== 'specific' && (recoveryWeek || (i === 1 && left % S.recoveryEvery === S.recoveryEvery - 1));
      const focus: SeasonFocus | null = testSlot ? 'test' : recoveryWeek ? 'tempo' : goalPace === null ? null : left % S.recoveryEvery === 1 ? 'faster' : 'goal_pace';
      const dose = focus === 'goal_pace' ? Math.min(goalPaceDose(goal, left, false, rules) ?? 0, limit?.maxTotalMin ?? 0) : 0;
      const finish = goalPace !== null && focus === 'faster' && phase === 'specific' && (limit?.maxRepMin ?? 0) >= 10 ? Math.round((((long * T.goalPace.longRunShare) / 1000) * goalPace) / 60) : 0;
      return { ...base, phase, buildWeeksLeft: left, recoveryWeek, targetWeeklyM: Math.round((weekly * days) / 7), longRunM: Math.round(long), goalPaceMin: goalPace !== null ? dose : null, longRunGoalPaceMin: finish, focus };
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
  if (windowM < aim.longRunM * 0.97 && peakLongRunM >= windowM * 0.97) {
    const needMin = Math.ceil(((aim.longRunM / 1000) * input.easyPaceSPerKm) / 60 / 5) * 5;
    notes.push({
      key: 'season_long_day',
      ruleId: RULE_IDS.availability,
      params: { maxRunMinutes: input.maxRunMinutes as number, needMin },
      text: `El dia de la tirada llarga tens ${input.maxRunMinutes} min, que donen per a uns ${formatDistance(windowM, { decimals: 0 })}. Per arribar als ${formatDistance(aim.longRunM, { decimals: 0 })} orientatius en caldrien uns ${needMin}.`,
    });
  }
  const short = (reached: number, wanted: number) => reached < wanted * 0.97;
  if (weeks.some((w) => w.buildWeeksLeft !== null) && (short(peakWeeklyM, aim.weeklyM) || short(peakLongRunM, aim.longRunM))) {
    const km = (m: number) => formatDistance(m, { decimals: 0 });
    notes.push({
      key: 'season_limited',
      ruleId: RULE_IDS.season,
      params: { peakWeeklyM, aimWeeklyM: aim.weeklyM, peakLongRunM, aimLongRunM: aim.longRunM },
      text: `Amb les setmanes que queden i augments prudents s’arriba a uns ${km(peakWeeklyM)} setmanals i una tirada de ${km(peakLongRunM)}; l’orientació per a aquesta distància és de ${km(aim.weeklyM)} i ${km(aim.longRunM)}. L’objectiu no canvia, però els augments no es forcen.`,
    });
  }
  return {
    weeks,
    taperDays,
    goalPaceSPerKm: goalPace,
    aimWeeklyM: aim.weeklyM,
    aimLongRunM: aim.longRunM,
    peakWeeklyM,
    peakLongRunM,
    startWeeklyM: recent,
    checkpoints: checkpoints(goal, weeks, rules),
    notes,
  };
}

/** Moments that show whether the goal is getting closer. Times come from the goal (Riegel), not from a prediction. */
function checkpoints(goal: RaceGoal, weeks: SeasonWeek[], rules: RulesConfig): SeasonCheckpoint[] {
  const goalPace = goalPaceSPerKm(goal);
  if (goalPace === null) return [];
  const out: SeasonCheckpoint[] = [];
  const pace = `${formatPace(goalPace)}`;
  const dt = rules.training.tests.distanceM;
  const test = weeks.find((w) => w.focus === 'test');
  if (test && goal.distanceM > dt * 1.5) {
    const time = formatDuration((goal.targetTimeS as number) * Math.pow(dt / goal.distanceM, rules.prediction.riegelK), { round: 'down' });
    out.push({ key: 'test', date: test.startDate, text: `Test de ${formatDistance(dt, { decimals: 0 })}. El temps equivalent a l’objectiu és ${time}: com més a prop, millor. Encara quedaran setmanes per millorar.` });
  }
  const goalWeeks = weeks.filter((w) => w.focus === 'goal_pace' && (w.goalPaceMin ?? 0) > 0);
  const mid = goalWeeks[Math.floor((goalWeeks.length - 1) / 2)];
  const last = goalWeeks[goalWeeks.length - 1];
  if (mid && mid !== last) out.push({ key: 'goal_pace_mid', date: mid.startDate, text: `Uns ${mid.goalPaceMin} min a ${pace} en blocs, amb un esforç de 7 sobre 10 com a màxim i l’últim bloc igual que el primer.` });
  const longWeek = weeks.reduce<SeasonWeek | null>((m, w) => ((w.longRunM ?? 0) > (m?.longRunM ?? 0) ? w : m), null);
  if (longWeek?.longRunM) out.push({ key: 'long_run', date: longWeek.startDate, text: `Tirada llarga d’uns ${formatDistance(longWeek.longRunM, { decimals: 0 })} acabada amb bones sensacions.` });
  if (last) out.push({ key: 'goal_pace_last', date: last.startDate, text: `Uns ${last.goalPaceMin} min a ${pace} en blocs llargs sense arribar al límit. Si no surt, l’objectiu encara queda lluny.` });
  return out.sort((a, b) => a.date.localeCompare(b.date));
}
