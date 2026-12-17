import type {
  CheckIn,
  SessionOutcome,
  DayAvailability,
  FitnessProfile,
  LegsLoad,
  LoadSummary,
  LocalDate,
  MuscleGroup,
  PaceZone,
  PlanInput,
  PlanItem,
  PlanPhase,
  PlanSummary,
  PlanVersion,
  PlanWeekSummary,
  RaceGoal,
  Range,
  Reason,
  RecoveryStatus,
  RulesConfig,
  RunSessionSpec,
  RunSessionType,
  SeasonAnchor,
  SeasonPlan,
  SeasonWeek,
  StrengthExercise,
  StrengthTemplate,
  TimeWindow,
  Weekday,
} from './types';
import { DEFAULT_RULES, RULE_IDS } from './rules';
import { WEEKDAYS, addDays, diffDays, maxDate, weekdayOf } from './dates';
import { clone, hashString, stableStringify } from './hash';
import { DEFAULT_STRENGTH_SPLIT, SESSION_LIBRARY, buildRunSession, strengthSplitFor } from './library';
import { evaluateRecovery, illnessClearance, longestStillCounting, sessionDistanceCap, suspendedBySafety, testReadiness } from './load';
import { formatDistance, formatPace } from './units';
import { ENGINE_VERSION } from './version';
import { buildSeason, goalRepLimit, phaseForDate, racePaceInfo, startingWeeklyM, workingPaceRange } from './season';
import { painBrake } from './past-pain';
import { fitRolling, isKeyRun, loadSeries, minEasyM, rollingCapM, starterLevelM, windowM as sevenDaysM, workMinutes } from './rolling';
import { applyOutcomes, growthHeldUntil } from './outcomes';

export { phaseForDate, taperDaysFor } from './season';

// ───────────────────────────── shared helpers ─────────────────────────────

export function availabilityFor(
  src: Pick<PlanInput, 'availability' | 'availabilityOverrides'>,
  date: LocalDate,
): DayAvailability {
  return src.availabilityOverrides?.[date] ?? src.availability[weekdayOf(date)];
}

export function cleanWindows(windows: TimeWindow[] | undefined): TimeWindow[] {
  return (windows ?? [])
    .filter((w) => Number.isFinite(w.startMin) && Number.isFinite(w.endMin) && w.endMin > w.startMin)
    .map((w) => ({ startMin: Math.max(0, w.startMin), endMin: Math.min(1440, w.endMin) }))
    .filter((w) => w.endMin > w.startMin)
    .sort((a, b) => a.startMin - b.startMin);
}

/** Windows in which strength training is possible: personal windows ∩ gym opening hours. */
export function strengthWindows(avail: DayAvailability): TimeWindow[] {
  if (!avail.gymOpen) return [];
  const personal = cleanWindows(avail.windows);
  if (!avail.gymWindows) return personal;
  const gym = cleanWindows(avail.gymWindows);
  const out: TimeWindow[] = [];
  for (const p of personal) {
    for (const g of gym) {
      const startMin = Math.max(p.startMin, g.startMin);
      const endMin = Math.min(p.endMin, g.endMin);
      if (endMin > startMin) out.push({ startMin, endMin });
    }
  }
  return out.sort((a, b) => a.startMin - b.startMin);
}

function freeIntervals(windows: TimeWindow[], busy: TimeWindow[]): TimeWindow[] {
  let free = windows.map((w) => ({ ...w }));
  for (const b of busy) {
    const next: TimeWindow[] = [];
    for (const f of free) {
      if (b.endMin <= f.startMin || b.startMin >= f.endMin) {
        next.push(f);
        continue;
      }
      if (b.startMin > f.startMin) next.push({ startMin: f.startMin, endMin: b.startMin });
      if (b.endMin < f.endMin) next.push({ startMin: b.endMin, endMin: f.endMin });
    }
    free = next;
  }
  return free;
}

/** Longest free stretch (minutes) in `windows` not overlapping `busy`. */
export function maxFreeMinutes(windows: TimeWindow[], busy: TimeWindow[] = []): number {
  return freeIntervals(windows, busy).reduce((m, f) => Math.max(m, f.endMin - f.startMin), 0);
}

/** First slot of `durationMin` inside `windows` avoiding `busy`. Prefers the longest free stretch. */
export function findSlot(windows: TimeWindow[], durationMin: number, busy: TimeWindow[] = []): TimeWindow | null {
  const free = freeIntervals(windows, busy).filter((f) => f.endMin - f.startMin >= durationMin);
  if (free.length === 0) return null;
  free.sort((a, b) => b.endMin - b.startMin - (a.endMin - a.startMin) || a.startMin - b.startMin);
  const f = free[0] as TimeWindow;
  return { startMin: f.startMin, endMin: f.startMin + durationMin };
}

export function busyOf(items: PlanItem[]): TimeWindow[] {
  return items.filter((i) => i.window !== null).map((i) => i.window as TimeWindow);
}

const PHASE_TEXT: Record<PlanPhase, string> = {
  base: 'Fase de base: volum suau i calibratge.',
  aerobic_development: 'Fase de desenvolupament aeròbic.',
  specific: 'Fase específica per a la cursa.',
  taper: 'Afinament: menys volum, es manté l’estímul.',
  post_race: 'Després de la cursa: recuperació.',
};

export const reason = (key: string, text: string, ruleId?: string, params?: Reason['params']): Reason => {
  const out: Reason = { key, text };
  if (ruleId) out.ruleId = ruleId;
  if (params) out.params = params;
  return out;
};

export function restItem(date: LocalDate, phase: PlanPhase, reasons: Reason[]): PlanItem {
  return {
    id: `${date}:rest`,
    date,
    weekday: weekdayOf(date),
    kind: 'rest',
    sessionType: 'rest',
    title: 'Descans',
    durationMin: 0,
    distanceM: null,
    intensity: 'rest',
    isHard: false,
    legsLoad: 'none',
    window: null,
    run: null,
    strength: null,
    phase,
    reasons,
    locked: false,
    optional: false,
  };
}

export function runItem(date: LocalDate, phase: PlanPhase, spec: RunSessionSpec, window: TimeWindow | null, reasons: Reason[]): PlanItem {
  const tpl = SESSION_LIBRARY[spec.type];
  return {
    id: `${date}:run`,
    date,
    weekday: weekdayOf(date),
    kind: 'run',
    sessionType: spec.type,
    title: tpl.title,
    durationMin: spec.estDurationMin,
    distanceM: spec.estDistanceM,
    intensity: tpl.intensity,
    isHard: tpl.isHard,
    legsLoad: 'none',
    window,
    run: spec,
    strength: null,
    phase,
    reasons,
    locked: false,
    optional: false,
  };
}

/** Minutes free on the usual long-run day (the longest day when that one is never free). */
export function longDayWindowMin(input: Pick<PlanInput, 'availability' | 'preferences'>): number | null {
  const free = (w: Weekday) => maxFreeMinutes(cleanWindows(input.availability[w].windows), []);
  return free(input.preferences.longRunWeekday) || Math.max(...WEEKDAYS.map(free)) || null;
}

/** After a confirmed break or an unexplained gap: the plan and the outline both start lower. */
const afterBreak = (input: PlanInput, rules: RulesConfig): boolean =>
  input.load.unknownGap === true ||
  (input.confirmedInactivity ?? []).some((p) => diffDays(p.to, p.from) + 1 >= rules.training.return.disruptionDays && p.to >= addDays(input.startDate, -28) && p.from < input.startDate);

/**
 * HEUR-022: first day on which an illness no longer holds the return back, `null` while it does.
 * Not the calendar alone: the runner has said that the symptoms are gone, a whole week has passed
 * since, and there are `returnPainFreeRuns` recorded runs on different days in it. The stop and
 * the easy days of SAFE-008 are not touched by this.
 */
function illnessOverOn(checkIns: CheckIn[], load: Pick<LoadSummary, 'runDates' | 'runStarts'>, rules: RulesConfig): LocalDate | null {
  const all = [...checkIns].sort((a, b) => a.date.localeCompare(b.date));
  const last = maxDate(...all.filter((c) => (c.illnessSymptoms ?? []).length > 0).map((c) => c.date)) as LocalDate;
  // The answer that ended the stop, not an earlier one that it did not accept (SAFE-008).
  const stop = illnessClearance(all, rules);
  if (stop && !stop.clear) return null;
  const clear = all.slice(stop?.clear ? all.indexOf(stop.clear) : 0).find((c) => c.symptomFree === true && c.date > last);
  if (clear === undefined) return null;
  // A run of the same day counts when it is known to come after the answer.
  const since = (d: LocalDate) => d > clear.date || (d === clear.date && clear.at !== undefined && load.runStarts?.[d]?.some((x) => Date.parse(x) > Date.parse(clear.at as string)) === true);
  const enough = [...new Set(load.runDates)].filter(since).sort()[rules.load.pain.returnPainFreeRuns - 1];
  return enough === undefined ? null : maxDate(addDays(clear.date, rules.training.return.disruptionDays), addDays(enough, 1));
}

/** First day from which a return may follow HEUR-022, `null` while a pain or an illness holds it. */
function returnFreeFrom(input: Pick<PlanInput, 'load' | 'checkIns' | 'startDate'>, rules: RulesConfig): LocalDate | null {
  const c = input.load.comeback;
  if (!c) return null;
  const from = addDays(c.lastBefore, -rules.training.return.disruptionDays);
  const near = (input.checkIns ?? []).filter((x) => x.date >= from && x.date <= input.startDate);
  if (near.some((x) => (x.pain && (x.pain.severity ?? 1) > 0) || (x.symptoms ?? []).length > 0 || x.heatSymptoms === true)) return null;
  if (!near.some((x) => (x.illnessSymptoms ?? []).length > 0)) return from;
  const over = illnessOverOn(near, input.load, rules);
  return over !== null && over <= input.startDate ? over : null;
}

/**
 * HEUR-022: volume up to which a runner back from a break gives a larger share of the week to the
 * long run. Nobody who reported a pain around the break or since does, nor an illness until it is
 * over (`illnessOverOn`): those returns keep their own, slower, path (SAFE-001, SAFE-008).
 */
export function regainToM(input: Pick<PlanInput, 'load' | 'checkIns' | 'startDate'>, rules: RulesConfig): number | null {
  const R = rules.training.return;
  const c = input.load.comeback;
  if (!c || (c.firstAfter !== null && diffDays(input.startDate, c.firstAfter) > R.regainDays)) return null;
  return returnFreeFrom(input, rules) === null ? null : c.beforeWeeklyM * R.regainShare;
}

/**
 * HEUR-022: a break of less than `fullShareDays` costs one easy week, not the weeks after it too.
 * True once, when that week is over between `from` (the day of the plan in force) and the start:
 * what was laid out before knowing that the runner was back is laid out again. The seven-day cap
 * and the single-run limit decide how far it goes. Never with a pain around the break, and after
 * an illness not before it is over.
 */
export function easyWeekBackOver(input: Pick<PlanInput, 'load' | 'checkIns' | 'startDate'>, from: LocalDate, rules: RulesConfig = DEFAULT_RULES): boolean {
  const c = input.load.comeback;
  if (!c || c.firstAfter === null || regainToM(input, rules) === null) return false;
  if (diffDays(c.firstAfter, c.lastBefore) - 1 >= rules.training.return.fullShareDays) return false;
  const over = maxDate(addDays(c.firstAfter, 7), returnFreeFrom(input, rules)) as LocalDate;
  return from < over && over <= input.startDate;
}

/**
 * The plan laid out again after the easy week back is for getting back what the break took: used
 * only when it runs more than the one in force, over the days both cover.
 */
export function givesBackMore(next: Pick<PlanVersion, 'items' | 'endDate'>, current: Pick<PlanVersion, 'items' | 'endDate'>, today: LocalDate): boolean {
  const end = next.endDate < current.endDate ? next.endDate : current.endDate;
  const ahead = (p: Pick<PlanVersion, 'items'>) => p.items.filter((i) => i.kind === 'run' && i.blockedBySafety !== true && i.date >= today && i.date <= end).reduce((a, i) => a + (i.distanceM ?? 0), 0);
  return ahead(next) > ahead(current);
}

/** Season outline (HEUR-016) for the same input the generator uses. `null` without a race ahead. */
export function planSeason(
  input: PlanInput,
  rules: RulesConfig = DEFAULT_RULES,
  opts: { underWay?: boolean; currentWeekM?: number | null; conservative?: boolean; frozen?: boolean } = {},
): SeasonPlan | null {
  const goal = input.goal ?? null;
  const conservative = opts.conservative ?? afterBreak(input, rules);
  const days = Math.max(1, Math.round(input.preferences.runDaysPerWeek.max));
  const windows = WEEKDAYS.map((w) => Math.min(rules.training.maxLongRunMinutes, maxFreeMinutes(cleanWindows(input.availability[w].windows), []))).sort((a, b) => b - a);
  return buildSeason(
    {
      startDate: input.startDate,
      goal,
      load: input.load,
      easyPaceSPerKm: paceContext(input.fitness, input.load, rules, goal).easyPaceSPerKm,
      thresholdPaceSPerKm: input.fitness?.thresholdPaceSPerKm ?? null,
      anchorWeeklyM: anchorFor(input, conservative, opts.underWay === true)?.weeklyM ?? null,
      weeklyWindowMin: windows.slice(0, days).reduce((a, m) => a + m, 0),
      anchor: anchorFor(input),
      regainToM: regainToM(input, rules),
      slowUntil: painBrake(input.checkIns, input.load, input.startDate, input.preferences.runDaysPerWeek.min, rules)?.until ?? null,
      allowTests: input.preferences.allowTests !== false,
      runDaysPerWeek: input.preferences.runDaysPerWeek.min,
      maxRunMinutes: longDayWindowMin(input),
      ...opts,
      conservative,
    },
    rules,
  );
}

/** Start of the season: the one given while it is for the same race, otherwise the current volume. */
export function anchorFor(input: Pick<PlanInput, 'anchor' | 'goal' | 'load' | 'startDate'>, conservative = false, underWay = false): SeasonAnchor | null {
  const goal = input.goal ?? null;
  if (!goal) return null;
  const a = input.anchor;
  if (a && a.raceDate === goal.raceDate && a.distanceM === goal.distanceM) return a;
  return { weeklyM: startingWeeklyM(input.load, conservative, underWay), setOn: input.startDate, raceDate: goal.raceDate, distanceM: goal.distanceM };
}

/**
 * Easy pace from recent running, when there is no mark to work it out from. Runs known to be easy
 * count as they are: slowing them again would make the plan slower every week just for following it.
 * An average that may include hard running is slowed 5 %, never past the pace of an unknown runner.
 */
export function recentEasyPace(load: Pick<LoadSummary, 'avgRunPaceSPerKm28' | 'easyRunPaceSPerKm28'>, rules: RulesConfig = DEFAULT_RULES): number | null {
  if (load.easyRunPaceSPerKm28) return load.easyRunPaceSPerKm28;
  const avg = load.avgRunPaceSPerKm28;
  return avg ? Math.max(avg, Math.min(avg * 1.05, rules.training.fallbackEasyPaceSPerKm)) : null;
}

/** Pace context shared by the generator and the replanner. */
export interface PaceContext {
  easyPaceSPerKm: number;
  paces: Partial<Record<PaceZone, Range | null>>;
  source: 'fitness' | 'load' | 'fallback';
}

export function paceContext(fitness: FitnessProfile | null | undefined, load: LoadSummary, rules: RulesConfig, goal: RaceGoal | null = null): PaceContext {
  const paces: Partial<Record<PaceZone, Range | null>> = {};
  // Race-pace work: the goal while form is close to it, current form otherwise (HEUR-017).
  const goalRange = goal ? workingPaceRange(racePaceInfo(goal, fitness?.thresholdPaceSPerKm, goal.raceDate, rules), rules) : null;
  const goalOnly: Partial<Record<PaceZone, Range | null>> = goalRange ? { goal: goalRange } : {};
  if (goalRange) paces.goal = goalRange;
  for (const pr of fitness?.paceRanges ?? []) paces[pr.zone] = pr.paceSPerKm;
  const easy = paces.easy;
  if (easy) return { easyPaceSPerKm: (easy.min + easy.max) / 2, paces, source: 'fitness' };
  const recent = recentEasyPace(load, rules);
  if (recent !== null) return { easyPaceSPerKm: recent, paces: goalOnly, source: 'load' };
  return { easyPaceSPerKm: rules.training.fallbackEasyPaceSPerKm, paces: goalOnly, source: 'fallback' };
}

/** Light version of a strength session: fewer leg sets, further from failure. */
export function lightenLegs(exercises: StrengthExercise[]): StrengthExercise[] {
  return exercises.map((e) =>
    e.muscleGroup === 'legs' ? { ...e, sets: Math.max(2, e.sets - 1), rir: Math.min(4, e.rir + 1) } : { ...e },
  );
}

export function summarize(
  items: PlanItem[],
  startDate: LocalDate,
  horizonDays: number,
  goal: RaceGoal | null,
  baseWeeklyDistanceM: number,
  runDaysPerWeek: number,
  notes: Reason[],
  rules: RulesConfig,
  phaseWeeklyM: number = baseWeeklyDistanceM,
): PlanSummary {
  const weeks: PlanWeekSummary[] = [];
  for (let start = 0, index = 0; start < horizonDays; start += 7, index++) {
    const len = Math.min(7, horizonDays - start);
    const ws = addDays(startDate, start);
    const we = addDays(ws, len - 1);
    const its = items.filter((i) => i.date >= ws && i.date <= we && i.blockedBySafety !== true);
    const runs = its.filter((i) => i.kind === 'run');
    const im = { low: 0, moderate: 0, high: 0 };
    for (const r of runs) {
      if (r.run) {
        im.low += r.run.intensityMinutes.low;
        im.moderate += r.run.intensityMinutes.moderate;
        im.high += r.run.intensityMinutes.high;
      } else im.low += r.durationMin;
    }
    const total = im.low + im.moderate + im.high;
    const muscle: Partial<Record<MuscleGroup, number>> = {};
    for (const s of its) if (s.strength) for (const g of s.strength.muscleGroups) muscle[g] = (muscle[g] ?? 0) + 1;
    let restDays = 0;
    for (let d = 0; d < len; d++) {
      const date = addDays(ws, d);
      if (!its.some((i) => i.date === date && i.kind !== 'rest')) restDays++;
    }
    weeks.push({
      index,
      startDate: ws,
      endDate: we,
      phase: phaseForDate(ws, goal, phaseWeeklyM, rules),
      runDistanceM: runs.reduce((a, r) => a + (r.distanceM ?? 0), 0),
      runMinutes: runs.reduce((a, r) => a + r.durationMin, 0),
      runCount: runs.length,
      strengthCount: its.filter((i) => i.kind === 'strength').length,
      hardCount: its.filter((i) => i.isHard).length,
      restDays,
      intensityShare: total > 0 ? { low: im.low / total, moderate: im.moderate / total, high: im.high / total } : null,
      muscleGroupCounts: muscle,
    });
  }
  return {
    weeks,
    daysToRace: goal ? diffDays(goal.raceDate, startDate) : null,
    runDaysPerWeek,
    baseWeeklyDistanceM,
    notes,
  };
}

export function sortItems(items: PlanItem[]): PlanItem[] {
  const order = { race: 0, run: 1, strength: 2, rest: 3 } as const;
  return items.sort((a, b) => a.date.localeCompare(b.date) || order[a.kind] - order[b.kind]);
}

export function planId(version: number, items: PlanItem[], createdAt: string): string {
  return `plan_v${version}_${hashString(stableStringify({ items, createdAt, version }))}`;
}

/** Above-threshold sessions (SAFE-004): intervals, tests and races. */
export function isHighIntensity(i: Pick<PlanItem, 'sessionType' | 'kind'>): boolean {
  return i.kind === 'race' || i.sessionType === 'intervals' || i.sessionType === 'test';
}

// ───────────────────────────── generator ─────────────────────────────

interface Day {
  idx: number;
  date: LocalDate;
  weekday: Weekday;
  avail: DayAvailability;
  windows: TimeWindow[];
  gymWins: TimeWindow[];
  phase: PlanPhase;
  daysToRace: number | null;
  items: PlanItem[];
  lockedDay: boolean;
  blocked: 'race' | 'pre_race' | 'post_race_rest' | 'unavailable' | 'safety' | 'kept' | null;
  restReserved: boolean;
  restReasons: Reason[];
}

const floor100 = (m: number) => Math.floor(m / 100 + 1e-9) * 100;
const weekdayGap = (a: Weekday, b: Weekday) => {
  const d = Math.abs(WEEKDAYS.indexOf(a) - WEEKDAYS.indexOf(b));
  return Math.min(d, 7 - d);
};

/**
 * Generate a rolling plan (14 days by default) starting at `input.startDate`.
 *
 * Deterministic: same input → same plan. Starts from real completed volume (`input.load`)
 * and follows the season outline built backwards from the goal (HEUR-016/017), never from
 * a prediction. Safety constraints win over preferences;
 * every item carries the reasons for its placement.
 */
export function generatePlan(input: PlanInput, rules: RulesConfig = DEFAULT_RULES): PlanVersion {
  // Order of priority: long run, key session, easy volume, number of runs, gym. When a week
  // cannot hold every run, it is laid out again with one run less, so that rest, gym and easy
  // runs are placed for the runs it really has.
  const fewer = new Map<number, number>();
  // A week whose key session has to be shorter than the season asks is laid out for that dose.
  const dose: DoseByWeek = new Map();
  const metres = (p: PlanVersion) => p.items.reduce((a, i) => a + (i.kind === 'run' ? (i.distanceM ?? 0) : 0), 0);
  /** Plan before a week was laid out again because the seven-day cap took a run away. */
  let trimmed: PlanVersion | null = null;
  for (;;) {
    const short = new Set<number>();
    const capped = new Set<number>();
    const redo: DoseByWeek = new Map();
    const plan = layOutPlan(input, rules, fewer, short, capped, dose, redo);
    // One run less is only worth it when the week holds more that way.
    if (trimmed && metres(plan) <= metres(trimmed)) return trimmed;
    trimmed = null;
    if (redo.size > 0) {
      for (const [b, d] of redo) dose.set(b, d);
      fewer.clear();
      continue;
    }
    if (short.size === 0) {
      if (capped.size === 0) return plan;
      trimmed = plan;
    }
    for (const b of short.size > 0 ? short : capped) fewer.set(b, (fewer.get(b) ?? 0) + 1);
  }
}

/** Minutes of work the key session of each week may have, and why. */
type DoseByWeek = Map<number, { workMin: number; why: Reason }>;

function layOutPlan(input: PlanInput, rules: RulesConfig, fewer: ReadonlyMap<number, number>, short: Set<number>, capped: Set<number>, dose: DoseByWeek, redo: DoseByWeek): PlanVersion {
  const T = rules.training;
  const horizon = Math.max(1, Math.round(input.horizonDays ?? T.horizonDays));
  const goal = input.goal ?? null;
  const prefs = input.preferences;
  const load = input.load;
  const start = input.startDate;
  const recovery: RecoveryStatus = evaluateRecovery(input.checkIns, start, rules, { runDates: load.runDates, runStarts: load.runStarts });
  const pc = paceContext(input.fitness, load, rules, goal);
  // After a break or an unexplained gap the starting load counts the empty weeks too.
  const conservative = afterBreak(input, rules);
  // A rebuild in the middle of a season starts from where the season is, not from its usual week.
  const resumed = !input.keepUntil && Boolean(input.anchor && goal && input.anchor.raceDate === goal.raceDate && input.anchor.distanceM === goal.distanceM && input.anchor.setOn < start);
  const underWay = Boolean(input.keepUntil) || resumed;
  const keptWeekM = input.keepUntil ? (input.lockedItems ?? []).filter((i) => i.kind === 'run' && i.date <= addDays(start, 6)).reduce((a, i) => a + (i.distanceM ?? 0), 0) : null;
  const baseWeekly = startingWeeklyM(load, conservative, underWay, anchorFor(input), start, keptWeekM);
  const season = planSeason(input, rules, { underWay, currentWeekM: keptWeekM, conservative, frozen: recovery.freezeProgression });
  /** Volume that decides the taper length: the one the plan reaches, not today's. */
  const phaseWeekly = season?.peakWeeklyM ?? baseWeekly;
  const notes: Reason[] = [];
  const advisories: Reason[] = [];
  const prior = input.priorItems ?? [];
  const racePace = racePaceInfo(goal, input.fitness?.thresholdPaceSPerKm, start, rules);
  const workingPace = racePace.workingPaceSPerKm;
  /** Long races: capacity, test, race-specific work and taper. */
  const inBlocks = goal !== null && goal.distanceM >= T.season.blocksFromM;
  const testGapDays = inBlocks ? T.season.test.minGapDays : T.tests.intervalDays;

  if (pc.source !== 'fitness') {
    notes.push(
      reason(
        'paces_rpe_only',
        pc.source === 'load'
          ? 'Sense esforç de referència: sessions prescrites per RPE; distàncies estimades amb el ritme mitjà recent.'
          : 'Sense dades de ritme: sessions prescrites per RPE i durada; les distàncies són una estimació genèrica.',
        RULE_IDS.paceRanges,
      ),
    );
  }

  // ── days
  const days: Day[] = [];
  for (let idx = 0; idx < horizon; idx++) {
    const date = addDays(start, idx);
    const avail = availabilityFor(input, date);
    const windows = cleanWindows(avail.windows);
    const daysToRace = goal ? diffDays(goal.raceDate, date) : null;
    let blocked: Day['blocked'] = null;
    if (daysToRace === 0) blocked = 'race';
    else if (daysToRace !== null && daysToRace > 0 && daysToRace <= T.raceWeek.restDaysBeforeRace) blocked = 'pre_race';
    else if (daysToRace !== null && daysToRace < 0 && -daysToRace <= T.postRace.restDays) blocked = 'post_race_rest';
    else if (recovery.noExerciseUntil !== null && date <= recovery.noExerciseUntil) blocked = 'safety';
    else if (windows.length === 0) blocked = 'unavailable';
    else if (input.keepUntil && date <= input.keepUntil) blocked = 'kept';
    days.push({
      idx,
      date,
      weekday: weekdayOf(date),
      avail,
      windows,
      gymWins: strengthWindows(avail),
      phase: phaseForDate(date, goal, phaseWeekly, rules),
      daysToRace,
      items: [],
      lockedDay: false,
      blocked,
      restReserved: false,
      restReasons: [],
    });
  }
  const end = addDays(start, horizon - 1);
  const dayAt = (date: LocalDate): Day | undefined => {
    const i = diffDays(date, start);
    return i >= 0 && i < horizon ? days[i] : undefined;
  };

  // ── race item
  if (goal) {
    const rd = dayAt(goal.raceDate);
    if (rd) {
      rd.items.push({
        id: `${rd.date}:race`,
        date: rd.date,
        weekday: rd.weekday,
        kind: 'race',
        sessionType: 'race',
        title: goal.name ?? 'Cursa',
        durationMin: goal.targetTimeS ? Math.round(goal.targetTimeS / 60) : 0,
        distanceM: goal.distanceM,
        intensity: 'hard',
        isHard: true,
        legsLoad: 'none',
        window: null,
        run: null,
        strength: null,
        phase: 'taper',
        reasons: [reason('race_day', 'Dia de cursa: té prioritat sobre qualsevol altra sessió.', RULE_IDS.raceWeekPriority)],
        locked: true,
        optional: false,
        ...(suspendedBySafety(recovery, { kind: 'race', date: rd.date, isHard: true, sessionType: 'race' }) ? { blockedBySafety: true } : {}),
      });
    }
  }

  let runDays = Math.max(1, Math.round(prefs.runDaysPerWeek.min));
  // ── safety hold (SAFE-001 Tier R, SAFE-008): ALL exercise suspended, locked sessions and race included
  if (recovery.hold.active) {
    const holdRule = recovery.hold.ruleId ?? RULE_IDS.redFlagStop;
    advisories.push(...recovery.advice, ...recovery.redFlags, ...recovery.reasons);
    for (const d of days) for (const i of d.items) i.blockedBySafety = true; // the race is shown as suspended
    let suspendedLocked = 0;
    for (const li of input.lockedItems ?? []) {
      const d = dayAt(li.date);
      if (!d || li.kind === 'rest' || li.kind === 'race') continue;
      d.items.push({ ...clone(li), blockedBySafety: true });
      suspendedLocked++;
    }
    for (const d of days) {
      if (d.items.length === 0) {
        d.items.push(
          restItem(d.date, d.phase, [
            reason(
              'stop_safety_hold',
              recovery.hold.kind === 'illness'
                ? 'Tot l’exercici suspès per malaltia fins que confirmis prou hores sense símptomes.'
                : recovery.hold.kind === 'heat'
                  ? 'Tot l’exercici en pausa per símptomes de calor fins que confirmis que ja no en tens i que les condicions permeten córrer.'
                : 'Tot l’exercici suspès per un símptoma d’alerta fins que confirmis l’alta d’un professional sanitari.',
              holdRule,
            ),
          ]),
        );
      }
    }
    if (suspendedLocked > 0) {
      notes.push(reason('locked_suspended_for_safety', 'Les sessions bloquejades queden suspeses: un bloqueig mai passa per davant d’una suspensió de seguretat.', holdRule, { count: suspendedLocked }));
    }
    return finish();
  }
  if (recovery.status === 'caution') advisories.push(...recovery.advice, ...recovery.reasons);

  // ── locked items (verbatim)
  for (const li of input.lockedItems ?? []) {
    const d = dayAt(li.date);
    if (!d || li.kind === 'rest') continue;
    if (d.blocked === 'race' && li.kind !== 'race') {
      notes.push(reason('locked_on_race_day', `La sessió bloquejada del ${li.date} coincideix amb la cursa i no s’ha mantingut.`, RULE_IDS.raceWeekPriority));
      continue;
    }
    if (li.kind === 'race') continue; // race item is derived from the goal
    if (d.blocked === 'safety') {
      d.items.push({ ...clone(li), blockedBySafety: true });
      continue;
    }
    const { blockedBySafety: _, ...kept } = clone(li);
    d.items.push(suspendedBySafety(recovery, li) ? { ...kept, blockedBySafety: true } : kept);
    d.lockedDay = true;
  }

  // ── hard-day bookkeeping
  // SAFE-004: no consecutive hard days; ≥ 48 h after high intensity (intervals, test, race).
  // Day-level and conservative: nothing hard on the two days after a high-intensity day.
  const hardDates = new Set<LocalDate>();
  const highDates = new Set<LocalDate>();
  const refreshHard = () => {
    hardDates.clear();
    highDates.clear();
    if (load.lastHardDate) hardDates.add(load.lastHardDate);
    if (load.lastMaxTestDate) highDates.add(load.lastMaxTestDate);
    for (const p of prior) {
      if (p.blockedBySafety) continue;
      if (p.isHard || (p.kind === 'strength' && p.legsLoad === 'heavy')) {
        hardDates.add(p.date);
        highDates.add(p.date);
      }
    }
    for (const d of days) {
      for (const i of d.items) {
        if (i.blockedBySafety) continue;
        // Any planned hard session blocks the next two days: at day level this guarantees the
        // 36 h / 48 h end-to-start spacing whatever the time of day of each session.
        if (i.isHard || (i.kind === 'strength' && i.legsLoad === 'heavy')) {
          hardDates.add(i.date);
          highDates.add(i.date);
        }
      }
    }
    if (goal) {
      hardDates.add(goal.raceDate);
      highDates.add(goal.raceDate);
    }
    for (const d of pendingHard) {
      hardDates.add(d);
      highDates.add(d);
    }
    for (const d of pendingHigh) {
      hardDates.add(d);
      highDates.add(d);
    }
  };
  const pendingHard = new Set<LocalDate>();
  const pendingHigh = new Set<LocalDate>();
  refreshHard();
  const noHardUntil = maxDate(
    recovery.noHardUntil,
    recovery.qualityPaused || recovery.runningSuspended ? addDays(start, horizon) : null,
    load.lastMaxTestDate ? addDays(load.lastMaxTestDate, T.tests.recoveryDays) : null,
  );
  // SAFE-001 return path / SAFE-008 illness return: shorter easy runs
  const usualRunMin = load.last28.runCount > 0 && load.last28.runMinutes > 0 ? load.last28.runMinutes / load.last28.runCount : T.return.sparseStartRunMin;
  const safetyMaxMin = (date: LocalDate): number => {
    let m = Infinity;
    if (recovery.maxRunMinutes !== null) m = recovery.maxRunMinutes;
    if (recovery.durationFactor < 1 && recovery.limitsUntil !== null && date <= recovery.limitsUntil) {
      m = Math.min(m, Math.max(T.minRunMinutes, Math.floor(usualRunMin * recovery.durationFactor)));
    }
    return m;
  };
  const maxRunMin = (d: Day) => Math.min(maxFreeMinutes(d.windows, busyOf(d.items)), safetyMaxMin(d.date));
  // HEUR-022: return logic needs CONFIRMED inactivity; an unknown gap only downgrades and asks.
  const dayBefore = addDays(start, -1);
  const breaks = (input.confirmedInactivity ?? [])
    .filter((b) => b.from <= dayBefore)
    .map((b) => ({ ...b, to: b.to > dayBefore ? dayBefore : b.to }))
    .filter((b) => diffDays(b.to, b.from) + 1 >= T.return.disruptionDays)
    .sort((a, b) => a.to.localeCompare(b.to));
  const lastBreak = breaks.length > 0 ? (breaks[breaks.length - 1] as (typeof breaks)[number]) : null;
  const disrupted = lastBreak !== null && diffDays(start, lastBreak.to) <= 7;
  /** The longer the break, the smaller the week back. */
  const daysOff = lastBreak !== null ? diffDays(lastBreak.to, lastBreak.from) + 1 : 0;
  const returnPct = (T.return.returnWeekPct / 100) * Math.min(1, T.return.fullShareDays / Math.max(1, daysOff));
  const before = lastBreak !== null && load.comeback && load.comeback.lastBefore <= lastBreak.to ? load.comeback.beforeWeeklyM : null;
  // Stale protection: a longest run from before the break is not a valid ceiling reference.
  const staleRef = lastBreak !== null && (load.longestRun30d === null || load.longestRun30d.localDate <= lastBreak.to) && diffDays(start, lastBreak.to) <= rules.load.sessionSpike.windowDays;
  const preBreakLongest = lastBreak ? (lastBreak.preBreakLongestM ?? load.longestRun30d?.distanceM ?? null) : null;
  const unknownGap = !disrupted && load.unknownGap === true;
  const noQualityUntil = maxDate(
    lastBreak !== null ? addDays(lastBreak.to, T.return.noQualityDays) : null,
    unknownGap ? addDays(start, 6) : null,
  );
  if (disrupted && lastBreak) {
    notes.push(reason('rebaseline', `Aturada confirmada fins al ${lastBreak.to}: setmana de retorn a ≤ ${T.return.returnWeekPct} % del volum i de la tirada més llarga d’abans, sense qualitat durant ${T.return.noQualityDays} dies. No es compensa el que s’ha perdut.`, RULE_IDS.rebaseline, { to: lastBreak.to }));
  }
  if (unknownGap) {
    notes.push(reason('unknown_gap', 'Fa dies que no hi ha dades: no corries o falten dades? Fins que ho confirmis, sessions suaus, sense qualitat, tests ni augment de la tirada llarga.', RULE_IDS.rebaseline, { days: load.daysSinceLastRun ?? null }));
  }
  if (recovery.freezeProgression) {
    notes.push(reason('progression_frozen', 'Sense progressió de volum ni intensitat mentre hi hagi dolor persistent pendent de valoració.', RULE_IDS.redFlagStop));
  }
  const runCapable = (d: Day) =>
    !d.blocked &&
    !d.lockedDay &&
    !d.restReserved &&
    !recovery.runningSuspended &&
    (recovery.restUntil === null || d.date > recovery.restUntil) &&
    maxRunMin(d) >= T.minRunMinutes;
  const canBeHard = (d: Day, high = true) =>
    runCapable(d) &&
    (noHardUntil === null || d.date > noHardUntil) &&
    (noQualityUntil === null || d.date > noQualityUntil) &&
    !hardDates.has(addDays(d.date, -1)) &&
    !hardDates.has(addDays(d.date, 1)) &&
    !hardDates.has(d.date) &&
    !highDates.has(addDays(d.date, -2)) &&
    !(high && highDates.has(addDays(d.date, 1))) &&
    !hardDates.has(addDays(d.date, 2)) &&
    !(d.daysToRace !== null && d.daysToRace <= T.raceWeek.noHardDaysBeforeRace);

  // ── running days per week (min → max only when tolerated)
  const tolerated =
    recovery.status === 'ok' && !disrupted && !unknownGap && load.last28.runCount >= T.runDays.toleranceRunsIn28dPerDay * runDays && prefs.runDaysPerWeek.max > runDays;
  if (tolerated) {
    runDays += 1;
    notes.push(reason('run_days_up', `S’afegeix un dia de cursa (${runDays}/setmana): la freqüència actual s’ha tolerat.`, RULE_IDS.runDays));
  }

  // ── rest reservation + runs, block by block
  let lastRestIdx: number | null = null;
  {
    // rest days in the prior context
    const byDate = new Map<LocalDate, PlanItem[]>();
    for (const p of prior) byDate.set(p.date, [...(byDate.get(p.date) ?? []), p]);
    for (let back = 1; back <= 7; back++) {
      const date = addDays(start, -back);
      const its = byDate.get(date);
      if (its && its.every((i) => i.kind === 'rest')) {
        lastRestIdx = -back;
        break;
      }
    }
    if (lastRestIdx === null && prior.length > 0) {
      const earliest = prior.reduce((m, p) => (p.date < m ? p.date : m), start);
      // No rest found in known prior days: the next rest is due 7 days after the day before them.
      lastRestIdx = Math.max(-8, diffDays(earliest, start) - 1);
    }
  }
  let prevRestWeekday: Weekday | null = null;
  let maxPlannedM = 0;
  for (const p of prior) if ((p.kind === 'run' || p.kind === 'race') && p.distanceM) maxPlannedM = Math.max(maxPlannedM, p.distanceM);
  const starterM = starterLevelM(load, baseWeekly, start, rules);
  const blockCount = Math.ceil(horizon / 7);
  const legsWeekdays = new Set((prefs.strengthSplit ?? DEFAULT_STRENGTH_SPLIT).filter((t) => t.legsLoad !== 'none' || t.muscleGroups.includes('legs')).map((t) => t.preferredWeekday).filter(Boolean));
  const strengthPreferred = new Set((prefs.strengthSplit ?? DEFAULT_STRENGTH_SPLIT).map((s) => s.preferredWeekday).filter(Boolean));

  for (let b = 0; b < blockCount; b++) {
    const block = days.slice(b * 7, b * 7 + 7);
    const L = block.length;
    const first = block[0] as Day;
    const week = season?.weeks[b] ?? null;
    const lastIdx = (block[L - 1] as Day).idx;

    const runItems = [...prior, ...days.slice(0, b * 7).flatMap((d) => d.items)].filter((i) => i.kind === 'run' && i.blockedBySafety !== true);

    /** Shortest easy run worth a day of its own (HEUR-019). Race week and returns have their own. */
    const raceWeek = block.some((d) => d.daysToRace !== null && d.daysToRace >= 0 && d.daysToRace <= 7);
    const returning = disrupted || unknownGap || recovery.maxRunMinutes !== null || recovery.durationFactor < 1 || block.every((d) => d.phase === 'post_race');
    /** Shortest run that can be built at all: the distance and the minutes both count. */
    const shortestM = minEasyM(0, pc.easyPaceSPerKm, rules);
    const easyFloorM = raceWeek || returning ? shortestM : minEasyM(week?.targetWeeklyM ?? baseWeekly, pc.easyPaceSPerKm, rules);
    const usefulM = raceWeek || returning ? (runDays > 3 ? T.usefulEasyM : shortestM) : Math.max(runDays > 3 ? T.usefulEasyM : T.minRunM, easyFloorM);

    // 1. real rest day
    const isNaturalRest = (d: Day) => d.blocked !== null && d.blocked !== 'race' && !d.lockedDay;
    const needBy = lastRestIdx === null ? first.idx + 6 : lastRestIdx + 7;
    const naturals = block.filter(isNaturalRest);
    if (!naturals.some((d) => d.idx <= needBy) && needBy <= lastIdx) {
      const cands = block.filter((d) => d.idx <= needBy && !d.lockedDay && d.blocked === null);
      if (cands.length > 0) {
        // With every other day taken by a run or the gym, rest goes where it costs no gym session.
        const gymWanted = Math.round(prefs.gymSessionsPerWeek.min);
        const weekRuns = Math.max(1, runDays - (fewer.get(b) ?? 0));
        const slack = prefs.allowDoubles || 6 - weekRuns - gymWanted > 0;
        const gymFits = (rest: Day) => {
          const left = block.filter((d) => d !== rest && d.blocked === null);
          const gymDays = left.filter((d) => d.gymWins.length > 0);
          const other = left.filter((d) => d.gymWins.length === 0 && d.weekday !== prefs.longRunWeekday);
          const longOnGym = gymDays.some((d) => d.weekday === prefs.longRunWeekday) ? 1 : 0;
          const keyOffGym = other.some((d) => weekdayGap(d.weekday, prefs.longRunWeekday) >= 3) ? 1 : 0;
          const easyOnGym = Math.max(0, weekRuns - 2 - (other.length - keyOffGym));
          return Math.min(gymWanted, 6 - weekRuns, gymDays.length - longOnGym - (1 - keyOffGym) - easyOnGym);
        };
        const score = (d: Day) => {
          let s = 0;
          if (prevRestWeekday === d.weekday) s -= slack ? 100 : 5;
          if (!slack) s -= 200 * gymFits(d);
          if (slack && d.gymWins.length === 0 && d.weekday !== prefs.longRunWeekday) s -= 50;
          if (!slack && d.gymWins.length === 0) s += 15;
          if (d.weekday === prefs.longRunWeekday || d.weekday === prefs.qualityWeekday) s += 100;
          if (strengthPreferred.has(d.weekday)) s += 10;
          if (WEEKDAYS[(WEEKDAYS.indexOf(prefs.longRunWeekday) + 1) % 7] === d.weekday) s -= 20;
          if (!slack && WEEKDAYS[(WEEKDAYS.indexOf(prefs.longRunWeekday) + 2) % 7] === d.weekday) s -= 10;
          s += (d.windows.reduce((a, w) => a + (w.endMin - w.startMin), 0) / 1440) * 5;
          return s;
        };
        const pick = cands.slice().sort((x, y) => score(x) - score(y) || y.idx - x.idx)[0] as Day;
        pick.restReserved = true;
        pick.restReasons.push(reason('real_rest_slot', 'Dia de descans real: com a mínim un cada 7 dies.', RULE_IDS.realRestDay));
        prevRestWeekday = pick.weekday;
      } else {
        notes.push(reason('no_rest_possible', 'No s’ha pogut reservar un dia de descans: tots els dies tenen sessions bloquejades.', RULE_IDS.realRestDay));
      }
    }
    for (const d of block) {
      if (isNaturalRest(d) || d.restReserved) lastRestIdx = Math.max(lastRestIdx ?? -Infinity, d.idx);
    }
    // Same rest day in the new week, when the kept week has a single one.
    const keptRest = block.filter((d) => d.blocked === 'kept' && !d.lockedDay);
    if (keptRest.length > 0) prevRestWeekday = keptRest.length === 1 ? (keptRest[0] as Day).weekday : null;
    // Days already planned are context only.
    if (input.keepUntil && (block[L - 1] as Day).date <= input.keepUntil) continue;

    // 2. runs
    const lockedRuns = block.flatMap((d) => d.items.filter((i) => i.kind === 'run'));
    const lockedRunM = lockedRuns.reduce((a, r) => a + (r.distanceM ?? 0), 0);
    const reference = Math.max(baseWeekly, starterM);
    let progressed = recovery.freezeProgression
      ? reference
      : week && week.buildWeeksLeft !== null
        ? (week.targetWeeklyM * 7) / (diffDays(week.endDate, week.startDate) + 1)
        : Math.max(baseWeekly * Math.pow(1 + T.weeklyGrowthTargetPct, b + 1), starterM);
    if (disrupted && b === 0) progressed = Math.max((lastBreak?.preBreakWeeklyM ?? before ?? baseWeekly) * returnPct, Math.min(T.starterWeeklyM, reference));
    let budget = 0;
    for (const d of block) {
      let weekly = progressed;
      if (d.phase === 'taper') weekly = reference * (d.daysToRace !== null && d.daysToRace <= 7 ? T.taper.finalWeekFactor : T.taper.earlyFactor);
      else if (d.phase === 'post_race') weekly = Math.max(load.weeklyAvgRunDistanceM, T.starterWeeklyM) * T.postRace.volumeFactor;
      budget += weekly / 7;
    }
    /** Whole week, before discounting what is already fixed. */
    // HEUR-020: the last seven days before the race are one window. A long run on the first of
    // them may already be planned: it counts.
    const raceIdx = block.find((d) => d.blocked === 'race')?.idx ?? null;
    if (raceIdx !== null) {
      const already = days.slice(Math.max(0, raceIdx - 7), b * 7).flatMap((d) => d.items).filter((i) => i.kind === 'run').reduce((a, i) => a + (i.distanceM ?? 0), 0);
      // Days after the race have their own volume and are left out of this limit.
      const after = block.filter((d) => d.phase === 'post_race').length * (Math.max(load.weeklyAvgRunDistanceM, T.starterWeeklyM) * T.postRace.volumeFactor) / 7;
      budget = Math.min(budget, Math.max(0, reference * T.taper.finalWeekFactor - already) + after);
    }
    // The seven days before that window never hold more than the seven before them.
    if (goal) {
      const windowM = (from: number, to: number) => runItems.filter((i) => diffDays(goal.raceDate, i.date) <= from && diffDays(goal.raceDate, i.date) >= to).reduce((a, i) => a + (i.distanceM ?? 0), 0);
      const inWindow = block.filter((d) => d.daysToRace !== null && d.daysToRace <= 14 && d.daysToRace >= 8).length;
      const known = runItems.some((i) => diffDays(goal.raceDate, i.date) > 21);
      if (inWindow >= 4 && known) {
        const perDay = (reference * T.taper.finalWeekFactor) / 7;
        const last = block.filter((d) => d.daysToRace !== null && d.daysToRace > 0 && d.daysToRace < 8).length;
        const window = Math.max(0, windowM(21, 15) * T.taper.firstWeekMaxShare - windowM(14, 8));
        // Days of the last week inside this block keep their own volume, as long as the two weeks
        // of the taper, with the days still to plan, stay well under the two before.
        const room = windowM(28, 15) * T.taper.lastTwoWeeksMaxShare - windowM(14, 8) - window - (7 - last) * perDay;
        budget = Math.min(budget, window + Math.min(last * perDay, Math.max(0, room)));
      }
    }
    /** Being tired today says nothing about a week that starts once that has passed. */
    const pastTired = Boolean(recovery.tiredUntil) && first.date > (recovery.tiredUntil as LocalDate);
    const cautious = recovery.status === 'caution' && !pastTired;
    const weekBudget = budget * (pastTired ? 1 : recovery.volumeFactor);
    budget = weekBudget - lockedRunM;

    const capable = () => block.filter((d) => runCapable(d) && !d.items.some((i) => i.kind === 'run'));
    // The race is one of the runs of its week.
    const raceInBlock = block.some((d) => d.blocked === 'race');
    const wanted = Math.max(L >= 4 ? 1 : 0, Math.round((runDays * L) / 7) - (raceInBlock ? 1 : 0) - (fewer.get(b) ?? 0));
    let slots = Math.max(0, Math.min(wanted - lockedRuns.length, capable().length));
    const totalRuns = slots + lockedRuns.length;
    // HEUR-015: ceiling from COMPLETED runs only (planned runs never raise it). No step while
    // progression is frozen or a gap is unconfirmed; after a confirmed break the pre-break run is stale.
    const refLongest = load.longestRun30d?.distanceM ?? null;
    const cap = staleRef
      ? preBreakLongest !== null
        ? Math.max((preBreakLongest * T.return.returnWeekPct) / 100, T.minRunM)
        : sessionDistanceCap(null, rules)
      : (recovery.freezeProgression || unknownGap) && refLongest
        ? refLongest
        : sessionDistanceCap(refLongest, rules);
    // The long run of a later week counts on the one before it. It is provisional: when that one
    // is cut or missed, `replan` brings this one back to the step over what was really run.
    const plannedLong = Math.max(0, ...days.slice(0, b * 7).flatMap((d) => d.items).filter((i) => i.kind === 'run' && i.sessionType === 'long' && i.blockedBySafety !== true).map((i) => i.distanceM ?? 0));
    const steady = !staleRef && !recovery.freezeProgression && !unknownGap;
    const lastDate = (block[L - 1] as Day).date;
    const stillCounts = longestStillCounting(load, lastDate, rules);
    /** The longest run known today leaves the window before this week: runs planned until then take its place. */
    const expired = !staleRef && refLongest !== null && (stillCounts ?? 0) < refLongest;
    const plannedRun = expired ? Math.max(0, ...runItems.filter((i) => i.date >= start).map((i) => i.distanceM ?? 0)) : 0;
    const ahead = Math.max(plannedLong, plannedRun, expired ? (stillCounts ?? 0) : 0);
    const longCap = expired ? (ahead > 0 ? sessionDistanceCap(ahead, rules) : Math.min(cap, sessionDistanceCap(null, rules))) : steady && plannedLong > (refLongest ?? 0) ? sessionDistanceCap(plannedLong, rules) : cap;
    const winCap = (d: Day) => ((Math.floor(maxRunMin(d)) * 60) / pc.easyPaceSPerKm) * 1000;
    const hasRace = block.some((d) => d.blocked === 'race');
    const allPost = block.every((d) => d.phase === 'post_race');
    const placedRuns: Array<{ day: Day; role: 'long' | 'quality' | 'easy' }> = [];
    /** The single-run limit may ask for less than the usual shortest run: that is better than no run at all. */
    const tiny = cap < shortestM;
    const minMinutes = tiny ? T.rolling.splitMinutes : T.minRunMinutes;
    // HEUR-018: what still fits in the seven days ending on a date, with the weeks already laid out.
    const laidOut = loadSeries(load, [...prior, ...days.flatMap((d) => d.items)], start);
    const windowRoomM = (d: Day) => rollingCapM(laidOut, d.date, rules) - sevenDaysM(laidOut, d.date);

    // 2a. long run
    let longDay: Day | null = null;
    const lockedLong = lockedRuns.some((r) => r.sessionType === 'long');
    if (slots > 0 && totalRuns >= 2 && !lockedLong && !hasRace && !allPost && budget > 0) {
      const cands = capable().filter((d) => canBeHard(d, false) && d.phase !== 'post_race' && !(d.daysToRace !== null && d.daysToRace <= T.raceWeek.noTestDaysBeforeRace));
      if (cands.length > 0) {
        longDay =
          cands.find((d) => d.weekday === prefs.longRunWeekday) ??
          (cands.slice().sort(
            (x, y) =>
              weekdayGap(x.weekday, prefs.longRunWeekday) - weekdayGap(y.weekday, prefs.longRunWeekday) ||
              maxRunMin(y) - maxRunMin(x) ||
              x.idx - y.idx,
          )[0] as Day);
        pendingHard.add(longDay.date);
        refreshHard();
        placedRuns.push({ day: longDay, role: 'long' });
        slots--;
      } else if ((noHardUntil !== null && block.some((d) => d.date <= noHardUntil)) || recovery.restUntil !== null) {
        notes.push(reason('long_skipped_recovery', 'Sense tirada llarga aquesta setmana: la recuperació o el dolor ho desaconsellen.', RULE_IDS.painNoHard));
      } else {
        notes.push(reason('long_skipped_spacing', 'Sense tirada llarga aquesta setmana: no hi ha cap dia que respecti la separació entre sessions exigents.', RULE_IDS.noConsecutiveHard));
      }
    }

    // 2b. quality (one per week by default)
    const lockedQuality = lockedRuns.some((r) => r.isHard && r.sessionType !== 'long');
    let qualityDay: Day | null = null;
    let qualityType: RunSessionType | null = null;
    const qualityAllowed =
      T.quality.perWeek >= 1 &&
      !recovery.intensityPaused &&
      slots > 0 &&
      (totalRuns >= 3 || (raceInBlock && totalRuns >= 2)) &&
      !lockedQuality &&
      !allPost &&
      budget > 0 &&
      baseWeekly >= T.quality.minWeeklyM &&
      load.last28.runCount >= T.quality.minRunsIn28d;
    if (!qualityAllowed && slots > 0 && totalRuns >= 3 && !lockedQuality && !allPost && b === 0) {
      if (baseWeekly < T.quality.minWeeklyM || load.last28.runCount < T.quality.minRunsIn28d) {
        notes.push(reason('quality_needs_base', 'Encara sense sessió de qualitat: primer cal una base de volum i freqüència suaus.', RULE_IDS.oneQualityPerWeek));
      }
    }
    if (qualityAllowed) {
      const weekParity = Math.floor(diffDays(first.date, '2024-01-01') / 7) % 2;
      const pickType = (d: Day): RunSessionType | null => {
        const phase = d.phase;
        // First week of the taper: less goal-pace work than before, but more than in race week (HEUR-017).
        if (phase === 'taper') return pc.paces.goal && d.daysToRace !== null && d.daysToRace > 7 && canBeHard(d, true) ? 'goal_pace' : 'taper';
        if (phase === 'post_race') return null;
        if ((week?.focus === 'goal_pace' || week?.focus === 'taper') && pc.paces.goal) return 'goal_pace';
        if (week?.focus === 'faster') return 'intervals';
        if (week?.focus === 'tempo' || week?.focus === 'test') return 'tempo';
        if (phase === 'specific') return weekParity === 0 ? 'hm_specific' : 'tempo';
        if (phase === 'aerobic_development') return weekParity === 0 ? 'tempo' : 'intervals';
        return weekParity === 0 ? 'progressive' : 'tempo';
      };
      const projected = new Set(hardDates);
      if (longDay) {
        projected.add(addDays(longDay.date, 7));
        projected.add(addDays(longDay.date, -7));
      }
      const gap = (d: Day) => {
        let g = 4;
        for (let k = 1; k < 4; k++) {
          if (projected.has(addDays(d.date, k)) || projected.has(addDays(d.date, -k))) {
            g = k;
            break;
          }
        }
        return g;
      };
      /** Every run fixed before or after, the locked ones of later weeks included. */
      const around = [...runItems, ...days.slice(b * 7).flatMap((d) => d.items.filter((i) => i.kind === 'run'))];
      const cands = capable().filter((d) => {
        if (placedRuns.some((p) => p.day === d)) return false;
        const type = pickType(d);
        if (type === null) return false;
        // One in the seven days before the race is enough, also when the plan week starts in the middle of them.
        if (d.daysToRace !== null && d.daysToRace <= 7 && around.some((i) => isKeyRun(i) && goal !== null && diffDays(goal.raceDate, i.date) <= 7 && diffDays(goal.raceDate, i.date) > 0)) return false;
        // In the last weeks two key sessions are three days apart, whichever of them was there first.
        if (around.some((i) => isKeyRun(i) && (d.phase === 'taper' || i.phase === 'taper') && Math.abs(diffDays(i.date, d.date)) < 3)) return false;
        if (type === 'taper') return !around.some((i) => isKeyRun(i) && Math.abs(diffDays(i.date, d.date)) < 3) && (d.daysToRace === null || d.daysToRace >= 3) && (noHardUntil === null || d.date > noHardUntil);
        return canBeHard(d, true);
      });
      // Warm-up, cool-down and recoveries around the minutes at goal pace.
      const needMin = week?.focus === 'goal_pace' ? (week.goalPaceMin ?? 0) + 32 : 0;
      const keyRoomM = ((Math.max(needMin, 45) * 60) / pc.easyPaceSPerKm) * 1000;
      if (cands.length > 0) {
        qualityDay = cands.slice().sort(
          (x, y) =>
            Number(gap(y) >= 3) - Number(gap(x) >= 3) ||
            // A key session right after a full week would have to be cut: wait for a day with room.
            Math.round(Math.min(windowRoomM(y), keyRoomM) / 2000) - Math.round(Math.min(windowRoomM(x), keyRoomM) / 2000) ||
            Number(maxRunMin(y) >= needMin) - Number(maxRunMin(x) >= needMin) ||
            gap(y) - gap(x) ||
            Number(y.weekday === prefs.qualityWeekday) - Number(x.weekday === prefs.qualityWeekday) ||
            x.idx - y.idx,
        )[0] as Day;
        qualityType = pickType(qualityDay);
        // Max test instead of the quality session when one is due (never added on top).
        const testDue =
          prefs.allowTests !== false &&
          (b >= 1 || inBlocks) &&
          (recovery.status === 'ok' || pastTired) &&
          (inBlocks || qualityDay.phase === 'base' || qualityDay.phase === 'aerobic_development') &&
          // With a race ahead the test goes in a lighter week: run rested, and no key session is displaced.
          (week === null || week.focus === 'test') &&
          !prior.some((p) => p.sessionType === 'test' && diffDays((qualityDay as Day).date, p.date) < testGapDays) &&
          (load.lastMaxTestDate === null || diffDays(qualityDay.date, load.lastMaxTestDate) >= testGapDays) &&
          load.lastHeavyLegsDate !== qualityDay.date &&
          load.lastHeavyLegsDate !== addDays(qualityDay.date, -1);
        const gate = testDue ? testReadiness(load, input.checkIns, qualityDay.date, start, rules) : null;
        if (gate?.ok) qualityType = 'test';
        else if (gate) notes.push(reason('test_not_ready', `Test ajornat: ${gate.missing.map((m) => m.text).join('; ')}.`, RULE_IDS.testGate));
        if (qualityType && SESSION_LIBRARY[qualityType].isHard) {
          pendingHigh.add(qualityDay.date); // conservative until the final type is known
          refreshHard();
        }
        placedRuns.push({ day: qualityDay, role: 'quality' });
        slots--;
      } else {
        notes.push(reason('quality_skipped', 'Sense sessió de qualitat aquesta setmana: cap dia respecta recuperació i separació entre sessions exigents.', RULE_IDS.noConsecutiveHard));
      }
    }

    // 2c. easy days: spread away from other runs
    while (slots > 0) {
      const open = capable().filter((d) => !placedRuns.some((p) => p.day === d));
      if (open.length === 0) break;
      // Days whose seven-day window is already full are the last choice.
      const fitting = open.filter((d) => windowRoomM(d) >= usefulM);
      const cands = fitting.length > 0 ? fitting : open;
      // Built again in the middle of a season: the next run counts from the last one really run, and
      // the first good day wins. Otherwise each new plan would put today's run off once more.
      const again = resumed && b === 0;
      const ranIdx = again ? [1, 2].filter((k) => (load.runByDate[addDays(start, -k)] ?? 0) > 0).map((k) => -k) : [];
      const runDates = [...ranIdx, ...placedRuns.map((p) => p.day.idx), ...block.filter((d) => d.items.some((i) => i.kind === 'run')).map((d) => d.idx)];
      const spread = (d: Day) => (runDates.length ? Math.min(...runDates.map((i) => Math.abs(i - d.idx))) : 7);
      // Leave the gym days free while the gym still needs them; then spread the runs, avoid the
      // day after the long run and the usual leg-strength day (PREF-001: legs give way first).
      const gymNeeded = prefs.allowDoubles ? 0 : Math.round(prefs.gymSessionsPerWeek.min);
      const gymFree = cands.filter((d) => d.gymWins.length > 0).length;
      const costsGym = (d: Day) => Number(d.gymWins.length > 0 && gymFree <= gymNeeded);
      const afterLong = (d: Day) => Number(longDay !== null && d.date === addDays(longDay.date, 1));
      const pick = cands.slice().sort((x, y) => costsGym(x) - costsGym(y) || Math.min(2, spread(y)) - Math.min(2, spread(x)) || afterLong(x) - afterLong(y) || (again ? x.idx - y.idx : 0) || spread(y) - spread(x) || Number(legsWeekdays.has(x.weekday)) - Number(legsWeekdays.has(y.weekday)) || x.idx - y.idx)[0] as Day;
      placedRuns.push({ day: pick, role: 'easy' });
      slots--;
    }

    // 2d. distances
    const addRun = (d: Day, spec: RunSessionSpec, reasons: Reason[]) => {
      const window = findSlot(d.windows, spec.estDurationMin, busyOf(d.items));
      if (!window) return false;
      d.items.push(runItem(d.date, d.phase, spec, window, [reason(`phase.${d.phase}`, PHASE_TEXT[d.phase], RULE_IDS.phases), ...reasons]));
      return true;
    };
    const capReason = (dist: number): Reason[] =>
      dist >= cap - 150
        ? [reason('session_cap', `Distància limitada per no superar en més d’un ${rules.load.sessionSpike.thresholdPct} % la sessió més llarga recent (${formatDistance(cap)}). És un avís configurable, no un llindar universal.`, RULE_IDS.sessionSpike)]
        : [];
    const cautionReason: Reason[] =
      cautious ? [reason('recovery_caution', 'Volum reduït per recuperació pobra o dolor moderat.', RULE_IDS.painNoHard)] : [];
    let remaining = budget;
    let longM = 0;
    let longNonLow = 0;
    let blockMax = 0;

    const goalPace = workingPace;
    /** Goal-pace sessions follow the week's dose; the taper keeps short blocks at goal pace. */
    /** Race-pace work of the last two weeks: it goes by the day of the session, not by the week it was planned in (HEUR-017). */
    const taperDoseMin = (toRace: number | null): number => (inBlocks && toRace !== null && toRace > 0 && toRace < T.phases.taperMaxDays ? T.goalPace.taperMin.early : Infinity);
    /** Minutes of work the last sessions allow, when the season asks for more. */
    const allowed = dose.get(b)?.workMin ?? Infinity;
    const doseOf = (type: RunSessionType): { maxRepMin?: number; maxWorkMin?: number; raceZone?: 'goal' } => {
      if (type === 'tempo' && inBlocks && week && week.buildWeeksLeft !== null) return { maxWorkMin: Math.min(allowed, week.thresholdMin ?? T.season.threshold.startMin) };
      if (goalPace === null) return {};
      const limit = goalRepLimit(goalPace, input.fitness?.thresholdPaceSPerKm, rules);
      if (type === 'taper') return { raceZone: 'goal', maxRepMin: Math.max(2, limit.maxRepMin) };
      if (type === 'goal_pace') return { maxRepMin: limit.maxRepMin, maxWorkMin: Math.min(allowed, taperDoseMin(qualityDay?.daysToRace ?? null), limit.maxTotalMin, Math.max(week?.goalPaceMin ?? 0, 6)) };
      return {};
    };
    /** Distance of the shortest key session worth doing that week: what the long run has to leave free. */
    const keyFloorM = (w: SeasonWeek, phase: PlanPhase): number => {
      const share = T.season.keyFloorShare[phase === 'specific' ? 'specific' : 'build'];
      // Work near threshold goes on growing: never under the last session, and up from the shortest one.
      const last = lastKeyWorkMin();
      const keep = w.thresholdMin && last !== null ? (last <= T.outcomes.minKeyMin ? 1 : Math.min(1, last / w.thresholdMin)) : 0;
      return keyRoomNeededM(w, Math.max(share, keep));
    };
    /** Work of the last session near threshold before this week, planned or done. */
    const lastKeyWorkMin = (): number | null => {
      const near = (d: LocalDate) => d < first.date && diffDays(first.date, d) <= 14;
      const planned = [...prior, ...days.flatMap((d) => d.items)].filter((i) => i.kind === 'run' && i.run?.type === 'tempo' && near(i.date) && i.blockedBySafety !== true).map((i) => ({ date: i.date, work: workMinutes(i) }));
      // What was done counts over what was planned; a session that did not happen counts for nothing.
      const done = (input.outcomes ?? []).filter((o) => o.isKey && near(o.date) && o.workMin > 0);
      const ok = (o: SessionOutcome) => o.status === 'done' || o.status === 'borderline' || o.status === 'unknown';
      const known = planned.filter((p) => !done.some((o) => o.date === p.date && !ok(o))).sort((a, b) => a.date.localeCompare(b.date));
      return known.length > 0 ? (known[known.length - 1] as { work: number }).work : null;
    };
    /** Distance of the key session of a week with a share of its dose. */
    const keyRoomNeededM = (w: SeasonWeek, share: number): number => {
      // The test of the outline may have been turned down (SAFE-009): then the week has a shorter session.
      const type: RunSessionType = w === week && w.focus === 'test' && qualityType !== null && qualityType !== 'test' ? 'tempo' : w.focus === 'goal_pace' || (w.focus === 'taper' && goalPace !== null) ? 'goal_pace' : w.focus === 'faster' ? 'intervals' : w.focus === 'test' ? 'test' : 'tempo';
      const least = (dose: number) => Math.min(dose, Math.max(T.outcomes.minKeyMin, dose * share));
      const work = type === 'goal_pace' && goalPace !== null ? { maxWorkMin: least(Math.min(allowed, taperDoseMin(qualityDay?.daysToRace ?? null), w.goalPaceMin ?? 0)), maxRepMin: goalRepLimit(goalPace, input.fitness?.thresholdPaceSPerKm, rules).maxRepMin } : w.thresholdMin ? { maxWorkMin: least(Math.min(allowed, w.thresholdMin)) } : { maxNonLowMinutes: T.outcomes.minKeyMin };
      return buildRunSession(type, { paces: pc.paces, easyPaceSPerKm: pc.easyPaceSPerKm, maxMinutes: 120, ...(type === 'test' ? { testDistanceM: w.testDistanceM ?? T.tests.distanceM } : { ...T.shortWarmup, ...work }), rules })?.estDistanceM ?? 0;
    };
    /** The test of the week: the longest distance that fits, with a shorter warm-up if needed. */
    const buildTest = (maxDistanceM: number): RunSessionSpec | null => {
      const wanted = week?.testDistanceM ?? T.tests.distanceM;
      for (const testDistanceM of wanted > T.tests.distanceM ? [wanted, T.tests.distanceM] : [wanted]) {
        for (const around of testDistanceM > T.tests.distanceM ? [{}, T.shortWarmup] : [{}]) {
          const spec = buildRunSession('test', { paces: pc.paces, easyPaceSPerKm: pc.easyPaceSPerKm, maxMinutes: maxRunMin(qualityDay as Day), maxDistanceM, testDistanceM, ...around, rules });
          if (spec) return spec;
        }
      }
      return null;
    };
    const estWeekMin = ((Math.max(weekBudget, 0) / 1000) * pc.easyPaceSPerKm) / 60;

    if (longDay) {
      // Back from a break, while there is no key session yet: the long run takes the share that lets it grow again.
      const share = weekBudget < Math.min(regainToM(input, rules) ?? 0, T.quality.minWeeklyM) ? T.longRunMaxShare : runDays >= 4 ? T.longRunShare.fourRuns : T.longRunShare.threeRuns;
      // The long run follows the season outline (or the usual long run when there is no race)
      // instead of only a share of the week. Limits: half of the week, the step over the
      // longest completed run, time, and the day's window.
      // Second week back after a gap: the long run starts again from a share of the longest one.
      const back = conservative && !disrupted && keptWeekM !== null && refLongest !== null ? (refLongest * T.return.returnWeekPct) / 100 : 0;
      const wantedLong = conservative || disrupted ? back : (week?.longRunM ?? load.usualLongRunM ?? 0);
      const byShare = weekBudget * share * (week?.recoveryWeek ? T.season.recoveryLongFactor : 1);
      let target = Math.min(Math.max(byShare, Math.min(wantedLong, weekBudget * (longDay.phase === 'specific' ? T.longRunMaxShareSpecific : T.longRunMaxShare))), Math.max(budget, 0), longCap, (T.maxLongRunMinutes * 60 * 1000) / pc.easyPaceSPerKm, winCap(longDay));
      if (longDay.phase === 'taper' && refLongest) target = Math.min(target, refLongest * T.taper.longRunShareOfLongest);
      if (longDay.phase === 'taper' && qualityDay && qualityType) {
        // In the taper the number of runs is kept (HEUR-020): the long run leaves room for an easy run.
        const key = buildRunSession(qualityType, { paces: pc.paces, easyPaceSPerKm: pc.easyPaceSPerKm, maxMinutes: maxRunMin(qualityDay), maxDistanceM: cap, ...doseOf(qualityType), rules });
        const least = week ? Math.min(key?.estDistanceM ?? 0, keyFloorM(week, 'specific')) : (key?.estDistanceM ?? 0);
        const room = budget - least - usefulM;
        if (room >= usefulM) target = Math.min(target, room);
      }
      if (qualityType === 'test' && qualityDay) {
        // The long run gives way to the test only. It is shaved a little when that leaves one
        // useful easy run; otherwise the week has one easy run less.
        const test = buildTest(cap);
        const room = test ? budget - test.estDistanceM : 0;
        const shaved = Math.max(target * T.testWeekLongKeep, Math.min(target, room - usefulM));
        if (room >= T.minRunM) target = room - shaved >= usefulM * 0.85 ? shaved : Math.min(target, room);
      }
      if (qualityType !== 'test' && week) {
        // The long run goes first: it only leaves room for a useful easy run and the shortest key session worth doing.
        const others = placedRuns.filter((p) => p.role === 'easy').length > 0 ? usefulM : 0;
        const room = budget - others - (qualityDay ? keyFloorM(week, longDay.phase) : 0);
        target = Math.min(target, Math.max(room, target * T.rolling.longKeepShare));
      }
      target = floor100(target);
      const goalFinishMin = longDay.phase === 'specific' && (recovery.status === 'ok' || pastTired) ? (week?.longRunGoalPaceMin ?? 0) : 0;
      const spec = target >= T.minRunM ? buildRunSession('long', { paces: pc.paces, easyPaceSPerKm: pc.easyPaceSPerKm, targetDistanceM: target, maxMinutes: maxRunMin(longDay), minMinutes, goalFinishMin, rules }) : null;
      const rs: Reason[] = [
        longDay.weekday === prefs.longRunWeekday
          ? reason('long_preferred_day', 'Tirada llarga al dia preferit.', RULE_IDS.longRunWeekday)
          : reason('long_moved', 'Tirada llarga moguda del dia preferit per disponibilitat o separació entre sessions exigents.', RULE_IDS.longRunWeekday),
        goalFinishMin >= 5
          ? reason('long_goal_finish', `Tirada llarga suau amb uns ${goalFinishMin} min a ritme objectiu cap al final, per practicar-lo amb les cames cansades.`, RULE_IDS.longRunEasy)
          : reason('long_easy', 'Tirada llarga a ritme suau: creix a poc a poc des del que has fet fins ara.', RULE_IDS.longRunEasy),
        ...(week?.recoveryWeek ? [reason('recovery_week', 'Setmana més lleugera abans de tornar a augmentar.', RULE_IDS.season)] : []),
        ...(target > cap + 50 ? [reason('long_provisional', 'És provisional: compta que facis la tirada llarga d’abans. Si queda més curta, aquesta també.', RULE_IDS.longRunCeiling)] : capReason(target)),
        ...cautionReason,
      ];
      if (spec && addRun(longDay, spec, rs)) {
        longM = spec.estDistanceM;
        longNonLow = spec.intensityMinutes.moderate + spec.intensityMinutes.high;
        remaining -= longM;
        blockMax = Math.max(blockMax, longM);
      } else {
        pendingHard.delete(longDay.date);
        refreshHard();
        // The day stays a run day, as an easy run.
        const entry = placedRuns.find((p) => p.day === longDay);
        if (entry) entry.role = 'easy';
        longDay = null;
      }
    }

    const easyEntries = () => placedRuns.filter((p) => p.role === 'easy');
    let qualitySpec: RunSessionSpec | null = null;
    if (qualityDay && qualityType) {
      // One useful easy run is kept; the others give way to the key session of the week.
      const reserveAll = easyEntries().length * usefulM;
      const reserveOne = Math.min(1, easyEntries().length) * usefulM;
      const tryBuild = (type: RunSessionType, nonLowCap: number, easyReserveM: number, short = false) =>
        type === 'test' ? buildTest(Math.min(cap, remaining - easyReserveM)) : buildRunSession(type, {
          paces: pc.paces,
          easyPaceSPerKm: pc.easyPaceSPerKm,
          maxMinutes: maxRunMin(qualityDay as Day),
          maxDistanceM: Math.min(cap, remaining - easyReserveM),
          ...(short && SESSION_LIBRARY[type].warmupMin > T.shortWarmup.warmupMin ? T.shortWarmup : {}),
          maxNonLowMinutes: nonLowCap,
          ...doseOf(type),
          rules,
        });
      const nonLowCap = Math.max(0, T.quality.maxNonLowShare * estWeekMin * 0.9 - longNonLow);
      const chain: RunSessionType[] = qualityType === 'test' ? ['test', 'tempo', 'progressive'] : qualityType === 'progressive' || qualityType === 'taper' ? [qualityType] : [qualityType, 'progressive'];
      for (const type of chain) {
        const nonLow = type === 'test' ? Infinity : nonLowCap;
        const work = (s: RunSessionSpec | null) => (s ? s.intensityMinutes.moderate + s.intensityMinutes.high : 0);
        const best = (reserveM: number) => {
          const full = tryBuild(type, nonLow, reserveM);
          // A short warm-up is used only when it leaves room for more of the actual work.
          const brief = type === 'test' ? null : tryBuild(type, nonLow, reserveM, true);
          return brief && work(brief) > work(full) ? brief : full;
        };
        // First with every easy run; if the key session falls short, with a single one.
        // A dose that was already lowered to what the runner has handled is not lowered again.
        const want = Math.min(nonLow, doseOf(type).maxWorkMin ?? 0) * (allowed < Infinity ? 1 : 0.8);
        const first = best(reserveAll);
        // The distance of the test is what the season counts on: an easy run gives way before it does.
        const wholeTest = type !== 'test' || Math.max(0, ...(first?.blocks ?? []).map((x) => x.workDistanceM ?? 0)) >= (week?.testDistanceM ?? T.tests.distanceM);
        const second = first && wholeTest && work(first) >= want ? null : best(reserveOne);
        qualitySpec = second && work(second) > work(first) ? second : first;
        if (type === 'test' && !wholeTest) {
          const whole = (s: RunSessionSpec | null) => Math.max(0, ...(s?.blocks ?? []).map((x) => x.workDistanceM ?? 0)) >= (week?.testDistanceM ?? T.tests.distanceM);
          for (const keep of [reserveOne * 0.85, 0]) {
            if (whole(qualitySpec)) break;
            const longer = best(keep);
            if (longer && (!qualitySpec || whole(longer))) qualitySpec = longer;
          }
        }
        if (qualitySpec) break;
      }
      pendingHigh.delete(qualityDay.date);
      if (qualitySpec && SESSION_LIBRARY[qualitySpec.type].isHard) {
        if (qualitySpec.type === 'intervals' || qualitySpec.type === 'test') pendingHigh.add(qualityDay.date);
        else pendingHigh.add(qualityDay.date);
      }
      refreshHard();
      if (!qualitySpec) {
        const entry = placedRuns.find((p) => p.day === qualityDay);
        if (entry) entry.role = 'easy';
        notes.push(reason('quality_downgraded', 'La sessió de qualitat no hi cap (temps, volum o límit de distància): es fa rodatge suau.', RULE_IDS.intensityDistribution));
        qualityDay = null;
      } else {
        remaining -= qualitySpec.estDistanceM;
      }
    }

    // easy runs share what is left
    let easies = easyEntries();
    const built: Array<{ day: Day; spec: RunSessionSpec }> = [];
    while (easies.length > 0) {
      built.length = 0;
      const per = remaining / easies.length;
      // Fewer, useful easy runs rather than several tiny ones, as long as three runs remain.
      const runsNow = easies.length + lockedRuns.length + (longDay ? 1 : 0) + (qualitySpec ? 1 : 0);
      const need = tiny ? T.minRunM : runsNow > 3 ? usefulM : Math.min(usefulM, easyFloorM);
      // A little over the week's volume rather than a run too short to be worth it, as long as the week grows no more than usual.
      const lift = Math.max(0, baseWeekly * Math.pow(1 + T.weeklyGrowthTargetPct, b + 1) - weekBudget) / easies.length;
      let ok = per >= need || (runsNow <= 3 && per >= need * 0.75 && need > T.minRunM);
      if (ok) {
        for (const e of easies) {
          const longRef = longM || Math.max(0, ...lockedRuns.filter((r) => r.sessionType === 'long').map((r) => r.distanceM ?? 0)) || (longDay === null && totalRuns > 1 ? (week?.longRunM ?? 0) : 0);
          const lastDays = e.day.phase === 'taper' && e.day.daysToRace !== null && e.day.daysToRace <= 7 ? Math.max(shortestM, (reference * T.taper.finalWeekFactor) / runDays) : Infinity;
          // An easy run stays clearly shorter than what counts as a long run: it must not cost the next day its session.
          const limit = Math.min(Math.max(per, Math.min(need, per + lift)), lastDays, cap, (rules.fitness.classification.longRunMinMin * 0.9 * 60 * 1000) / pc.easyPaceSPerKm, longRef > 0 ? Math.max(shortestM, longRef * (runsNow === 2 ? 1 : T.easyVsLongMaxShare)) : Infinity, winCap(e.day));
          const target = floor100(limit);
          const type: RunSessionType = e.day.phase === 'post_race' ? 'recovery' : 'easy';
          const spec = target >= T.minRunM ? buildRunSession(type, { paces: pc.paces, easyPaceSPerKm: pc.easyPaceSPerKm, targetDistanceM: target, maxMinutes: maxRunMin(e.day), minMinutes, rules }) : null;
          if (!spec) {
            // This day cannot host even a minimal run: drop it and retry.
            easies = easies.filter((x) => x !== e);
            ok = false;
            break;
          }
          built.push({ day: e.day, spec });
        }
        if (ok) break;
      } else {
        if (L === 7 && runsNow > 3 && !hasRace && b * 7 + 7 <= horizon) short.add(b); // lay the week out again with one run less
        easies = easies.slice(0, -1);
      }
    }
    if (easies.length === 0) built.length = 0;

    // intensity distribution guard: shrink or drop quality if low intensity would not predominate
    if (qualityDay && qualitySpec && qualitySpec.type !== 'test') {
      const lowShare = (q: RunSessionSpec) => {
        const im = { low: q.intensityMinutes.low, non: q.intensityMinutes.moderate + q.intensityMinutes.high };
        for (const x of built) im.low += x.spec.estDurationMin;
        const longRun = longM > 0 ? longDay?.items.find((i) => i.kind === 'run')?.run : null;
        if (longRun) {
          im.low += longRun.intensityMinutes.low;
          im.non += longRun.intensityMinutes.moderate + longRun.intensityMinutes.high;
        }
        for (const lr of lockedRuns) {
          im.low += lr.run ? lr.run.intensityMinutes.low : lr.durationMin;
          im.non += lr.run ? lr.run.intensityMinutes.moderate + lr.run.intensityMinutes.high : 0;
        }
        return im.low / (im.low + im.non);
      };
      let capNon = qualitySpec.intensityMinutes.moderate + qualitySpec.intensityMinutes.high;
      const minLow = 1 - T.quality.maxNonLowShare - 0.02;
      while (qualitySpec && lowShare(qualitySpec) < minLow) {
        capNon *= 0.8;
        const smaller: RunSessionSpec | null = buildRunSession(qualitySpec.type, {
          paces: pc.paces,
          easyPaceSPerKm: pc.easyPaceSPerKm,
          maxMinutes: maxRunMin(qualityDay),
          maxDistanceM: qualitySpec.estDistanceM,
          maxNonLowMinutes: capNon,
          ...doseOf(qualitySpec.type),
          warmupMin: qualitySpec.warmupMin,
          cooldownMin: qualitySpec.cooldownMin,
          rules,
        });
        if (!smaller) {
          // Replace by an easy run of the same distance.
          const easySpec = buildRunSession('easy', { paces: pc.paces, easyPaceSPerKm: pc.easyPaceSPerKm, targetDistanceM: floor100(Math.min(qualitySpec.estDistanceM, cap, winCap(qualityDay))), maxMinutes: maxRunMin(qualityDay), rules });
          pendingHard.delete(qualityDay.date);
          pendingHigh.delete(qualityDay.date);
          refreshHard();
          if (easySpec) built.push({ day: qualityDay, spec: easySpec });
          notes.push(reason('quality_downgraded_distribution', 'Sessió de qualitat convertida en rodatge suau perquè la baixa intensitat predomini.', RULE_IDS.intensityDistribution));
          qualitySpec = null;
          qualityDay = null;
          break;
        }
        qualitySpec = smaller;
      }
    }
    if (qualityDay && qualitySpec) {
      const isTest = qualitySpec.type === 'test';
      const rs: Reason[] = [
        isTest
          ? reason('test_due', 'Test per recalibrar ritmes i predicció: substitueix la sessió de qualitat, no s’hi afegeix ni desplaça cap descans.', RULE_IDS.realRestDay)
          : reason('one_quality', 'Una sessió principal de qualitat per setmana; la resta és suau.', RULE_IDS.oneQualityPerWeek),
        ...(qualitySpec.type === 'goal_pace' && goalPace !== null
          ? [racePace.basis === 'form'
            ? reason('form_pace', `Blocs al ritme de cursa que pots fer ara (${formatPace(goalPace)}). L’objectiu no canvia: el ritme s’hi acosta a mesura que millores.`, RULE_IDS.goalPace)
            : reason('goal_pace', `Blocs al ritme del teu objectiu (${formatPace(goalPace)}). El temps a aquest ritme creix fins abans de l’afinament.`, RULE_IDS.goalPace)]
          : []),
        ...(qualitySpec.type === 'intervals' && week?.focus === 'faster'
          ? [reason('faster_work', 'Repeticions curtes més ràpides que el ritme de cursa, perquè el ritme objectiu costi menys.', RULE_IDS.intensityDistribution)]
          : []),
        ...(week?.recoveryWeek && !isTest ? [reason('recovery_week', 'Setmana més lleugera abans de tornar a augmentar.', RULE_IDS.season)] : []),
        ...(isTest ? [reason('test_provisional', 'És provisional: es confirma el dia abans, si no tens cap molèstia i has pogut córrer amb normalitat.', RULE_IDS.testGate)] : []),
        reason('hard_spacing', 'Separada d’altres sessions exigents.', RULE_IDS.noConsecutiveHard),
        ...(dose.has(b) && !isTest ? [(dose.get(b) as { why: Reason }).why] : []),
      ];
      if (addRun(qualityDay, qualitySpec, rs)) blockMax = Math.max(blockMax, qualitySpec.estDistanceM);
      pendingHard.delete(qualityDay.date);
      pendingHigh.delete(qualityDay.date);
      refreshHard();
    }
    if (longDay) {
      pendingHard.delete(longDay.date);
      refreshHard();
    }
    for (const x of built) {
      const rs: Reason[] = [
        reason('easy_volume', 'Rodatge suau: la baixa intensitat predomina en el volum setmanal.', RULE_IDS.intensityDistribution),
        ...capReason(x.spec.estDistanceM),
        ...cautionReason,
      ];
      if (noHardUntil !== null && x.day.date <= noHardUntil) rs.push(reason('no_hard_window', 'Només suau: finestra de recuperació activa.', RULE_IDS.painNoHard));
      if (addRun(x.day, x.spec, rs)) blockMax = Math.max(blockMax, x.spec.estDistanceM);
    }
    // A missing run is never silent: say which rule or limit took it.
    const runsPlaced = block.filter((d) => d.items.some((i) => i.kind === 'run')).length;
    if (L === 7 && !hasRace && !allPost && runsPlaced < runDays) {
      const day = (x: LocalDate) => `${Number(x.slice(8, 10))}/${Number(x.slice(5, 7))}`;
      const restNeeded = block.some((d) => d.restReserved);
      /** First later week of the outline whose volume holds every run. */
      const usefulAt = (weeklyM: number) => Math.max(T.usefulEasyM, minEasyM(weeklyM, pc.easyPaceSPerKm, rules));
      const fullFrom = (from: number): string => {
        const w = season?.weeks.slice(from + 1).find((x) => x.buildWeeksLeft !== null && x.targetWeeklyM - (x.longRunM ?? 0) - keyRoomNeededM(x, 1) >= (runDays - 2) * usefulAt(x.targetWeeklyM) * 0.9);
        return w ? `. S’hi afegirà quan el volum ho permeti, cap a la setmana del ${day(w.startDate)}` : '';
      };
      const [why, rule] =
        recovery.runningSuspended || (recovery.restUntil !== null && recovery.restUntil >= first.date)
          ? ['la recuperació o el dolor ho desaconsellen', RULE_IDS.painNoHard]
          : (fewer.get(b) ?? 0) > 0 || runsPlaced < placedRuns.length + lockedRuns.length
            ? [`la tirada llarga i la sessió principal van primer i, augmentant el volum amb seguretat, encara no hi cap una altra sortida de ${formatDistance(usefulAt(week?.targetWeeklyM ?? baseWeekly)).replace('.', ',')} o més${fullFrom(b)}`, RULE_IDS.weeklyIncrement]
            : block.some((d) => d.blocked === 'pre_race' || d.blocked === 'post_race_rest')
              ? ['els dies al voltant de la cursa són de descans', RULE_IDS.raceWeekPriority]
              : block.some((d) => d.blocked === 'unavailable' || (d.blocked === null && maxFreeMinutes(d.windows) < T.minRunMinutes))
                ? ['no hi ha prou dies disponibles', RULE_IDS.availability]
                : restNeeded
                  ? ['cal mantenir un dia de descans', RULE_IDS.realRestDay]
                  : ['hi ha sessions bloquejades que ocupen els dies lliures', RULE_IDS.lockedPreserved];
      notes.push(reason('run_days_short', `Del ${day(first.date)} al ${day((block[6] as Day).date)} hi ha ${runsPlaced} sortides en lloc de ${runDays}: ${why}.`, rule, { from: first.date, to: (block[6] as Day).date, placed: runsPlaced, wanted: runDays }));
    }
    for (const lr of lockedRuns) blockMax = Math.max(blockMax, lr.distanceM ?? 0);
    if (hasRace && goal) blockMax = Math.max(blockMax, goal.distanceM);
    maxPlannedM = Math.max(maxPlannedM, blockMax);
  }

  // ── the whole plan against what has really been run and how it went
  {
    const ctx = { paces: pc.paces, easyPaceSPerKm: pc.easyPaceSPerKm, rules };
    const before = days.flatMap((d) => d.items);
    // Days already planned are context: `replan` looks after them.
    const held = before.map((i) => (input.keepUntil && i.date <= input.keepUntil && !i.locked ? { ...i, locked: true } : i));
    const answered = recovery.hold.active ? held : applyOutcomes(held, { outcomes: input.outcomes ?? null, painOn: painBrake(input.checkIns, load, start, runDays, rules)?.lastPain ?? null, today: start, weeklyM: baseWeekly, ctx, ...(inBlocks ? { firstWorkMin: T.season.threshold.startMin } : {}) });
    // The week was split for the whole dose of the season. When the runner is not there yet, it is
    // laid out again for the dose that really fits, so that the rest of its volume is not lost.
    if (recovery.status === 'ok') {
      for (const i of answered) {
        const b = Math.floor(diffDays(i.date, start) / 7);
        const why = i.reasons.find((r) => r.key === 'dose_step' || r.key === 'after_pain_dose' || r.key === 'after_outcome');
        if (why && !dose.has(b) && before.find((x) => x.id === i.id)?.reasons.every((r) => r.key !== why.key)) redo.set(b, { workMin: workMinutes(i), why });
      }
    }
    // Rebuilt in the middle of a season: what is already run this week counts towards its volume.
    // In a week that goes down (taper, lighter week) the days just run hold more than the week asks
    // for: a window that includes them may hold as much as the last seven days did.
    const doneM = sevenDaysM(loadSeries(load, prior, start), addDays(start, -1));
    const targetM = resumed && season ? (x: LocalDate) => Math.max(...season.weeks.filter((w) => w.endDate >= addDays(x, -6) && w.startDate <= x).map((w) => (w.targetWeeklyM * 7) / (diffDays(w.endDate, w.startDate) + 1)), x < addDays(start, 6) ? doneM : 0, T.minRunM) : undefined;
    const kept = (i: PlanItem) => Boolean(input.keepUntil) && i.date <= (input.keepUntil as LocalDate);
    // Easy running of the days already planned gives way before the key session of the new week
    // does (HEUR-018): `replan` shortens the real ones by the same rule.
    const open = answered.map((i) => (kept(i) && i.kind === 'run' && i.sessionType === 'easy' && i.locked && input.lockedItems?.find((x) => x.id === i.id)?.locked !== true ? { ...i, locked: false } : i));
    const fitted = fitRolling(open, { load, past: prior, today: start, end, weeklyM: baseWeekly, ctx, holdUntil: growthHeldUntil(input.outcomes, start, rules), ...(targetM ? { targetM } : {}) });
    // The cap left a small week without one of its easy runs: the week is laid out again with one
    // run less, so that the others carry its volume. Otherwise the same run falls out every week.
    if (recovery.status === 'ok') {
      for (let b = 0; b < blockCount; b++) {
        const block = days.slice(b * 7, b * 7 + 7);
        const open7 = before.filter((i) => i.kind === 'run' && i.date >= (block[0] as Day).date && i.date <= (block[block.length - 1] as Day).date && !kept(i));
        const lost = open7.filter((i) => i.sessionType === 'easy' && !i.locked && !fitted.some((f) => f.id === i.id));
        if (block.length === 7 && (fewer.get(b) ?? 0) < runDays - 2 && lost.length === 1 && open7.length === 3 && !open7.some(isKeyRun) && !block.some((d) => d.daysToRace !== null && d.daysToRace <= 7)) capped.add(b);
      }
    }
    const original = new Map(before.map((i) => [i.id, i]));
    const was = new Map(held.map((i) => [i.id, i]));
    for (const d of days) if (!(input.keepUntil && d.date <= input.keepUntil)) d.items = fitted.filter((i) => i.date === d.date).map((i) => (was.get(i.id) === i ? (original.get(i.id) as PlanItem) : i));
    refreshHard();
  }

  // ── strength, after all runs are known
  /** Sessions the week can hold: the built-in split depends on it; a split of the runner's own does not. */
  const gymRoom = (block: Day[]) => {
    const free = block.filter((d) => !d.blocked && !d.restReserved && !d.lockedDay && d.gymWins.length > 0 && !d.items.some((i) => i.kind === 'strength'));
    const alone = free.filter((d) => !d.items.some((i) => i.kind === 'run')).length;
    const shared = prefs.allowDoubles ? Math.min(T.strength.maxDoublesPerWeek, free.length - alone) : 0;
    return Math.min(alone + shared, Math.round((Math.max(0, prefs.gymSessionsPerWeek.max) * block.length) / 7));
  };
  const S = T.strength;
  const runOf = (d: Day | undefined) => d?.items.find((i) => i.kind === 'run' || i.kind === 'race');
  const isHardRunDate = (date: LocalDate) => {
    const d = dayAt(date);
    if (d) return d.items.some((i) => (i.kind === 'run' || i.kind === 'race') && i.isHard);
    return false;
  };
  const isTestOrRaceDate = (date: LocalDate) => {
    const d = dayAt(date);
    return Boolean(d?.items.some((i) => i.sessionType === 'test' || i.kind === 'race'));
  };
  // Rebuilt in the middle of a week: the strength sessions of the seven days before the plan belong
  // to the week of its first days. The templates go on in turn from them (the ones done there come
  // last, away from the day they were done), and no seven days that start before the plan hold more
  // sessions than the week asks for. A plan without such sessions, or new weeks added after the
  // ones kept (`keepUntil`), are laid out as before.
  const weekCap = Math.max(0, Math.round(prefs.gymSessionsPerWeek.max));
  const earlier = input.keepUntil ? [] : prior.filter((i) => i.kind === 'strength' && i.blockedBySafety !== true && i.date < start && i.date >= addDays(start, -7));
  const lastDone = new Map<string, LocalDate>();
  const doneOn = (items: PlanItem[]) => {
    for (const i of items) if (i.kind === 'strength' && i.strength) lastDone.set(i.strength.templateKey, maxDate(lastDone.get(i.strength.templateKey), i.date) as LocalDate);
  };
  doneOn(earlier);
  /** A seven-day window that starts before the plan and holds `date` is already full. */
  const fullWithEarlier = (date: LocalDate) => {
    for (let from = addDays(date, -6); earlier.length > 0 && from < start; from = addDays(from, 1)) {
      const to = addDays(from, 6);
      const inWindow = earlier.filter((i) => i.date >= from && i.date <= to).length + days.filter((d) => d.date >= from && d.date <= to && d.items.some((i) => i.kind === 'strength')).length;
      if (inWindow >= weekCap) return true;
    }
    return false;
  };
  for (let b = 0; b < blockCount; b++) {
    const block = days.slice(b * 7, b * 7 + 7);
    const L = block.length;
    const target = Math.round((Math.max(0, prefs.gymSessionsPerWeek.max) * L) / 7);
    if (earlier.length > 0 && b > 0) doneOn(days.slice((b - 1) * 7, b * 7).flatMap((d) => d.items));
    let placed = block.filter((d) => d.items.some((i) => i.kind === 'strength')).length;
    let doubles = block.filter((d) => d.items.some((i) => i.kind === 'strength') && d.items.some((i) => i.kind === 'run')).length;
    if (input.keepUntil && (block[L - 1] as Day).date <= input.keepUntil) continue;
    const usedKeys = new Set(block.flatMap((d) => d.items.map((i) => i.strength?.templateKey)));
    const split = prefs.strengthSplit && stableStringify(prefs.strengthSplit) !== stableStringify(DEFAULT_STRENGTH_SPLIT) ? prefs.strengthSplit : strengthSplitFor(placed + gymRoom(block));
    const templates = split.slice(0, Math.max(0, Math.round(prefs.gymSessionsPerWeek.max))).filter((t) => !usedKeys.has(t.key));
    const byDay = [...templates.filter((t) => t.preferredWeekday), ...templates.filter((t) => !t.preferredWeekday)];
    const ordered = earlier.length === 0 ? byDay : [...byDay.filter((t) => !lastDone.has(t.key)), ...byDay.filter((t) => lastDone.has(t.key)).sort((x, y) => (lastDone.get(x.key) as LocalDate).localeCompare(lastDone.get(y.key) as LocalDate))];
    for (const tpl of ordered) {
      if (placed >= target) break;
      const legs = tpl.legsLoad !== 'none' || tpl.muscleGroups.includes('legs');
      interface Cand {
        day: Day;
        duration: number;
        variant: 'full' | 'light';
      }
      const cands: Cand[] = [];
      for (const d of block) {
        if (d.blocked || d.restReserved || d.lockedDay) continue;
        if (d.items.some((i) => i.kind === 'strength')) continue;
        if (d.daysToRace !== null && d.daysToRace >= 0 && d.daysToRace <= S.noStrengthDaysBeforeRace) continue;
        if (d.gymWins.length === 0) continue;
        if (fullWithEarlier(d.date)) continue;
        const run = runOf(d);
        if (run) {
          if (!prefs.allowDoubles || doubles >= S.maxDoublesPerWeek) continue;
          if (run.sessionType === 'long' || run.sessionType === 'test') continue;
          if (legs && run.isHard) continue;
        }
        const free = Math.floor(maxFreeMinutes(d.gymWins, busyOf(d.items)) / 5) * 5;
        const duration = Math.min(tpl.durationMin, free);
        if (duration < S.minMinutes) continue;
        let variant: 'full' | 'light' = 'full';
        if (legs) {
          if (d.daysToRace !== null && d.daysToRace >= 0 && d.daysToRace <= S.noLegsDaysBeforeRace) continue;
          const next = addDays(d.date, 1);
          if (isTestOrRaceDate(next) || isTestOrRaceDate(d.date)) continue;
          if (goal && next === goal.raceDate) continue;
          const reduce = recovery.reduceLegsUntil !== null && d.date <= recovery.reduceLegsUntil;
          const nextHard = isHardRunDate(next) || (next > end && hardDates.has(next));
          const taperWeek = d.phase === 'taper';
          if (reduce || nextHard || taperWeek) variant = 'light';
        }
        cands.push({ day: d, duration, variant });
      }
      if (cands.length === 0) {
        if (legs) notes.push(reason('legs_skipped', 'Sessió de cames omesa aquesta setmana: interferiria amb una sessió exigent, la cursa o la recuperació.', RULE_IDS.heavyLegsBeforeHard));
        continue;
      }
      const hardGap = (d: Day) => {
        for (let k = 1; k <= 3; k++) if (isHardRunDate(addDays(d.date, k))) return k;
        return 4;
      };
      const done = lastDone.get(tpl.key);
      const soon = (d: Day) => Number(done !== undefined && d.date < addDays(done, 7));
      const pick = cands.slice().sort(
        (x, y) =>
          Number(x.variant === 'light') - Number(y.variant === 'light') ||
          soon(x.day) - soon(y.day) ||
          Number(y.day.weekday === tpl.preferredWeekday) - Number(x.day.weekday === tpl.preferredWeekday) ||
          Number(Boolean(runOf(x.day))) - Number(Boolean(runOf(y.day))) ||
          (legs ? hardGap(y.day) - hardGap(x.day) : 0) ||
          y.duration - x.duration ||
          x.day.idx - y.day.idx,
      )[0] as Cand;
      const d = pick.day;
      // HEUR-041: on a shared day the run goes first; legs ≥ 3 h later when availability allows.
      const runToday = d.items.find((i) => i.kind === 'run' && i.window !== null);
      let window: TimeWindow | null = null;
      if (legs && runToday && runToday.window) {
        const gapEnd = Math.min(1440, runToday.window.endMin + S.sameDayMinGapHours * 60);
        window = findSlot(d.gymWins, pick.duration, [...busyOf(d.items), { startMin: 0, endMin: gapEnd }]);
      }
      if (!window && runToday && runToday.window) {
        window = findSlot(d.gymWins, pick.duration, [...busyOf(d.items), { startMin: 0, endMin: runToday.window.endMin }]);
      }
      if (!window) window = findSlot(d.gymWins, pick.duration, busyOf(d.items));
      if (!window) continue;
      let exercises = tpl.exercises.map((e) => ({ ...e }));
      // The planner never prescribes heavy legs: "controlled" (RIR ≥ 3) is moderate, not hard.
      let legsLoad: LegsLoad = legs ? 'moderate' : 'none';
      if (legs) exercises = exercises.map((e) => (e.muscleGroup === 'legs' ? { ...e, rir: Math.max(e.rir, S.controlledLegRir) } : e));
      const rs: Reason[] = [
        d.weekday === tpl.preferredWeekday
          ? reason('strength_template_day', 'Sessió de força al dia habitual de la plantilla.', RULE_IDS.gymSessions)
          : reason('strength_moved', 'Sessió de força col·locada on hi ha gimnàs obert i temps disponible.', RULE_IDS.gymSessions),
      ];
      if (legs && pick.variant === 'light') {
        exercises = lightenLegs(exercises);
        legsLoad = 'light';
        rs.push(reason('legs_light', 'Cames en versió lleugera per no interferir amb la cursa o la recuperació.', RULE_IDS.heavyLegsBeforeHard));
      } else if (legs) {
        rs.push(reason('legs_controlled', 'Cames controlades (RIR ≥ 3, lluny de la fallada), separades de les sessions exigents de cursa.', RULE_IDS.strengthDosing));
      }
      if (pick.duration < tpl.durationMin) {
        const keep = Math.max(2, Math.ceil((exercises.length * pick.duration) / tpl.durationMin));
        exercises = exercises.slice(0, keep);
        rs.push(reason('strength_shortened', 'Sessió escurçada per encaixar en el temps disponible.', RULE_IDS.availability));
      }
      if (d.phase === 'taper') {
        exercises = exercises.map((e) => ({ ...e, sets: Math.max(2, e.sets - 1) }));
        rs.push(reason('strength_taper', 'Menys sèries durant l’afinament.', RULE_IDS.taper));
      }
      if (runOf(d)) {
        doubles++;
        rs.push(reason('double_day', 'Doble sessió puntual (cursa + força), no cada dia.', RULE_IDS.gymSessions));
      }
      d.items.push({
        id: `${d.date}:strength`,
        date: d.date,
        weekday: d.weekday,
        kind: 'strength',
        sessionType: 'strength',
        title: tpl.title,
        durationMin: pick.duration,
        distanceM: null,
        intensity: 'moderate',
        isHard: false,
        legsLoad,
        window,
        run: null,
        strength: { templateKey: tpl.key, muscleGroups: [...tpl.muscleGroups], legsLoad, exercises, estDurationMin: pick.duration },
        phase: d.phase,
        reasons: rs,
        locked: false,
        optional: false,
      });
      placed++;
    }
    if (L === 7 && placed < prefs.gymSessionsPerWeek.min && !block.some((d) => d.blocked === 'race' || d.phase === 'post_race')) {
      const runs = block.filter((d) => d.items.some((i) => i.kind === 'run')).length;
      const full = !prefs.allowDoubles && runs + placed === 6;
      const fit = placed === 1 ? 'hi cap 1 sessió' : `hi caben ${placed} sessions`;
      const text = full
        ? `Cada setmana ${fit} de gimnàs i no ${prefs.gymSessionsPerWeek.min}: amb ${runs} dies de cursa i un de descans la setmana ja és plena. Les sortides tenen prioritat i no es posen dues sessions el mateix dia.`
        : `Només ${fit} de força aquesta setmana (preferència: ${prefs.gymSessionsPerWeek.min}–${prefs.gymSessionsPerWeek.max}).`;
      notes.push(reason('gym_below_min', text, RULE_IDS.gymSessions, { placed, from: (block[0] as Day).date, to: (block[6] as Day).date }));
    }
  }

  return finish();

  function finish(): PlanVersion {
    const items: PlanItem[] = [];
    for (const d of days) {
      if (d.items.length === 0) {
        const rs = [...d.restReasons];
        if (rs.length === 0) {
          if (d.blocked === 'safety') rs.push(reason('rest_heat', 'Cap exercici avui: símptomes d’esgotament per calor.', RULE_IDS.illnessHold));
          else if (d.blocked === 'unavailable') rs.push(reason('rest_unavailable', 'Sense disponibilitat aquest dia.', RULE_IDS.availability));
          else if (d.blocked === 'pre_race') rs.push(reason('rest_pre_race', 'Descans abans de la cursa.', RULE_IDS.raceWeekPriority));
          else if (d.blocked === 'post_race_rest') rs.push(reason('rest_post_race', 'Descans després de la cursa.', RULE_IDS.raceWeekPriority));
          else rs.push(reason('rest_unassigned', 'Dia lliure: no cal omplir-lo.', RULE_IDS.noCompensation));
        }
        d.items.push(restItem(d.date, d.phase, rs));
      }
      items.push(...d.items);
    }
    sortItems(items);
    if (season) notes.push(...season.notes);
    const summary = { ...summarize(items, start, horizon, goal, baseWeekly, runDays, notes, rules, phaseWeekly), anchor: anchorFor(input, conservative, underWay) };
    return {
      id: planId(1, items, input.createdAt),
      version: 1,
      parentId: null,
      createdAt: input.createdAt,
      engineVersion: ENGINE_VERSION,
      rulesVersion: rules.version,
      timezone: input.timezone ?? rules.timezone,
      startDate: start,
      endDate: end,
      items,
      summary,
      advisories,
      events: [],
      reason: 'initial',
    };
  }

}

export type { StrengthTemplate };
