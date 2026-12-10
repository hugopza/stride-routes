import type {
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
  StrengthExercise,
  StrengthTemplate,
  TimeWindow,
  Weekday,
} from './types';
import { DEFAULT_RULES, RULE_IDS } from './rules';
import { WEEKDAYS, addDays, diffDays, maxDate, weekdayOf } from './dates';
import { clone, hashString, stableStringify } from './hash';
import { DEFAULT_STRENGTH_SPLIT, SESSION_LIBRARY, buildRunSession } from './library';
import { evaluateRecovery, sessionDistanceCap } from './load';
import { formatDistance } from './units';
import { ENGINE_VERSION } from './version';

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

/** Taper length individualised by assimilated weekly volume (10–14 days by default). */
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

/** Pace context shared by the generator and the replanner. */
export interface PaceContext {
  easyPaceSPerKm: number;
  paces: Partial<Record<PaceZone, Range | null>>;
  source: 'fitness' | 'load' | 'fallback';
}

export function paceContext(fitness: FitnessProfile | null | undefined, load: LoadSummary, rules: RulesConfig): PaceContext {
  const paces: Partial<Record<PaceZone, Range | null>> = {};
  for (const pr of fitness?.paceRanges ?? []) paces[pr.zone] = pr.paceSPerKm;
  const easy = paces.easy;
  if (easy) return { easyPaceSPerKm: (easy.min + easy.max) / 2, paces, source: 'fitness' };
  if (load.avgRunPaceSPerKm28 !== null && load.avgRunPaceSPerKm28 > 0) {
    // Recent average pace mixes easy and hard running: slow it slightly to estimate easy pace.
    return { easyPaceSPerKm: load.avgRunPaceSPerKm28 * 1.05, paces: {}, source: 'load' };
  }
  return { easyPaceSPerKm: rules.training.fallbackEasyPaceSPerKm, paces: {}, source: 'fallback' };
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
      phase: phaseForDate(ws, goal, baseWeeklyDistanceM, rules),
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
  blocked: 'race' | 'pre_race' | 'post_race_rest' | 'unavailable' | 'safety' | null;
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
 * Deterministic: same input → same plan. Built from real assimilated volume
 * (`input.load`), never from the goal. Safety constraints win over preferences;
 * every item carries the reasons for its placement.
 */
export function generatePlan(input: PlanInput, rules: RulesConfig = DEFAULT_RULES): PlanVersion {
  const T = rules.training;
  const horizon = Math.max(1, Math.round(input.horizonDays ?? T.horizonDays));
  const goal = input.goal ?? null;
  const prefs = input.preferences;
  const load = input.load;
  const start = input.startDate;
  const baseWeekly = load.weeklyAvgRunDistanceM;
  const recovery: RecoveryStatus = evaluateRecovery(input.checkIns, start, rules);
  const pc = paceContext(input.fitness, load, rules);
  const notes: Reason[] = [];
  const advisories: Reason[] = [];
  const prior = input.priorItems ?? [];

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
    days.push({
      idx,
      date,
      weekday: weekdayOf(date),
      avail,
      windows,
      gymWins: strengthWindows(avail),
      phase: phaseForDate(date, goal, baseWeekly, rules),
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
    d.items.push(clone(li));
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
  const returnPct = T.return.returnWeekPct / 100;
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
  const blockCount = Math.ceil(horizon / 7);
  const legsWeekdays = new Set((prefs.strengthSplit ?? DEFAULT_STRENGTH_SPLIT).filter((t) => t.legsLoad !== 'none' || t.muscleGroups.includes('legs')).map((t) => t.preferredWeekday).filter(Boolean));
  const strengthPreferred = new Set((prefs.strengthSplit ?? DEFAULT_STRENGTH_SPLIT).map((s) => s.preferredWeekday).filter(Boolean));

  for (let b = 0; b < blockCount; b++) {
    const block = days.slice(b * 7, b * 7 + 7);
    const L = block.length;
    const first = block[0] as Day;
    const lastIdx = (block[L - 1] as Day).idx;

    // 1. real rest day
    const isNaturalRest = (d: Day) => d.blocked !== null && d.blocked !== 'race' && !d.lockedDay;
    const needBy = lastRestIdx === null ? first.idx + 6 : lastRestIdx + 7;
    const naturals = block.filter(isNaturalRest);
    if (!naturals.some((d) => d.idx <= needBy) && needBy <= lastIdx) {
      const cands = block.filter((d) => d.idx <= needBy && !d.lockedDay && d.blocked === null);
      if (cands.length > 0) {
        const score = (d: Day) => {
          let s = 0;
          if (prevRestWeekday === d.weekday) s -= 100;
          if (d.gymWins.length === 0 && d.weekday !== prefs.longRunWeekday) s -= 50;
          if (d.weekday === prefs.longRunWeekday || d.weekday === prefs.qualityWeekday) s += 100;
          if (strengthPreferred.has(d.weekday)) s += 10;
          if (WEEKDAYS[(WEEKDAYS.indexOf(prefs.longRunWeekday) + 1) % 7] === d.weekday) s -= 20;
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

    // 2. runs
    const lockedRuns = block.flatMap((d) => d.items.filter((i) => i.kind === 'run'));
    const lockedRunM = lockedRuns.reduce((a, r) => a + (r.distanceM ?? 0), 0);
    const reference = Math.max(baseWeekly, T.starterWeeklyM);
    let progressed = recovery.freezeProgression
      ? reference
      : Math.max(baseWeekly * Math.pow(1 + T.weeklyGrowthTargetPct, b + 1), T.starterWeeklyM);
    if (disrupted && b === 0) progressed = Math.max((lastBreak?.preBreakWeeklyM ?? baseWeekly) * returnPct, Math.min(T.starterWeeklyM, reference));
    let budget = 0;
    for (const d of block) {
      let weekly = progressed;
      if (d.phase === 'taper') weekly = reference * (d.daysToRace !== null && d.daysToRace <= 7 ? T.taper.finalWeekFactor : T.taper.earlyFactor);
      else if (d.phase === 'post_race') weekly = reference * T.postRace.volumeFactor;
      budget += weekly / 7;
    }
    budget = budget * recovery.volumeFactor - lockedRunM;

    const capable = () => block.filter((d) => runCapable(d) && !d.items.some((i) => i.kind === 'run'));
    const wanted = Math.max(L >= 4 ? 1 : 0, Math.round((runDays * L) / 7));
    let slots = Math.max(0, Math.min(wanted - lockedRuns.length, capable().length));
    const totalRuns = slots + lockedRuns.length;
    // HEUR-015: ceiling from COMPLETED runs only (planned runs never raise it). No step while
    // progression is frozen or a gap is unconfirmed; after a confirmed break the pre-break run is stale.
    const refLongest = load.longestRun30d?.distanceM ?? null;
    const cap = staleRef
      ? preBreakLongest !== null
        ? Math.max(preBreakLongest * returnPct, T.minRunM)
        : sessionDistanceCap(null, rules)
      : (recovery.freezeProgression || unknownGap) && refLongest
        ? refLongest
        : sessionDistanceCap(refLongest, rules);
    const winCap = (d: Day) => ((Math.floor(maxRunMin(d)) * 60) / pc.easyPaceSPerKm) * 1000;
    const hasRace = block.some((d) => d.blocked === 'race');
    const allPost = block.every((d) => d.phase === 'post_race');
    const placedRuns: Array<{ day: Day; role: 'long' | 'quality' | 'easy' }> = [];

    // 2a. long run
    let longDay: Day | null = null;
    const lockedLong = lockedRuns.some((r) => r.sessionType === 'long');
    if (slots > 0 && totalRuns >= 2 && !lockedLong && !hasRace && !allPost && budget > 0) {
      const cands = capable().filter((d) => canBeHard(d, false) && d.phase !== 'post_race');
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
      slots > 0 &&
      totalRuns >= 3 &&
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
      const pickType = (phase: PlanPhase): RunSessionType | null => {
        if (phase === 'taper') return 'taper';
        if (phase === 'post_race') return null;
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
      const cands = capable().filter((d) => {
        if (placedRuns.some((p) => p.day === d)) return false;
        const type = pickType(d.phase);
        if (type === null) return false;
        if (type === 'taper') return (d.daysToRace === null || d.daysToRace >= 3) && (noHardUntil === null || d.date > noHardUntil);
        return canBeHard(d, true);
      });
      if (cands.length > 0) {
        qualityDay = cands.slice().sort(
          (x, y) =>
            gap(y) - gap(x) ||
            Number(y.weekday === prefs.qualityWeekday) - Number(x.weekday === prefs.qualityWeekday) ||
            x.idx - y.idx,
        )[0] as Day;
        qualityType = pickType(qualityDay.phase);
        // Max test instead of the quality session when one is due (never added on top).
        const testDue =
          prefs.allowTests !== false &&
          b >= 1 &&
          recovery.status === 'ok' &&
          (qualityDay.phase === 'base' || qualityDay.phase === 'aerobic_development') &&
          (load.lastMaxTestDate === null || diffDays(qualityDay.date, load.lastMaxTestDate) >= T.tests.intervalDays) &&
          load.lastHeavyLegsDate !== qualityDay.date &&
          load.lastHeavyLegsDate !== addDays(qualityDay.date, -1);
        if (testDue) qualityType = 'test';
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
      const cands = capable().filter((d) => !placedRuns.some((p) => p.day === d));
      if (cands.length === 0) break;
      const runDates = [...placedRuns.map((p) => p.day.idx), ...block.filter((d) => d.items.some((i) => i.kind === 'run')).map((d) => d.idx)];
      const spread = (d: Day) => (runDates.length ? Math.min(...runDates.map((i) => Math.abs(i - d.idx))) : 7);
      // Tie-break: keep easy runs off the usual leg-strength day (PREF-001: legs give way first).
      const pick = cands.slice().sort((x, y) => spread(y) - spread(x) || Number(legsWeekdays.has(x.weekday)) - Number(legsWeekdays.has(y.weekday)) || x.idx - y.idx)[0] as Day;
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
      recovery.status === 'caution' ? [reason('recovery_caution', 'Volum reduït per recuperació pobra o dolor moderat.', RULE_IDS.painNoHard)] : [];
    let remaining = budget;
    let longM = 0;
    let blockMax = 0;

    if (longDay) {
      const share = totalRuns >= 4 ? T.longRunShare.fourRuns : T.longRunShare.threeRuns;
      let target = Math.min(budget * share, cap, (T.maxLongRunMinutes * 60 * 1000) / pc.easyPaceSPerKm, winCap(longDay));
      if (longDay.phase === 'taper' && refLongest) target = Math.min(target, refLongest * T.taper.longRunShareOfLongest);
      target = floor100(target);
      const spec = target >= T.minRunM ? buildRunSession('long', { paces: pc.paces, easyPaceSPerKm: pc.easyPaceSPerKm, targetDistanceM: target, maxMinutes: maxRunMin(longDay), rules }) : null;
      const rs: Reason[] = [
        longDay.weekday === prefs.longRunWeekday
          ? reason('long_preferred_day', 'Tirada llarga al dia preferit.', RULE_IDS.longRunWeekday)
          : reason('long_moved', 'Tirada llarga moguda del dia preferit per disponibilitat o separació entre sessions exigents.', RULE_IDS.longRunWeekday),
        reason('long_easy', 'Tirada llarga a ritme suau; progressa des del volum realment assimilat.', RULE_IDS.longRunEasy),
        ...capReason(target),
        ...cautionReason,
      ];
      if (spec && addRun(longDay, spec, rs)) {
        longM = spec.estDistanceM;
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
      const estWeekMin = ((Math.max(budget, 0) / 1000) * pc.easyPaceSPerKm) / 60;
      const tryBuild = (type: RunSessionType, nonLowCap: number) =>
        buildRunSession(type, {
          paces: pc.paces,
          easyPaceSPerKm: pc.easyPaceSPerKm,
          maxMinutes: maxRunMin(qualityDay as Day),
          maxDistanceM: Math.min(cap, remaining - easyEntries().length * T.minRunM),
          maxNonLowMinutes: nonLowCap,
          rules,
        });
      const nonLowCap = T.quality.maxNonLowShare * estWeekMin * 0.9;
      const chain: RunSessionType[] = qualityType === 'test' ? ['test', 'tempo', 'progressive'] : qualityType === 'progressive' || qualityType === 'taper' ? [qualityType] : [qualityType, 'progressive'];
      for (const type of chain) {
        qualitySpec = tryBuild(type, type === 'test' ? Infinity : nonLowCap);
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
      let ok = per >= T.minRunM;
      if (ok) {
        for (const e of easies) {
          const limit = Math.min(per, cap, longM > 0 ? longM * T.easyVsLongMaxShare : Infinity, winCap(e.day));
          const target = floor100(limit);
          const type: RunSessionType = e.day.phase === 'post_race' ? 'recovery' : 'easy';
          const spec = target >= T.minRunM ? buildRunSession(type, { paces: pc.paces, easyPaceSPerKm: pc.easyPaceSPerKm, targetDistanceM: target, maxMinutes: maxRunMin(e.day), rules }) : null;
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
        easies = easies.slice(0, -1); // fewer, longer-enough runs instead of many tiny ones
      }
    }
    if (easies.length === 0) built.length = 0;

    // intensity distribution guard: shrink or drop quality if low intensity would not predominate
    if (qualityDay && qualitySpec && qualitySpec.type !== 'test') {
      const lowShare = (q: RunSessionSpec) => {
        const im = { low: q.intensityMinutes.low, non: q.intensityMinutes.moderate + q.intensityMinutes.high };
        for (const x of built) im.low += x.spec.estDurationMin;
        if (longM > 0 && longDay) im.low += longDay.items.find((i) => i.kind === 'run')?.durationMin ?? 0;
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
        reason('hard_spacing', 'Separada d’altres sessions exigents.', RULE_IDS.noConsecutiveHard),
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
    for (const lr of lockedRuns) blockMax = Math.max(blockMax, lr.distanceM ?? 0);
    if (hasRace && goal) blockMax = Math.max(blockMax, goal.distanceM);
    maxPlannedM = Math.max(maxPlannedM, blockMax);
  }

  // ── strength, after all runs are known
  const split = prefs.strengthSplit ?? DEFAULT_STRENGTH_SPLIT;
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
  for (let b = 0; b < blockCount; b++) {
    const block = days.slice(b * 7, b * 7 + 7);
    const L = block.length;
    const target = Math.round((Math.max(0, prefs.gymSessionsPerWeek.max) * L) / 7);
    let placed = block.filter((d) => d.items.some((i) => i.kind === 'strength')).length;
    let doubles = block.filter((d) => d.items.some((i) => i.kind === 'strength') && d.items.some((i) => i.kind === 'run')).length;
    const templates = split.slice(0, Math.max(0, Math.round(prefs.gymSessionsPerWeek.max)));
    const ordered = [...templates.filter((t) => t.preferredWeekday), ...templates.filter((t) => !t.preferredWeekday)];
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
      const pick = cands.slice().sort(
        (x, y) =>
          Number(x.variant === 'light') - Number(y.variant === 'light') ||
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
    if (L === 7 && placed < prefs.gymSessionsPerWeek.min) {
      notes.push(reason('gym_below_min', `Només hi caben ${placed} sessions de força aquesta setmana (preferència: ${prefs.gymSessionsPerWeek.min}–${prefs.gymSessionsPerWeek.max}).`, RULE_IDS.gymSessions, { placed }));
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
    const summary = summarize(items, start, horizon, goal, baseWeekly, runDays, notes, rules);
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
