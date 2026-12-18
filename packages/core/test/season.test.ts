import { describe, expect, it } from 'vitest';
import { DEFAULT_RULES } from '../src/rules';
import { WEEKDAYS, addDays, diffDays } from '../src/dates';
import { classifyActivities, deriveFitnessProfile, normalizeActivities } from '../src/fitness';
import { computeLoad } from '../src/load';
import { predict } from '../src/prediction';
import { assessSessions } from '../src/outcomes';
import { buildSeason, goalPaceDose, goalPaceRange, goalPaceSPerKm } from '../src/season';
import { generatePlan } from '../src/training';
import { validatePlan } from '../src/validator';
import { replan } from '../src/versions';
import type { CheckIn, PlanInput, PlanItem, PlanVersion, RaceGoal, RawActivity } from '../src/types';
import { AVAIL_A, CREATED_AT, PREFS_A, TODAY, run, syntheticHistory } from './fixtures';

/** Synthetic runner with an uneven recent month: one light week and a few quick runs. */
const unevenHistory = (asOf: string): RawActivity[] =>
  [
    [2, 9], [5, 5], [9, 11.5],
    [13, 6],
    [17, 8], [20, 10],
    [24, 12], [27, 5],
    [33, 9], [38, 7], [45, 8], [52, 6],
  ].map(([back, km]) => run(addDays(asOf, -(back as number)), km as number, '5:40', { declaredKind: 'easy', rpe: 4 }));
const test5k = (asOf: string, time: string) => run(addDays(asOf, -60), 5, '0:00', { avgPace: null, movingTime: time, elapsedTime: time, declaredKind: 'test', declaredEffort: 'max_test', rpe: 10 });

const FOUR_RUNS = { ...PREFS_A, longRunWeekday: 'sun' as const, runDaysPerWeek: { min: 4, max: 4 }, gymSessionsPerWeek: { min: 2, max: 2 } };

function inputFor(raws: RawActivity[], start: string, over: Partial<PlanInput> = {}): PlanInput {
  const asOf = addDays(start, -1);
  const seen = normalizeActivities(raws.filter((r) => String(r.start) <= asOf));
  const first = deriveFitnessProfile(classifyActivities(seen, { asOf }), asOf);
  const acts = classifyActivities(seen, { asOf, thresholdPaceSPerKm: first.thresholdPaceSPerKm });
  return { startDate: start, createdAt: CREATED_AT, goal: null, availability: AVAIL_A, preferences: FOUR_RUNS, load: computeLoad(acts, asOf), fitness: deriveFitnessProfile(acts, asOf), checkIns: [], ...over };
}

/** Lives the plan day by day up to race day, doing exactly what it says. */
function roll(history: RawActivity[], goal: RaceGoal, over: Partial<PlanInput> = {}): { plan: PlanVersion; errors: string[] } {
  const raws = [...history];
  const errors: string[] = [];
  let plan = generatePlan(inputFor(raws, TODAY, { goal, ...over }));
  for (let day = TODAY; day < goal.raceDate; day = addDays(day, 1)) {
    for (const i of plan.items.filter((x) => x.date === day && x.kind === 'run')) {
      if (i.sessionType === 'test') {
        raws.push({ ...test5k(addDays(day, 60), '21:20'), id: `lived-${day}` });
        continue;
      }
      const t = i.durationMin * 60;
      raws.push({ id: `lived-${day}`, source: 'demo', sport: 'Run', start: day, distance: { value: i.distanceM as number, unit: 'm' }, movingTime: t, elapsedTime: t, declaredKind: i.sessionType === 'long' ? 'long' : i.isHard ? 'quality' : 'easy' });
    }
    const today = addDays(day, 1);
    const seen = classifyActivities(normalizeActivities(raws), { asOf: day });
    const input = inputFor(raws, today, { goal, outcomes: assessSessions({ items: plan.items.filter((i) => i.date < today), activities: seen, asOf: today }), ...over });
    const r = replan({ previous: plan, events: [], input, today, createdAt: CREATED_AT });
    errors.push(...validatePlan(r.version, r.validationContext).errors.map((e) => `${today} ${e.ruleId} ${e.message}`));
    plan = r.version;
  }
  return { plan, errors };
}
const goalMin = (i: PlanItem) => (i.run?.blocks ?? []).filter((b) => b.zone === 'goal').reduce((s, b) => s + b.reps * (b.workMin ?? 0), 0);
const weekKm = (p: PlanVersion, from: string) => p.items.filter((i) => i.kind === 'run' && i.date >= from && i.date < addDays(from, 7)).reduce((s, i) => s + (i.distanceM ?? 0), 0);

describe('season: outline built backwards from race day (HEUR-016)', () => {
  const goal: RaceGoal = { raceDate: addDays(TODAY, 83), distanceM: 21097.5, targetTimeS: 5700 };
  const input = inputFor([test5k(TODAY, '21:30'), ...unevenHistory(addDays(TODAY, -1))], TODAY, { goal });
  const season = buildSeason({ startDate: TODAY, goal, load: input.load, easyPaceSPerKm: 350, thresholdPaceSPerKm: 270, runDaysPerWeek: 4 })!;

  it('starts from the usual week, not from a mean dragged down by a light one', () => {
    expect(input.load.usualWeeklyRunDistanceM).toBeGreaterThan(input.load.weeklyAvgRunDistanceM);
    expect(season.startWeeklyM).toBe(input.load.usualWeeklyRunDistanceM);
  });
  it('grows in steps of 10 % at most towards the aim, with lighter weeks and a taper', () => {
    const build = season.weeks.filter((w) => w.buildWeeksLeft !== null);
    let level = season.startWeeklyM;
    for (const w of build.filter((x) => !x.recoveryWeek)) {
      expect(w.targetWeeklyM).toBeLessThanOrEqual(level * 1.1 + 1);
      level = Math.max(level, w.targetWeeklyM);
    }
    expect(build.some((w) => w.recoveryWeek)).toBe(true);
    expect(build[build.length - 1]!.recoveryWeek).toBe(false);
    expect(season.peakWeeklyM).toBeGreaterThan(season.startWeeklyM * 1.4);
    const taper = season.weeks.filter((w) => w.phase === 'taper');
    expect(taper.length).toBeGreaterThanOrEqual(2);
    for (const w of taper) expect(w.targetWeeklyM).toBeLessThan(season.peakWeeklyM * 0.8);
  });
  it('the goal sets the pace and the dose, whatever the recent form; it is never lowered', () => {
    const slow = buildSeason({ startDate: TODAY, goal, load: input.load, easyPaceSPerKm: 350, thresholdPaceSPerKm: 275, runDaysPerWeek: 4 })!;
    expect(slow.goalPaceSPerKm).toBe(season.goalPaceSPerKm);
    expect(goalPaceRange(goal)!.min).toBeLessThan(goalPaceSPerKm(goal)!);
    const doses = [9, 6, 3, 0].map((left) => goalPaceDose(goal, left, false)!);
    expect(doses).toEqual([...doses].sort((a, b) => a - b));
    expect(doses[3]! / doses[0]!).toBeGreaterThan(3);
    expect(goalPaceDose({ ...goal, targetTimeS: null }, 3, false)).toBeNull();
  });
  it('says so when safe steps do not reach the aim, instead of forcing them', () => {
    const near = { ...goal, raceDate: addDays(TODAY, 35) };
    const s = buildSeason({ startDate: TODAY, goal: near, load: input.load, easyPaceSPerKm: 350, thresholdPaceSPerKm: 270, runDaysPerWeek: 4 })!;
    expect(s.peakWeeklyM).toBeLessThan(s.aimWeeklyM);
    expect(s.notes.map((n) => n.key)).toContain('season_limited');
    expect(s.goalPaceSPerKm).toBe(season.goalPaceSPerKm);
  });
  it('tells the runner when the long-run day is too short for the distance', () => {
    const s = buildSeason({ startDate: TODAY, goal, load: input.load, easyPaceSPerKm: 350, thresholdPaceSPerKm: 270, runDaysPerWeek: 4, maxRunMinutes: 80 })!;
    expect(s.peakLongRunM).toBeLessThanOrEqual((80 * 60 * 1000) / 350 + 1);
    expect(s.notes.map((n) => n.key)).toContain('season_long_day');
  });
  it('an extreme goal stays written down, but the work is done at the pace the form supports', () => {
    const extreme = { ...goal, targetTimeS: 4200 };
    const s = buildSeason({ startDate: TODAY, goal: extreme, load: input.load, easyPaceSPerKm: 350, thresholdPaceSPerKm: 270, runDaysPerWeek: 4 })!;
    expect(s.goalPaceSPerKm).toBeCloseTo(4200 / 21.0975, 3);
    expect(s.racePace).toMatchObject({ basis: 'form', goalPaceSPerKm: s.goalPaceSPerKm });
    expect(s.racePace.workingPaceSPerKm!).toBeGreaterThan(s.goalPaceSPerKm! * 1.1);
    expect(s.racePace.workingPaceSPerKm).toBe(season.racePace.formPaceSPerKm);
    expect(Math.max(...s.weeks.map((w) => w.goalPaceMin ?? 0))).toBeLessThanOrEqual(Math.max(...season.weeks.map((w) => w.goalPaceMin ?? 0)));
  });
  it('has checkpoints in date order and no race → no outline', () => {
    expect(season.checkpoints.length).toBeGreaterThanOrEqual(3);
    expect(season.checkpoints.map((c) => c.date)).toEqual(season.checkpoints.map((c) => c.date).sort());
    expect(buildSeason({ startDate: TODAY, goal: null, load: input.load, easyPaceSPerKm: 350, runDaysPerWeek: 4 })).toBeNull();
  });
});

describe('season: a plan lived day by day up to the race', () => {
  const goal: RaceGoal = { raceDate: addDays(TODAY, 83), distanceM: 21097.5, targetTimeS: 5700 };
  const { plan, errors } = roll([test5k(TODAY, '21:30'), ...unevenHistory(addDays(TODAY, -1))], goal);
  const runs = plan.items.filter((i) => i.kind === 'run' && i.date < goal.raceDate);

  it('never breaks a safety rule on the way', () => expect(errors).toEqual([]));
  it('1) capacity first, then race-pace work that progresses', () => {
    const perWeek = Array.from({ length: 12 }, (_, w) => runs.filter((i) => i.date >= addDays(TODAY, w * 7) && i.date < addDays(TODAY, w * 7 + 7)).reduce((s, i) => s + goalMin(i), 0));
    const key = (w: number) => runs.filter((i) => i.date >= addDays(TODAY, w * 7) && i.date < addDays(TODAY, w * 7 + 7)).map((i) => i.sessionType);
    for (let w = 0; w < 5; w++) expect(key(w).some((t) => t === 'tempo' || t === 'intervals'), `week ${w}`).toBe(true);
    expect(Math.max(...perWeek.slice(0, 5))).toBe(0);
    const specific = perWeek.slice(6, 11).filter((m) => m > 0);
    expect(specific.length).toBeGreaterThanOrEqual(3);
    // 30 until 0.5.0: with a quicker easy pace the warm-up takes more of the same kilometres.
    expect(Math.max(...specific)).toBeGreaterThanOrEqual(28);
    expect(Math.max(...specific)).toBeGreaterThanOrEqual(specific[0]!);
  });
  it('2) the long run grows to a distance that prepares for the race', () => {
    const longs = runs.filter((i) => i.sessionType === 'long');
    expect(longs.length).toBeGreaterThanOrEqual(8);
    // About two thirds of the race at least. The step over the longest COMPLETED run (HEUR-015) sets the limit.
    expect(Math.max(...longs.map((i) => i.distanceM!))).toBeGreaterThanOrEqual(21097.5 * 0.65);
    expect(Math.max(...longs.map((i) => i.distanceM!))).toBeGreaterThanOrEqual(longs[0]!.distanceM! * 1.4);
  });
  it('3) some work is faster than goal pace', () => {
    const faster = runs.filter((i) => i.sessionType === 'intervals' || i.sessionType === 'test');
    expect(faster.length).toBeGreaterThanOrEqual(2);
  });
  it('4) easy running between hard sessions', () => {
    const hard = runs.filter((i) => i.isHard).map((i) => i.date).sort();
    for (let k = 1; k < hard.length; k++) expect(diffDays(hard[k]!, hard[k - 1]!)).toBeGreaterThanOrEqual(2);
    expect(runs.filter((i) => i.sessionType === 'easy').length).toBeGreaterThanOrEqual(12);
  });
  it('5) there is a taper', () => {
    const weeks = Array.from({ length: 12 }, (_, w) => weekKm(plan, addDays(goal.raceDate, -7 * (w + 1))));
    const peak = Math.max(...weeks);
    expect(weeks[0]).toBeLessThanOrEqual(peak * 0.6);
    expect(weeks[0]! + weeks[1]!).toBeLessThanOrEqual((weeks[2]! + weeks[3]!) * 0.75);
  });
  it('easy running stays at the easy pace of the current form', () => {
    for (const i of runs.filter((r) => r.sessionType === 'easy')) expect(i.run!.paceSPerKm!.min).toBeGreaterThan(goalPaceSPerKm(goal)! * 1.15);
  });
});

describe('season: other runners', () => {
  const goal = (days: number, targetTimeS: number): RaceGoal => ({ raceDate: addDays(TODAY, days), distanceM: 21097.5, targetTimeS });
  it('beginner: no goal-pace work before there is a base, and no jump in volume', () => {
    const input = inputFor([], TODAY, { goal: goal(84, 7200) });
    const p = generatePlan(input);
    expect(p.items.some((i) => goalMin(i) > 0)).toBe(false);
    for (const [n, w] of p.summary.weeks.entries()) expect(w.runDistanceM).toBeLessThanOrEqual(9000 * Math.pow(1.1, n));
    expect(validatePlan(p, { ...input }).errors).toEqual([]);
  });
  it('high volume: keeps what is already done instead of pulling it down to the aim', () => {
    const { plan, errors } = roll(syntheticHistory(addDays(TODAY, -1), { weeks: 8, weeklyKm: 60, runsPerWeek: 4, easyPace: '5:00', withTest: { daysAgo: 20, km: 10, time: '39:00' } }), goal(56, 5100));
    expect(errors).toEqual([]);
    expect(weekKm(plan, TODAY)).toBeGreaterThan(48000);
    expect(weekKm(plan, TODAY)).toBeLessThanOrEqual(66000);
  });
  it('after a confirmed break: the plain mean, a return week and no quality', () => {
    const input = inputFor(syntheticHistory(addDays(TODAY, -15), { weeks: 6, weeklyKm: 30, runsPerWeek: 4 }), TODAY, { goal: goal(84, 5700), confirmedInactivity: [{ from: addDays(TODAY, -14), to: addDays(TODAY, -1), reason: 'other' } as never] });
    const p = generatePlan(input);
    expect(p.items.some((i) => i.kind === 'run' && i.isHard && i.sessionType !== 'long' && i.date < addDays(TODAY, 7))).toBe(false);
    expect(p.summary.notes.map((n) => n.key)).toContain('rebaseline');
    expect(validatePlan(p, { ...input }).errors).toEqual([]);
  });
  it('pain on a past day followed by an easy run without pain does not stop today’s plan', () => {
    const raws = [test5k(TODAY, '21:30'), ...unevenHistory(addDays(TODAY, -1))];
    const checkIns: CheckIn[] = [
      { date: addDays(TODAY, -4), pain: { location: 'bessó', severity: 3, persistent: false, worsening: false, altersGait: false, risesDuringRun: true } } as CheckIn,
      { date: addDays(TODAY, -1), painFreeRun: true, walkingPainFree: true, symptomFree: true } as CheckIn,
    ];
    const input = inputFor(raws, TODAY, { goal: goal(83, 5700), checkIns });
    const p = generatePlan(input);
    expect(p.items.some((i) => i.kind === 'run' && i.blockedBySafety !== true)).toBe(true);
    expect(validatePlan(p, { ...input }).errors).toEqual([]);
  });
});

describe('weeks after a confirmed break', () => {
  it('never leaves a week without runs when the volume is small', () => {
    const raws = syntheticHistory(addDays(TODAY, -15), { weeks: 6, weeklyKm: 30, runsPerWeek: 4 });
    const { plan, errors } = roll(raws, { raceDate: addDays(TODAY, 84), distanceM: 21097.5, targetTimeS: 5700 }, { confirmedInactivity: [{ from: addDays(TODAY, -14), to: addDays(TODAY, -1), reason: 'other' } as never] });
    expect(errors).toEqual([]);
    for (let w = 0; w < 12; w++) expect(weekKm(plan, addDays(TODAY, w * 7)), `week ${w}`).toBeGreaterThan(0);
  });
});

describe('race week', () => {
  it('a beginner still runs a little in race week, whatever weekday the race is on', () => {
    for (const days of [81, 83, 84]) {
      const race: RaceGoal = { raceDate: addDays(TODAY, days), distanceM: 21097.5, targetTimeS: 7200 };
      const { plan, errors } = roll([], race);
      expect(errors).toEqual([]);
      expect(weekKm(plan, addDays(race.raceDate, -7)), `${days}`).toBeGreaterThan(0);
    }
  });
  it('the last 14 days are two windows that only go down, and the last one is about half of the peak', () => {
    for (const longRunWeekday of ['fri', 'sun'] as const) {
      const race: RaceGoal = { raceDate: addDays(TODAY, 83), distanceM: 21097.5, targetTimeS: 5700 };
      const { plan } = roll([test5k(TODAY, '21:30'), ...unevenHistory(addDays(TODAY, -1))], race, { preferences: { ...FOUR_RUNS, longRunWeekday } });
      const [w0, w1, w2] = [1, 2, 3].map((k) => weekKm(plan, addDays(race.raceDate, -7 * k))) as [number, number, number];
      expect(w1, longRunWeekday).toBeLessThanOrEqual(w2 + 200);
      expect(w0, longRunWeekday).toBeLessThanOrEqual(w2 * 0.6);
    }
  });
});

describe('pain reported on a past day', () => {
  it('without a score it pauses running; once the re-check is clean, easy running returns first', () => {
    const raws = [test5k(TODAY, '21:30'), ...unevenHistory(addDays(TODAY, -1))];
    const goal: RaceGoal = { raceDate: addDays(TODAY, 83), distanceM: 21097.5, targetTimeS: 5700 };
    const pain = { date: addDays(TODAY, -4), pain: { location: 'bessó' } } as CheckIn;
    const live = (checkIns: CheckIn[]) => generatePlan(inputFor(raws, TODAY, { goal, checkIns })).items.filter((i) => i.kind === 'run' && i.blockedBySafety !== true);
    expect(live([pain])).toEqual([]);
    const back = live([pain, { date: addDays(TODAY, -1), walkingPainFree: true, painFreeRun: true } as CheckIn]);
    expect(back.length).toBeGreaterThan(0);
    expect(back.some((i) => i.sessionType === 'test' || i.sessionType === 'intervals' || i.sessionType === 'goal_pace')).toBe(false);
  });
});

describe('four runs and three gym sessions in one week (PREF-001, HEUR-013)', () => {
  // Monday to Sunday: evening minutes and gym access. Fictional runner.
  const MIN = [90, 60, 60, 60, 90, 90, 120];
  const GYM = [true, true, false, true, false, true, false];
  const shape = (min = MIN, gym = GYM) =>
    Object.fromEntries(WEEKDAYS.map((w, i) => [w, { windows: min[i] ? [{ startMin: 18 * 60, endMin: 18 * 60 + (min[i] as number) }] : [], gymOpen: gym[i] as boolean }])) as unknown as PlanInput['availability'];
  const prefs = { ...PREFS_A, longRunWeekday: 'fri' as const, runDaysPerWeek: { min: 4, max: 4 }, gymSessionsPerWeek: { min: 3, max: 3 }, allowDoubles: false };
  const goal: RaceGoal = { raceDate: addDays(TODAY, 83), distanceM: 21097.5, targetTimeS: 5700 };
  const raws = [test5k(TODAY, '21:30'), ...unevenHistory(addDays(TODAY, -1))];
  const over = { availability: shape(), preferences: prefs };
  const week = (p: PlanVersion, from: string) => p.items.filter((i) => i.date >= from && i.date < addDays(from, 7));
  const days = (items: PlanItem[], kind: string) => items.filter((i) => i.kind === kind).map((i) => i.date);

  it('whatever weekday it starts on: the long run first, three runs and three gym sessions while the volume is small, no doubles', () => {
    for (let s = 0; s < 7; s++) {
      const start = addDays(TODAY, s);
      const p = generatePlan(inputFor(raws.map((r) => ({ ...r, start: addDays(String(r.start), s) })), start, { goal: { ...goal, raceDate: addDays(goal.raceDate, s) }, ...over }));
      for (const from of [start, addDays(start, 7)]) {
        const w = week(p, from);
        // HEUR-018: with 9 km done the days before, the first seven days may have room for two only.
        const n = days(w, 'run').length;
        expect(n, `${start} ${from}`).toBeLessThanOrEqual(3);
        expect(n, `${start} ${from}`).toBeGreaterThanOrEqual(from === start ? 2 : 3);
        expect(days(w, 'strength').length, `${start} ${from}`).toBe(3);
        expect(new Set([...days(w, 'run'), ...days(w, 'strength')]).size).toBe(n + 3);
        expect(days(w, 'rest')).toHaveLength(4 - n);
        const long = w.find((i) => i.sessionType === 'long')!;
        const total = w.reduce((a, i) => a + (i.kind === 'run' ? i.distanceM! : 0), 0);
        // The long run is the longest of the week. Since 0.6.2 the cap compares with the best seven days
        // really run, so the first week may hold one more easy run next to it.
        expect(long.distanceM!, `${start} ${from}`).toBe(Math.max(...w.filter((i) => i.kind === 'run').map((i) => i.distanceM!)));
        expect(long.distanceM!, `${start} ${from}`).toBeGreaterThanOrEqual(total * (from === start ? 0.4 : 0.44));
      }
      expect(validatePlan(p, { ...inputFor(raws, start, { goal, ...over }) }).errors).toEqual([]);
      const note = p.summary.notes.find((n) => n.key === 'run_days_short')!;
      expect(note).toMatchObject({ ruleId: 'HEUR-014', params: { placed: 3, wanted: 4 } });
      expect(note.text).toMatch(/la tirada llarga i la sessió principal van primer.*cap a la setmana del \d+\/\d+/);
    }
  });
  it('uses the midweek day without gym for an easy run and does not run the day after the long run', () => {
    const w = week(generatePlan(inputFor(raws, TODAY, { goal, ...over })), TODAY);
    expect(w.find((i) => i.weekday === 'wed')).toMatchObject({ kind: 'run', sessionType: 'easy' });
    expect(w.find((i) => i.weekday === 'sat')?.kind).not.toBe('run');
    expect(w.find((i) => i.weekday === 'fri')?.sessionType).toBe('long');
  });
  it('asking for a fourth run never shortens the long run or the goal-pace work', () => {
    const with3 = roll(raws, goal, { ...over, preferences: { ...prefs, runDaysPerWeek: { min: 3, max: 3 } } }).plan;
    const with4 = roll(raws, goal, over).plan;
    for (let w = 0; w < 10; w++) {
      const from = addDays(TODAY, w * 7);
      const [a, b] = [with3, with4].map((p) => week(p, from));
      const long = (items: PlanItem[]) => Math.max(0, ...items.filter((i) => i.sessionType === 'long').map((i) => i.distanceM!));
      const test = b!.some((i) => i.sessionType === 'test');
      if (!test) expect(long(b!), `week ${w}`).toBeGreaterThanOrEqual(long(a!) * 0.98);
    }
  });
  it('lived to race day: no safety error, the fourth run comes in when it fits, gym gives way, no jump', () => {
    const { plan, errors } = roll(raws, goal, over);
    expect(errors).toEqual([]);
    const km: number[] = [];
    const counts: number[] = [];
    for (let w = 0; w < 10; w++) {
      const items = week(plan, addDays(TODAY, w * 7));
      const n = days(items, 'run').length;
      counts.push(n);
      expect(days(items, 'strength').length, `week ${w}`).toBe(n >= 4 ? 2 : 3);
      km.push(items.filter((i) => i.kind === 'run').reduce((a, i) => a + i.distanceM!, 0));
    }
    expect(counts.indexOf(4)).toBeGreaterThan(0);
    // HEUR-019: afterwards it is only missing when the easy running left does not give two runs of 25 min.
    for (let w = counts.indexOf(4); w < counts.length; w++) {
      if (counts[w]! >= 4) continue;
      const easy = week(plan, addDays(TODAY, w * 7)).filter((i) => i.kind === 'run' && i.sessionType === 'easy');
      const pace = easy[0]!.run!.paceSPerKm!;
      expect(easy.reduce((a, i) => a + i.distanceM!, 0), `week ${w}: ${counts}`).toBeLessThan((2 * 25 * 60 * 1000) / ((pace.min + pace.max) / 2) + 500);
    }
    for (let w = 1; w < km.length; w++) expect(km[w]!, `week ${w}: ${km}`).toBeLessThanOrEqual(Math.max(...km.slice(0, w)) * 1.15 + 100);
    const three = roll(raws, goal, { ...over, preferences: { ...prefs, runDaysPerWeek: { min: 3, max: 3 } } });
    const total = (p: PlanVersion) => weekKm(p, TODAY);
    expect(total(plan)).toBeLessThanOrEqual(total(three.plan) * 1.1);
  });
  it('a missing run always names the rule that took it, and the note stays while that week is ahead', () => {
    const tight = { ...over, availability: shape([90, 0, 60, 0, 90, 0, 0]) };
    const p = generatePlan(inputFor(raws, TODAY, { goal, ...tight }));
    const note = p.summary.notes.find((n) => n.key === 'run_days_short')!;
    expect(note).toMatchObject({ ruleId: 'SAFE-101', params: { placed: 3, wanted: 4 } });
    const next = addDays(TODAY, 1);
    const r = replan({ previous: p, events: [], input: inputFor(raws, next, { goal, ...tight }), today: next, createdAt: CREATED_AT });
    expect(r.version.summary.notes.filter((n) => n.key === 'run_days_short').length).toBeGreaterThanOrEqual(1);
    const hurt = generatePlan(inputFor(raws, TODAY, { goal, ...over, checkIns: [{ date: TODAY, pain: { location: 'bessó' } } as CheckIn] }));
    expect(hurt.summary.notes.find((n) => n.key === 'run_days_short')?.ruleId).toBe('SAFE-001');
  });
});

describe('effort stopped early', () => {
  const asOf = addDays(TODAY, -1);
  const classify = (raws: RawActivity[]) => classifyActivities(normalizeActivities(raws), { asOf });
  const effort = (extra: Partial<RawActivity>) => run(addDays(TODAY, -3), 4.4, '0:00', { avgPace: null, movingTime: 1080, elapsedTime: 1095, ...extra });
  it('is never a max test, whatever was declared, and keeps its real distance', () => {
    const [a] = classify([effort({ declaredKind: 'test', declaredEffort: 'max_test', stoppedEarly: true })]);
    expect(a!.classification.effortKind).not.toBe('max_test');
    expect(a!.distanceM).toBe(4400);
    expect(computeLoad([a!], asOf).lastMaxTestDate).toBeNull();
    const [b] = classify([effort({ declaredKind: 'test', declaredEffort: 'max_test' })]);
    expect(b!.classification.effortKind).toBe('max_test');
  });
});

describe('undeclared training as evidence (HEUR-002)', () => {
  const asOf = addDays(TODAY, -1);
  const acts = (raws: RawActivity[]) => classifyActivities(normalizeActivities(raws), { asOf });
  const controlled = (back: number, km: number, pace: string, extra: Partial<RawActivity> = {}) => run(addDays(TODAY, -back), km, pace, { declaredKind: 'quality', declaredEffort: 'controlled', ...extra });
  const go = (raws: RawActivity[]) => predict({ efforts: acts(raws), asOf, targetDistanceM: 21097.5 });
  it('a slower controlled run is not a ceiling', () => {
    const fast = go([controlled(5, 10, '4:40')]);
    const both = go([controlled(5, 10, '4:40'), controlled(9, 14, '5:10')]);
    expect(both.expectedTimeS!).toBeCloseTo(fast.expectedTimeS!, 6);
    expect(both.range!.fastS).toBeLessThan(both.expectedTimeS!);
    expect(both.range!.slowS).toBeGreaterThan(both.expectedTimeS!);
  });
  it('a real test still decides', () => {
    const t = test5k(addDays(TODAY, 30), '21:30');
    expect(go([t, controlled(9, 14, '5:10')]).contributions.find((c) => c.primary)?.activityId).toBe(String(t.id));
  });
});
