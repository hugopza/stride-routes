import { addDays, diffDays, WEEKDAYS } from '../src/dates';
import { classifyActivities, dedupeActivities, deriveFitnessProfile, markFatiguedEfforts, normalizeActivities } from '../src/fitness';
import { DEFAULT_PREFERENCES } from '../src/library';
import { computeLoad, evaluateRecovery, plannedDistance } from '../src/load';
import { assessSessions } from '../src/outcomes';
import { predict } from '../src/prediction';
import { isKeyRun, workMinutes } from '../src/rolling';
import { DEFAULT_RULES } from '../src/rules';
import { easyWeekBackOver, generatePlan, givesBackMore } from '../src/training';
import { replan } from '../src/versions';
import { validatePlan } from '../src/validator';
import type { CheckIn, LocalDate, PlanEvent, PlanInput, PlanItem, PlanVersion, Prediction, RaceGoal, RawActivity, WeeklyAvailability, Weekday } from '../src/types';

/** A season lived day by day by a synthetic runner: the plan is followed, missed or failed, and replanned every day. */
export const START = '2031-03-03';
export const HM = 21097.5;

export interface Runner {
  /** First day of the season: START when not given. */
  start?: LocalDate;
  weeks: number;
  /** [days ago, km] of easy running. */
  hist: Array<[number, number]>;
  /** True 10 km time (s). */
  abil: number;
  test?: { ago: number; km: number };
  goal: { distanceM: number; timeS: number | null };
  runs: number;
  gym: number;
  long: Weekday;
  mins: Record<Weekday, number>;
  gymDays: Weekday[];
}

export const everyDay = (m: number, over: Partial<Record<Weekday, number>> = {}) => ({ ...Object.fromEntries(WEEKDAYS.map((w) => [w, m])), ...over }) as Record<Weekday, number>;
export const weeksOf = (n: number, f: (w: number) => Array<[number, number]>): Array<[number, number]> => Array.from({ length: n }, (_, w) => f(w).map(([d, k]) => [w * 7 + d, k] as [number, number])).flat();

/** Small seeded generator: the same season on every run. */
export function rng(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface Day {
  date: LocalDate;
  plan: PlanVersion;
  errors: string[];
  /** Seven-day windows above the cap, in metres over it. */
  over: number;
  /** Highest step of a window over the best seven days of the four weeks before it. */
  jump: number;
  prediction: Prediction;
}

export interface Lived {
  days: Day[];
  /** What was really done, with the planned session behind it. */
  done: Array<{ date: LocalDate; item: PlanItem; distanceM: number; failed: boolean }>;
  race: LocalDate;
  input: PlanInput;
}

export interface LiveOptions {
  seed?: number;
  /** Chance that a session is missed, a key one fails, an answer is left out. */
  miss?: number;
  fail?: number;
  /** Week lost completely (0 = the first). */
  lostWeek?: number;
  /** Days of the season on which the plan is built again from nothing instead of replanned. */
  rebuild?: (n: number) => boolean;
  /** As the app does: when a restriction ends the plan from before a short pause comes back, or a new one is made. */
  app?: boolean;
  failKeys?: number[];
  stopAfter?: number;
  /** Share of the planned distance really run (1 = as planned). */
  share?: (i: PlanItem, n: number) => number;
  /** Sessions the runner never does. */
  skip?: (i: PlanItem) => boolean;
  checkIns?: (n: number, date: LocalDate) => CheckIn[];
  /** Days without running the runner has confirmed. */
  inactivity?: Array<{ from: LocalDate; to: LocalDate }>;
}

export function live(r: Runner, o: LiveOptions = {}): Lived {
  const begin = r.start ?? START;
  const rnd = rng(o.seed ?? 1);
  const race = addDays(begin, Math.round(r.weeks * 7) - 1);
  const threshold = (r.abil * Math.pow(3600 / r.abil, 0.07 / 1.07)) / 10;
  const easy = threshold * 1.27;
  const raws: RawActivity[] = [];
  const add = (date: LocalDate, km: number, sec: number, extra: Partial<RawActivity> = {}) =>
    raws.push({ id: `a${raws.length}`, source: 'demo', sport: 'run', start: `${date}T17:00:00Z`, distance: { value: km, unit: 'km' }, movingTime: Math.round(sec), elapsedTime: Math.round(sec), avgHr: 146, maxHr: 156, ...extra });
  for (const [ago, km] of r.hist) add(addDays(begin, -1 - ago), km, km * easy, { rpe: 4 });
  if (r.test) add(addDays(begin, -1 - r.test.ago), r.test.km, r.abil * Math.pow(r.test.km / 10, 1.07), { avgHr: 178, declaredKind: 'test', declaredEffort: 'max_test', rpe: 10 });
  const goal: RaceGoal = { raceDate: race, distanceM: r.goal.distanceM, targetTimeS: r.goal.timeS };
  const availability = Object.fromEntries(WEEKDAYS.map((w) => [w, r.mins[w] ? { windows: [{ startMin: 1080, endMin: 1080 + r.mins[w] }], gymOpen: r.gymDays.includes(w) } : { windows: [], gymOpen: false }])) as unknown as WeeklyAvailability;
  const preferences = { ...DEFAULT_PREFERENCES, longRunWeekday: r.long, runDaysPerWeek: { min: r.runs, max: r.runs }, gymSessionsPerWeek: { min: r.gym, max: r.gym }, allowDoubles: false };
  const ran = new Map<LocalDate, number>();
  const note = (d: LocalDate, m: number) => ran.set(d, (ran.get(d) ?? 0) + m);
  for (const x of raws) note(String(x.start).slice(0, 10), (x.distance as { value: number }).value * 1000);
  const checkIns: CheckIn[] = [];
  const out: Lived = { days: [], done: [], race, input: null as unknown as PlanInput };
  let plan: PlanVersion | null = null;
  let events: PlanEvent[] = [];
  let keys = 0;
  const kept: Array<{ plan: PlanVersion; flags: string[] }> = [];
  for (let date = begin, n = 0; date <= race && n <= (o.stopAfter ?? Infinity); date = addDays(date, 1), n++) {
    checkIns.push(...(o.checkIns?.(n, date) ?? []));
    const unique = dedupeActivities(normalizeActivities(raws)).kept;
    const aim = { targetDistanceM: goal.distanceM, startedOn: begin };
    // As the app does: what was planned helps to know what a run was.
    const wanted = Object.fromEntries((plan?.items ?? []).flatMap((i) => (i.run && isKeyRun(i) && i.sessionType !== 'test' && i.blockedBySafety !== true && i.date < date ? [[i.date, i.run]] : [])));
    const rough = deriveFitnessProfile(classifyActivities(unique, { asOf: date, planned: wanted }), date, DEFAULT_RULES, aim);
    const seen = markFatiguedEfforts(classifyActivities(unique, { asOf: date, thresholdPaceSPerKm: rough.thresholdPaceSPerKm, planned: wanted }));
    const input: PlanInput = {
      startDate: date,
      createdAt: `${date}T06:00:00Z`,
      goal,
      availability,
      preferences,
      load: computeLoad(seen, date, DEFAULT_RULES, { confirmedInactivity: o.inactivity as never, planned: plan ? plannedDistance(plan.items) : null }),
      ...(o.inactivity ? { confirmedInactivity: o.inactivity as never } : {}),
      fitness: deriveFitnessProfile(seen, date, DEFAULT_RULES, aim),
      checkIns: [...checkIns],
      outcomes: plan ? assessSessions({ items: plan.items.filter((i) => i.date < date), activities: seen, checkIns, asOf: date }) : [],
    };
    let before: PlanVersion | null = null;
    const rec = evaluateRecovery(checkIns, date, DEFAULT_RULES, { runDates: input.load.runDates, runStarts: input.load.runStarts });
    const flags = [rec.hold.active && 'hold', rec.runningSuspended && 'stop', rec.maxRunMinutes !== null && 'max', rec.durationFactor < 1 && 'short', rec.qualityPaused && 'quality', rec.intensityPaused && 'mild', (rec.noHardUntil || rec.reduceLegsUntil) && 'soft'].filter((x): x is string => typeof x === 'string');
    const was = kept[kept.length - 1]?.flags ?? [];
    const lifted = o.app === true && rec.status !== 'stop' && was.some((f) => f !== 'soft' && !flags.includes(f));
    const pause = lifted && flags.length === 0 ? kept.slice().reverse().find((k) => k.flags.length === 0) : undefined;
    if (plan && pause && diffDays(date, pause.plan.startDate) <= 7) {
      const now: PlanVersion = plan;
      plan = { ...pause.plan, id: now.id, version: now.version, items: [...now.items.filter((i) => i.date < date), ...pause.plan.items.filter((i) => i.date >= date)] };
    }
    const again = (from: PlanVersion): PlanVersion => {
      const past: PlanItem[] = from.items.filter((i) => i.date < date);
      const g = generatePlan({ ...input, priorItems: past.filter((i) => i.date >= addDays(date, -7)), anchor: from.summary.anchor ?? null });
      return { ...g, version: from.version + 1, items: [...past, ...g.items] };
    };
    const back: PlanVersion | null = plan && o.app === true && !lifted && rec.status === 'ok' && easyWeekBackOver(input, plan.startDate) ? again(plan) : null;
    if (!plan) plan = generatePlan(input);
    else if (back !== null && givesBackMore(back, plan, date)) plan = back;
    else if ((lifted && !(pause && diffDays(date, pause.plan.startDate) <= 7)) || o.rebuild?.(n)) plan = again(plan);
    else {
      before = plan;
      plan = replan({ previous: plan, events, input, today: date, createdAt: input.createdAt }).version;
    }
    events = [];
    const current: PlanVersion = plan;
    kept.push({ plan: current, flags });
    const errors = validatePlan(current, { availability, preferences, goal, load: input.load, checkIns, today: date, previous: before }).errors.map((e) => `${date} ${e.ruleId} ${e.message}`);
    // Every seven-day window that touches today or a planned day, against the four before it.
    const planned = new Map<LocalDate, number>();
    for (const i of current.items) if (i.kind === 'run' && i.date >= date && i.blockedBySafety !== true) planned.set(i.date, (planned.get(i.date) ?? 0) + (i.distanceM ?? 0));
    const sum = (end: LocalDate) => Array.from({ length: 7 }, (_, k) => addDays(end, -k)).reduce((a, d) => a + (d < date ? (ran.get(d) ?? 0) : (planned.get(d) ?? 0)), 0);
    let over = 0;
    let jump = 0;
    for (let end = date; end <= current.endDate && end < race; end = addDays(end, 1)) {
      // In the first two weeks after nothing at all there is no level to compare with yet.
      const dates = [...new Set([...[...ran.keys()].filter((d) => d < date), ...planned.keys()])].filter((d) => d <= end).sort().reverse();
      const gap = dates.findIndex((d, i) => i + 1 >= dates.length || diffDays(d, dates[i + 1]!) > 28);
      if (gap < 0 || diffDays(end, dates[gap]!) < 14) continue;
      // HEUR-018 (0.6.2): the best seven days in a row of the four weeks before, not only four fixed windows.
      const best = Math.max(...Array.from({ length: 22 }, (_, k) => sum(addDays(end, -7 - k))));
      if (best <= 0) continue;
      // What was already run cannot be undone: only planned metres can be too many.
      const ahead = Array.from({ length: 7 }, (_, k) => addDays(end, -k)).reduce((m, d) => m + (d < date ? 0 : (planned.get(d) ?? 0)), 0);
      if (ahead === 0) continue;
      over = Math.max(over, Math.min(ahead, sum(end) - Math.max(best * 1.2, best + 1500)));
      if (best >= 8000) jump = Math.max(jump, sum(end) / best - 1);
    }
    out.days.push({ date, plan: current, errors, over, jump, prediction: predict({ efforts: seen, targetDistanceM: goal.distanceM, asOf: date, goalTimeS: goal.targetTimeS, raceDate: race, load: input.load, startedOn: begin }) });
    out.input = input;

    for (const i of current.items.filter((x) => x.date === date && x.kind === 'run' && x.blockedBySafety !== true)) {
      const key = i.isHard && i.sessionType !== 'long';
      if (key) keys++;
      if (Math.floor(n / 7) === o.lostWeek || o.skip?.(i) || rnd() < (o.miss ?? 0)) {
        events.push({ type: 'missed', date, itemId: i.id });
        continue;
      }
      const failed = key && (o.failKeys?.includes(keys) === true || rnd() < (o.fail ?? 0));
      const share = failed ? 0.65 : (o.share?.(i, n) ?? 1);
      const m = (i.distanceM as number) * share;
      if (i.sessionType === 'test' && !failed) {
        const km = (i.run!.blocks.find((b) => b.workDistanceM)!.workDistanceM as number) / 1000;
        add(date, km, r.abil * Math.pow(km / 10, 1.07), { avgHr: 176, declaredKind: 'test', declaredEffort: 'max_test', rpe: 10 });
        if (m / 1000 - km > 0.5) add(date, m / 1000 - km, (m / 1000 - km) * easy, { start: `${date}T18:30:00Z`, rpe: 3 });
      } else add(date, m / 1000, i.durationMin * 60 * share, { avgHr: key ? 165 : Math.round(50 + 96 * (easy / ((i.durationMin * 60) / (i.distanceM as number) * 1000))), rpe: failed ? 10 : key ? 7 : 3, stoppedEarly: failed });
      note(date, m);
      out.done.push({ date, item: i, distanceM: m, failed });
    }
  }
  return out;
}

/** What a season offers, measured on several sides at once. No side is enough on its own. */
export interface Profile {
  weeklyKm: number[];
  peakKm: number;
  longestKm: number;
  /** Longest run as a share of the time the race should take. */
  longOverRace: number;
  /** Weeks with a key session, and weeks without any run. */
  keyWeeks: number;
  emptyWeeks: number;
  /** Minutes of threshold or faster work, and of race pace, over the season. */
  thresholdMin: number;
  racePaceMin: number;
  /** Longest block at race pace (min). */
  longestBlockMin: number;
  easyShare: number;
  /** Last whole week before race week over the peak, and race week over the peak. */
  taper: [number, number];
  worstJump: number;
  testKm: number | null;
}

export function profileOf(s: Lived, raceTimeS: number): Profile {
  const weeks = Math.ceil((diffDays(s.race, START) + 1) / 7);
  const weekly = Array.from({ length: weeks }, (_, w) => s.done.filter((d) => Math.floor(diffDays(d.date, START) / 7) === w && d.date < s.race));
  const km = weekly.map((l) => Math.round(l.reduce((a, d) => a + d.distanceM, 0) / 100) / 10);
  const peakKm = Math.max(...km);
  const longs = s.done.filter((d) => d.item.sessionType === 'long');
  const longest = longs.slice().sort((a, b) => b.distanceM - a.distanceM)[0];
  const blocks = s.done.flatMap((d) => d.item.run!.blocks);
  const min = (zones: string[]) => Math.round(blocks.filter((b) => zones.includes(b.zone)).reduce((a, b) => a + b.reps * (b.workMin ?? 0), 0));
  const hard = s.done.reduce((a, d) => a + workMinutes(d.item), 0);
  const all = s.done.reduce((a, d) => a + d.item.durationMin, 0);
  const test = s.done.find((d) => d.item.sessionType === 'test');
  return {
    weeklyKm: km,
    peakKm,
    longestKm: longest ? longest.distanceM / 1000 : 0,
    longOverRace: longest ? (longest.item.durationMin * 60) / raceTimeS : 0,
    keyWeeks: weekly.filter((l) => l.some((d) => d.item.isHard && d.item.sessionType !== 'long')).length,
    emptyWeeks: weekly.filter((l) => l.length === 0).length,
    thresholdMin: min(['threshold', 'interval']),
    racePaceMin: min(['goal']),
    longestBlockMin: Math.max(0, ...blocks.filter((b) => b.zone === 'goal').map((b) => b.workMin ?? 0)),
    easyShare: 1 - hard / all,
    taper: [km[weeks - 2]! / peakKm, km[weeks - 1]! / peakKm],
    worstJump: Math.max(...s.days.map((d) => d.jump)),
    testKm: test ? (test.item.run!.blocks.find((b) => b.workDistanceM)!.workDistanceM as number) / 1000 : null,
  };
}
