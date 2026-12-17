import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { addDays, diffDays } from '../src/dates';
import { dedupeActivities, deriveFitnessProfile, normalizeActivities } from '../src/fitness';
import { computeLoad } from '../src/load';
import { SESSION_LIBRARY, buildRunSession } from '../src/library';
import { applyOutcomes, assessSessions } from '../src/outcomes';
import { DEFAULT_RULES } from '../src/rules';
import { rollingCapM, loadSeries, windowM, workMinutes } from '../src/rolling';
import { planSeason, generatePlan } from '../src/training';
import { replan } from '../src/versions';
import type { CheckIn, PlanInput, PlanItem, PlanVersion } from '../src/types';
import { CREATED_AT, classify, planInput, run, syntheticHistory, TODAY } from './fixtures';
import { everyDay, HM, live, profileOf, START, weeksOf, type Lived, type Runner } from './live';

const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
const SEED = Number(env.FC_SEED ?? 20310303);

const RUNNERS = {
  irregular: { weeks: 12, hist: [[2, 5], [9, 4], [16, 5], [22, 12], [24, 10], [26, 8], [33, 6]], abil: 3000, goal: { distanceM: HM, timeS: 6300 }, runs: 3, gym: 3, long: 'sun', mins: everyDay(75, { sun: 150 }), gymDays: ['mon', 'wed', 'fri'] },
  lowVolumeFast: { weeks: 11, hist: weeksOf(8, (w) => (w % 2 ? [[2, 8], [5, 6]] : [[2, 9.5], [5, 5]])), abil: 2560, test: { ago: 13, km: 10 }, goal: { distanceM: HM, timeS: 5400 }, runs: 3, gym: 3, long: 'fri', mins: everyDay(60, { mon: 90, fri: 120, sat: 120, sun: 120 }), gymDays: ['mon', 'tue', 'thu', 'sat'] },
  typical: { weeks: 12, hist: weeksOf(8, () => [[1, 12], [3, 8], [5, 8]]), abil: 3000, test: { ago: 20, km: 10 }, goal: { distanceM: HM, timeS: 6420 }, runs: 3, gym: 2, long: 'sun', mins: everyDay(75, { sun: 150 }), gymDays: ['tue', 'thu', 'sat'] },
  highVolume: { weeks: 12, hist: weeksOf(8, () => [[1, 20], [3, 13], [4, 10], [6, 12]]), abil: 2360, test: { ago: 15, km: 10 }, goal: { distanceM: HM, timeS: 5100 }, runs: 4, gym: 2, long: 'sun', mins: everyDay(100, { sun: 180 }), gymDays: ['mon', 'wed', 'fri'] },
  overAmbitious: { weeks: 12, hist: weeksOf(8, () => [[1, 11], [3, 7], [5, 8]]), abil: 2960, test: { ago: 20, km: 10 }, goal: { distanceM: HM, timeS: 5400 }, runs: 3, gym: 2, long: 'sun', mins: everyDay(75, { sun: 150 }), gymDays: ['tue', 'thu', 'sat'] },
  returning: { weeks: 14, hist: weeksOf(6, () => [[60, 8], [62, 5], [64, 5]]), abil: 3100, goal: { distanceM: HM, timeS: 6900 }, runs: 3, gym: 2, long: 'sun', mins: everyDay(75, { sun: 150 }), gymDays: ['tue', 'thu'] },
} satisfies Record<string, Runner>;

const LIMIT_M = 55; // the cap plus the rounding of the distances
const capped = (s: Lived) => {
  for (const d of s.days) {
    expect(d.over, d.date).toBeLessThanOrEqual(LIMIT_M);
    expect(d.errors).toEqual([]);
  }
};
const runsOf = (p: PlanVersion, from: string, days = 7) => p.items.filter((i) => i.kind === 'run' && i.date >= from && i.date < addDays(from, days));
const metres = (l: PlanItem[]) => l.reduce((a, i) => a + (i.distanceM ?? 0), 0);

describe('1. irregular runners: no jump in volume (HEUR-018)', () => {
  it('the first week starts near what is really run, not near the best recent week', () => {
    const s = live(RUNNERS.irregular, { stopAfter: 0 });
    const mean = RUNNERS.irregular.hist.filter(([d]) => d < 28).reduce((a, [, k]) => a + k, 0) / 4;
    expect(metres(runsOf(s.days[0]!.plan, START)) / 1000).toBeLessThanOrEqual(mean * 1.3);
    expect(metres(runsOf(s.days[0]!.plan, START)) / 1000).toBeGreaterThanOrEqual(mean * 0.8);
  });
  it('a plan built again in the middle of a week, or every day, stays under the cap', () => {
    capped(live(RUNNERS.irregular, { rebuild: (n) => n % 7 === 2 }));
    capped(live(RUNNERS.irregular, { rebuild: () => true }));
  });
  it('followed to race day it grows, without a step over a fifth', () => {
    const s = live(RUNNERS.irregular);
    capped(s);
    const p = profileOf(s, 6300);
    expect(p.peakKm).toBeGreaterThan(p.weeklyKm[0]! * 1.2);
    expect(p.worstJump).toBeLessThanOrEqual(0.21);
  });
});

describe('2. seven days in a row (HEUR-018)', () => {
  it('holds after the test, after a lost week, rebuilt every day and with a fourth run', () => {
    capped(live(RUNNERS.lowVolumeFast));
    capped(live(RUNNERS.lowVolumeFast, { lostWeek: 4 }));
    capped(live(RUNNERS.lowVolumeFast, { rebuild: () => true }));
    capped(live({ ...RUNNERS.lowVolumeFast, runs: 4, gym: 2 }, { lostWeek: 6 }));
    capped(live(RUNNERS.highVolume, { rebuild: (n) => n % 3 === 0 }));
  });
  it('days that the data does not cover yet count as planned, not as rest', () => {
    const item = (d: string, m: number) => ({ id: `${d}:run`, date: d, kind: 'run', distanceM: m }) as PlanItem;
    const series = loadSeries({ runByDate: { '2031-03-01': 5000 }, asOf: '2031-03-01' }, [item('2031-03-01', 9000), item('2031-03-02', 4000), item('2031-03-05', 6000)], '2031-03-04');
    expect(['2031-03-01', '2031-03-02', '2031-03-03', '2031-03-05'].map(series)).toEqual([5000, 4000, 0, 6000]);
  });
  it('the cap is +20 % or +1.5 km, whichever is more, over the best of the four windows before', () => {
    const days: Record<string, number> = { '2031-02-10': 10000, '2031-02-20': 6000 };
    for (let k = 0; k < 8; k++) days[addDays('2031-01-01', k * 4)] = 3000;
    const at = (d: string) => days[d] ?? 0;
    expect(windowM(at, '2031-02-12')).toBe(10000);
    expect(rollingCapM(at, '2031-03-05')).toBe(12000);
    expect(rollingCapM((d) => at(d) / 4, '2031-03-05')).toBe(4000);
  });
  it('a key session that is a little over is shortened, never swapped for an easy run', () => {
    const input = planInput({ load: computeLoad(classify(syntheticHistory(TODAY, { weeks: 6, weeklyKm: 24, runsPerWeek: 3, easyPace: '5:40', withTest: { daysAgo: 20, km: 5, time: '22:30' } })), TODAY) });
    const plan = generatePlan(input);
    const key = plan.items.find((i) => i.isHard && i.sessionType !== 'long' && i.date > addDays(TODAY, 1))!;
    expect(key).toBeDefined();
    // Runs already done today and tomorrow leave a few hundred metres less than the plan needs.
    for (let extra = 0; extra <= 3000; extra += 250) {
      const load = { ...input.load, asOf: TODAY, runByDate: { ...input.load.runByDate, [TODAY]: (input.load.runByDate[TODAY] ?? 0) + extra } };
      const r = replan({ previous: plan, events: [], today: TODAY, createdAt: CREATED_AT, input: { ...input, load } });
      const after = r.version.items.find((i) => i.id === key.id);
      if (extra <= 1000) expect(after?.sessionType, `${extra}`).toBe(key.sessionType);
      if (after?.sessionType === key.sessionType) expect(workMinutes(after)).toBeLessThanOrEqual(workMinutes(key));
    }
  });
});

describe('3. what happened in a hard session decides the next one (HEUR-021)', () => {
  const key: PlanItem = (() => {
    const p = generatePlan(planInput({ load: computeLoad(classify(syntheticHistory(addDays(TODAY, -7), { weeks: 6, weeklyKm: 30, runsPerWeek: 3, easyPace: '5:40' })), addDays(TODAY, -7)), startDate: addDays(TODAY, -7) }));
    return p.items.find((i) => i.isHard && i.sessionType !== 'long')!;
  })();
  const status = (extra: Parameters<typeof run>[3] | null, checkIns: CheckIn[] = [], km = key.distanceM! / 1000) =>
    assessSessions({ items: [key], activities: extra === null ? [] : classify([run(key.date, km, '5:10', extra)]), checkIns, asOf: TODAY })[0]?.status;

  it('tells failed, cut short, paused for pain, not recorded and unknown apart', () => {
    expect(status({ rpe: 7 })).toBe('done');
    expect(status({ rpe: 9 })).toBe('borderline');
    expect(status({ rpe: 10 })).toBe('failed');
    expect(status({ rpe: 6, stoppedEarly: true })).toBe('cut_short');
    expect(status({ rpe: 6 }, [], (key.distanceM! / 1000) * 0.6)).toBe('cut_short');
    expect(status({ rpe: 6, stoppedEarly: true }, [{ date: key.date, pain: { location: 'genoll', severity: 2 } } as CheckIn])).toBe('paused_for_pain');
    expect(status(null)).toBe('not_recorded');
    expect(status({ rpe: null })).toBe('unknown');
  });
  it('today without a run is not a missed session yet, and a suspended one is never judged', () => {
    expect(assessSessions({ items: [key], activities: [], asOf: key.date })).toEqual([]);
    expect(assessSessions({ items: [{ ...key, blockedBySafety: true }], activities: [], asOf: TODAY })).toEqual([]);
  });

  const next = (s: Lived, n: number) => s.days[n]!.plan.items.find((i) => i.kind === 'run' && i.date >= s.days[n]!.date && i.isHard && i.sessionType !== 'long');
  it('a failed session makes the next key session smaller the day after', () => {
    for (const r of [RUNNERS.lowVolumeFast, RUNNERS.typical, RUNNERS.highVolume]) {
      const s = live(r, { failKeys: [2], stopAfter: 24 });
      const failed = s.done.find((d) => d.failed)!;
      const n = diffDays(failed.date, START);
      const planned = s.days[n]!.plan.items.filter((i) => i.kind === 'run' && i.date > failed.date && i.isHard && i.sessionType !== 'long')[0];
      const after = next(s, n + 1);
      if (planned) expect(after ? workMinutes(after) : 0).toBeLessThan(Math.max(workMinutes(planned), workMinutes(failed.item)));
      expect(after ? workMinutes(after) : 0).toBeLessThanOrEqual(Math.max(12, workMinutes(failed.item) * 0.8));
    }
  });
  it('two in a row ease the next days, and key work comes back after them', () => {
    const s = live(RUNNERS.typical, { failKeys: [1, 2], stopAfter: 45 });
    const second = s.done.filter((d) => d.failed)[1]!;
    const n = diffDays(second.date, START);
    const keys = new Set(s.days.slice(n + 1, n + 8).flatMap((d) => d.plan.items.filter((i) => i.reasons.some((r) => r.key === 'ease_week')).map((i) => i.id)));
    expect(keys.size).toBeGreaterThan(0);
    const back = s.done.find((d) => d.date > addDays(second.date, 7) && d.item.isHard && d.item.sessionType !== 'long');
    expect(back).toBeDefined();
    expect(diffDays(back!.date, second.date)).toBeLessThanOrEqual(21);
  });
  it('an unknown result is neither a success nor a failure: more work than after a failure, a smaller step than after a completed one', () => {
    const base = planInput({ load: computeLoad(classify(syntheticHistory(TODAY, { weeks: 6, weeklyKm: 34, runsPerWeek: 3, easyPace: '5:30' })), TODAY) });
    const outcome = (st: 'done' | 'unknown' | 'failed') => [{ itemId: 'x', date: addDays(TODAY, -4), sessionType: 'tempo' as const, isKey: true, status: st, workMin: 20, activityId: null }];
    const plan = (st: 'done' | 'unknown' | 'failed') => generatePlan({ ...base, outcomes: outcome(st) }).items.map((i) => [i.id, i.sessionType, i.distanceM]);
    expect(plan('failed')).not.toEqual(plan('done'));
    const ctx = { paces: {}, easyPaceSPerKm: 330, rules: DEFAULT_RULES };
    const spec = buildRunSession('tempo', { paces: {}, easyPaceSPerKm: 330, maxMinutes: 120, maxWorkMin: 32, rules: DEFAULT_RULES })!;
    const tempo = { ...key, date: addDays(TODAY, 2), id: 'n', sessionType: 'tempo' as const, run: spec, distanceM: spec.estDistanceM, durationMin: spec.estDurationMin };
    expect(workMinutes(tempo)).toBe(32);
    const work = (st: 'done' | 'unknown' | 'failed') => workMinutes(applyOutcomes([tempo], { outcomes: [{ ...outcome(st)[0]!, workMin: 24 }], today: TODAY, weeklyM: 30000, ctx })[0]!);
    expect(work('done')).toBe(32);
    expect(work('unknown')).toBeLessThan(32);
    expect(work('unknown')).toBeGreaterThan(work('failed'));
  });
  it('a failed session also reduces a next one that already had less work, once', () => {
    const ctx = { paces: {}, easyPaceSPerKm: 330, rules: DEFAULT_RULES };
    const spec = buildRunSession('intervals', { paces: {}, easyPaceSPerKm: 330, maxMinutes: 90, maxWorkMin: 18, rules: DEFAULT_RULES })!;
    const nextOne = { ...key, id: 'n', date: addDays(TODAY, 2), sessionType: 'intervals' as const, run: spec, distanceM: spec.estDistanceM, durationMin: spec.estDurationMin };
    const o = { outcomes: [{ itemId: 'x', date: addDays(TODAY, -1), sessionType: 'tempo' as const, isKey: true, status: 'failed' as const, workMin: 30, activityId: null }], today: TODAY, weeklyM: 30000, ctx };
    const once = applyOutcomes([nextOne], o);
    expect(workMinutes(once[0]!)).toBeLessThan(workMinutes(nextOne));
    expect(workMinutes(once[0]!)).toBeGreaterThanOrEqual(12);
    expect(applyOutcomes(once, o)).toEqual(once);
  });
  it('a test changes the paces of the sessions already planned, not their volume or the goal', () => {
    const at = (time: string | null) => {
      const raws = syntheticHistory(TODAY, { weeks: 6, weeklyKm: 34, runsPerWeek: 3, easyPace: '5:30' });
      const list = classify([...raws, run(addDays(TODAY, -30), 10, '0:00', { id: 'old', avgPace: null, movingTime: 2900, elapsedTime: 2900, declaredKind: 'test', declaredEffort: 'max_test' }), ...(time ? [run(addDays(TODAY, -3), 10, '0:00', { id: 'new', avgPace: null, movingTime: Number(time), elapsedTime: Number(time), declaredKind: 'test', declaredEffort: 'max_test' })] : [])]);
      return planInput({ goal: { raceDate: addDays(TODAY, 80), distanceM: HM, targetTimeS: 5400 }, load: computeLoad(list, TODAY), fitness: deriveFitnessProfile(list, TODAY, DEFAULT_RULES, { targetDistanceM: HM }) });
    };
    const previous = generatePlan(at(null));
    const v = replan({ previous, events: [], input: at('2640'), today: TODAY, createdAt: CREATED_AT }).version;
    const key0 = previous.items.filter((i) => i.run && i.isHard && i.sessionType !== 'long').at(-1)!;
    const key1 = v.items.find((i) => i.id === key0.id)!;
    const pace = (i: PlanItem) => i.run!.blocks.find((b) => b.zone !== 'easy')?.paceSPerKm?.min ?? null;
    if (key1.sessionType === key0.sessionType) expect(pace(key1)!).toBeLessThan(pace(key0)!);
    const easy0 = previous.items.filter((i) => i.sessionType === 'easy').at(-1)!;
    const easy1 = v.items.find((i) => i.id === easy0.id)!;
    expect(easy1.run!.paceSPerKm!.min).toBeLessThan(easy0.run!.paceSPerKm!.min);
    for (const i of v.items.filter((x) => x.kind === 'run' && x.date <= previous.endDate)) expect(i.distanceM!).toBeLessThanOrEqual(previous.items.find((x) => x.id === i.id)!.distanceM!);
  });
  it('a run without distance is not a day of zero kilometres for the seven-day cap', () => {
    const list = classify([...syntheticHistory(addDays(TODAY, -3), { weeks: 5, weeklyKm: 24, runsPerWeek: 3, easyPace: '6:00' }), run(addDays(TODAY, -1), 0, '0:00', { id: 'nd', distance: null, avgPace: null, movingTime: 2700, elapsedTime: 2700 })]);
    const load = computeLoad(list, TODAY);
    expect(load.runByDate[addDays(TODAY, -1)]).toBeGreaterThan(5000);
    expect(load.last28.runDistanceM).toBe(computeLoad(list.filter((a) => a.id !== 'nd'), TODAY).last28.runDistanceM);
  });
  it('applying the same result every day changes nothing more', () => {
    const s = live(RUNNERS.typical, { failKeys: [2], stopAfter: 24 });
    const n = diffDays(s.done.find((d) => d.failed)!.date, START) + 1;
    const a = next(s, n)!;
    const b = s.days[n + 2]!.plan.items.find((i) => i.id === a.id)!;
    expect(workMinutes(b)).toBe(workMinutes(a));
  });
});

describe('4. the plan as a whole', () => {
  const season = live(RUNNERS.lowVolumeFast);
  const p = profileOf(season, 5400);
  it('a quick runner with little volume: every side of the plan at once', () => {
    expect(p.emptyWeeks).toBe(0);
    expect(p.keyWeeks).toBeGreaterThanOrEqual(8);
    expect(p.peakKm).toBeGreaterThanOrEqual(28);
    expect(p.longOverRace).toBeGreaterThanOrEqual(0.85);
    expect(p.longOverRace).toBeLessThanOrEqual(1.25);
    expect(p.thresholdMin).toBeGreaterThanOrEqual(60);
    expect(p.racePaceMin).toBeGreaterThanOrEqual(60);
    expect(p.longestBlockMin).toBeGreaterThanOrEqual(8);
    expect(p.easyShare).toBeGreaterThanOrEqual(0.75);
    expect(p.testKm).toBe(10);
    expect(p.taper[0]).toBeLessThanOrEqual(0.8);
    expect(p.taper[1]).toBeLessThanOrEqual(0.5);
    expect(p.worstJump).toBeLessThanOrEqual(0.21);
  });
  it('long easy runs of a runner with volume do not cost the key session of the day after', () => {
    const high = profileOf(live(RUNNERS.highVolume), 5100);
    expect(high.keyWeeks).toBeGreaterThanOrEqual(11);
    expect(high.easyShare).toBeGreaterThanOrEqual(0.8);
  });
  it('the destination follows the runner: more volume asks for more, and stays still from day to day', () => {
    const aim = (km: number) => planSeason(planInput({ load: computeLoad(classify(syntheticHistory(TODAY, { weeks: 8, weeklyKm: km, runsPerWeek: 4, easyPace: '5:30' })), TODAY) }))!;
    expect(aim(52).aimWeeklyM).toBeGreaterThan(aim(15).aimWeeklyM * 1.4);
    expect(aim(52).startWeeklyM).toBeGreaterThan(aim(52).aimWeeklyM * 0.8);
    const aims = season.days.slice(0, 50).map((d) => d.plan.summary.anchor?.weeklyM);
    expect(new Set(aims).size).toBe(1);
  });
  it('easy runs last 25 min or more once there is volume; the exceptions are the taper and cut weeks', () => {
    for (const s of [season, live(RUNNERS.typical), live(RUNNERS.highVolume)]) {
      for (const d of s.done) {
        if (d.item.sessionType !== 'easy' || d.item.phase === 'taper') continue;
        if (d.item.reasons.some((r) => ['rolling_cap', 'gap_easy', 'ease_week', 'after_max_test'].includes(r.key))) continue;
        expect(d.item.durationMin, `${d.date}`).toBeGreaterThanOrEqual(25);
      }
    }
  });
  it('a long run that counted on the one before comes down when that one was cut', () => {
    const input = planInput();
    const plan = generatePlan(input);
    const [first, second] = plan.items.filter((i) => i.sessionType === 'long');
    const longest = input.load.longestRun30d!;
    expect(second!.distanceM!).toBeGreaterThan(longest.distanceM * 1.1);
    expect(second!.reasons.map((r) => r.key)).toContain('long_provisional');
    const today = addDays(first!.date, 1);
    const after = (m: number) => {
      const runByDate = { ...input.load.runByDate, ...Object.fromEntries(plan.items.filter((i) => i.kind === 'run' && i.date < first!.date).map((i) => [i.date, i.distanceM!])), [first!.date]: m };
      const load = { ...input.load, asOf: first!.date, runByDate, longestRun30d: m > longest.distanceM ? { ...longest, distanceM: m, localDate: first!.date } : longest };
      return replan({ previous: plan, events: [], today, createdAt: CREATED_AT, input: { ...input, load } }).version.items.find((i) => i.id === second!.id)!.distanceM!;
    };
    expect(after(first!.distanceM!)).toBe(second!.distanceM);
    expect(after(6000)).toBeLessThanOrEqual(longest.distanceM * 1.1);
  });
  it('whoever comes back after two months off gets runs, short ones first', () => {
    const s = live(RUNNERS.returning);
    capped(s);
    const prof = profileOf(s, 6900);
    expect(prof.emptyWeeks).toBe(0);
    expect(prof.weeklyKm[0]!).toBeLessThanOrEqual(9);
    expect(prof.peakKm).toBeGreaterThan(prof.weeklyKm[0]! * 1.4);
  });
  it('the test that was missed gets one more chance', () => {
    let testDay: string | null = null;
    const s0 = live(RUNNERS.typical);
    testDay = s0.done.find((d) => d.item.sessionType === 'test')?.date ?? null;
    expect(testDay).not.toBeNull();
    const s = live(RUNNERS.typical, { lostWeek: Math.floor(diffDays(testDay!, START) / 7) });
    const tests = new Set(s.days.flatMap((d) => d.plan.items.filter((i) => i.sessionType === 'test').map((i) => i.date)));
    expect([...tests].some((d) => d > testDay!)).toBe(true);
    capped(s);
  });
  it('only one: whoever leaves the second test too goes on with race-pace work', () => {
    const s = live(RUNNERS.typical, { skip: (i) => i.sessionType === 'test' });
    const offered = s.days.filter((d) => d.plan.items.some((i) => i.date === d.date && i.sessionType === 'test')).map((d) => d.date);
    expect(offered).toHaveLength(2);
    const after = s.done.filter((d) => d.date > offered[1]! && d.date <= addDays(offered[1]!, 7) && d.item.isHard);
    expect(after.map((d) => d.item.sessionType)).toContain('goal_pace');
    capped(s);
  });
  it('a week of gym trains every muscle group, chest twice, legs only as maintenance', () => {
    for (let w = 1; w < 8; w++) {
      const from = addDays(START, w * 7);
      const gym = season.days[w * 7]!.plan.items.filter((i) => i.kind === 'strength' && i.date >= from && i.date < addDays(from, 7));
      const groups = gym.flatMap((i) => i.strength!.muscleGroups);
      for (const g of ['chest', 'back', 'legs', 'shoulders', 'arms', 'core']) expect(groups, `week ${w}`).toContain(g);
      expect(groups.filter((g) => g === 'chest').length).toBeGreaterThanOrEqual(2);
      expect(gym.every((i) => i.legsLoad !== 'heavy')).toBe(true);
    }
  });
});

describe('5. goal and working pace are two things', () => {
  const s = live(RUNNERS.overAmbitious);
  it('training uses the pace the form supports; the goal is never changed', () => {
    for (const d of s.days) {
      const race = planSeasonOf(d.plan, s, d.date);
      expect(race.goalPaceSPerKm).toBeCloseTo(5400 / 21.0975, 3);
      expect(race.racePace.basis).toBe('form');
      for (const i of d.plan.items) for (const b of i.run?.blocks ?? []) if (b.zone === 'goal' && b.paceSPerKm) expect(b.paceSPerKm.max).toBeGreaterThan(5400 / 21.0975 + 10);
    }
  });
  it('a race pace is proposed only in the last weeks, with the goal next to it', () => {
    const far = planSeasonOf(s.days[20]!.plan, s, s.days[20]!.date);
    expect(far.racePace.proposal).toBeNull();
    const near = planSeasonOf(s.days.at(-8)!.plan, s, s.days.at(-8)!.date);
    expect(near.racePace.proposal!.timeS).toBeGreaterThan(5400);
    expect(near.racePace.goalPaceSPerKm).toBe(far.racePace.goalPaceSPerKm);
  });
  function planSeasonOf(plan: PlanVersion, lived: Lived, date: string) {
    const fitness = lived.input.fitness ?? null;
    return planSeason({ ...lived.input, startDate: date, fitness, anchor: plan.summary.anchor ?? null } as PlanInput)!;
  }
});

describe('6. data that cannot be a run is left out', () => {
  it('a bike ride or an unknown sport adds no running and no long run', () => {
    const runs = syntheticHistory(TODAY, { weeks: 4, weeklyKm: 20, runsPerWeek: 2, easyPace: '6:00' });
    const base = computeLoad(classify(runs), TODAY);
    for (const sport of ['Ride', 'Kayaking']) {
      const l = computeLoad(classify([...runs, { id: 'other', source: 'demo', sport, start: addDays(TODAY, -2), distance: { value: 40, unit: 'km' }, movingTime: 5400 }]), TODAY);
      expect(l.longestRun30d).toEqual(base.longestRun30d);
      expect(l.runByDate).toEqual(base.runByDate);
      expect(l.usualWeeklyRunDistanceM).toBe(base.usualWeeklyRunDistanceM);
    }
  });
  it('an impossible pace sets neither the form nor the volume', () => {
    const runs = syntheticHistory(TODAY, { weeks: 4, weeklyKm: 20, runsPerWeek: 2, easyPace: '6:00' });
    const broken = run(addDays(TODAY, -3), 30, '1:40', { declaredKind: 'test', declaredEffort: 'max_test', rpe: 10 });
    const l = computeLoad(classify([...runs, broken]), TODAY);
    expect(l.longestRun30d?.distanceM).toBeLessThan(15000);
    expect(deriveFitnessProfile(classify([...runs, broken]), TODAY).thresholdPaceSPerKm).toEqual(deriveFitnessProfile(classify(runs), TODAY).thresholdPaceSPerKm);
  });
  it('two equal runs of one day are two when they start hours apart, and one when they do not', () => {
    const at = (id: string, h: string, source: 'strava' | 'intervals' = 'strava') => ({ id, source, sport: 'Run', start: `2031-02-10T${h}:00Z`, distance: { value: 5, unit: 'km' as const }, movingTime: 1500 });
    const kept = (...l: ReturnType<typeof at>[]) => dedupeActivities(normalizeActivities(l)).kept.length;
    expect(kept(at('a', '07:00'), at('b', '18:00'))).toBe(2);
    expect(kept(at('a', '07:00'), at('b', '07:01'))).toBe(1);
    expect(kept(at('a', '07:00'), at('b', '08:00', 'intervals'))).toBe(1); // another source may write the hour in another zone
  });
});

describe('invariants over random seasons (fixed seed)', () => {
  const runner: fc.Arbitrary<Runner> = fc
    .record({
      weeks: fc.integer({ min: 4, max: 13 }),
      km: fc.array(fc.double({ min: 3, max: 16, noNaN: true }), { minLength: 0, maxLength: 18 }),
      every: fc.integer({ min: 2, max: 6 }),
      abil: fc.integer({ min: 2200, max: 4200 }),
      test: fc.option(fc.record({ ago: fc.integer({ min: 8, max: 50 }), km: fc.constantFrom(5, 10) }), { nil: undefined }),
      distanceM: fc.constantFrom(5000, 10000, HM, 42195),
      ambition: fc.option(fc.double({ min: 0.85, max: 1.1, noNaN: true }), { nil: null }),
      runs: fc.integer({ min: 2, max: 4 }),
      gym: fc.integer({ min: 0, max: 3 }),
      long: fc.constantFrom('fri' as const, 'sat' as const, 'sun' as const),
      closed: fc.subarray(['mon', 'wed', 'thu'] as const),
    })
    .map((x) => ({
      weeks: x.weeks,
      hist: x.km.map((k, i) => [1 + i * x.every, Math.round(k * 10) / 10] as [number, number]),
      abil: x.abil,
      test: x.test,
      goal: { distanceM: x.distanceM, timeS: x.ambition === null ? null : Math.round(x.abil * Math.pow(x.distanceM / 10000, 1.07) * x.ambition) },
      runs: x.runs,
      gym: x.gym,
      long: x.long,
      mins: everyDay(75, { fri: 120, sat: 150, sun: 150, ...Object.fromEntries(x.closed.map((d) => [d, 0])) }),
      gymDays: ['mon', 'tue', 'thu', 'sat'],
    }));
  it('one lost week: the second week back is not smaller than the first, and the long run starts coming back', () => {
    const uneven: Runner = { ...RUNNERS.lowVolumeFast, test: undefined, hist: [[2, 10], [4, 4.4], [9, 12], [12, 10], [17, 7.5], [23, 10], [26, 6.3], [30, 14], [37, 9.4], [46, 5], [51, 11.5], [53, 6]] };
    for (const r of [RUNNERS.lowVolumeFast, uneven]) {
      for (const lostWeek of [2, 3, 4]) {
        const s = live(r, { lostWeek, stopAfter: (lostWeek + 3) * 7 });
        const weekOf = (w: number) => s.done.filter((d) => d.date >= addDays(START, w * 7) && d.date < addDays(START, (w + 1) * 7));
        const km = (w: number) => weekOf(w).reduce((a, d) => a + d.distanceM, 0);
        const before = Math.max(...weekOf(lostWeek - 1).map((d) => d.distanceM));
        expect(km(lostWeek + 2), `lost ${lostWeek}`).toBeGreaterThanOrEqual(km(lostWeek + 1) * 0.9);
        expect(Math.max(...weekOf(lostWeek + 2).map((d) => d.distanceM)), `lost ${lostWeek}`).toBeGreaterThanOrEqual(before * 0.5);
      }
    }
  });
  it('race week is never left without a run, however small the weeks before it are', () => {
    const uneven: Runner['hist'] = [[2, 10], [4, 4.4], [9, 12], [12, 10], [17, 7.5], [23, 10], [26, 6.3], [30, 14], [37, 9.4], [46, 5], [51, 11.5], [53, 6]];
    const base: Runner = { ...RUNNERS.lowVolumeFast, start: '2031-03-07' };
    const cases: Array<[Runner, number]> = [
      [{ ...base, weeks: 11 + 1 / 7, test: undefined }, 3],
      [{ ...base, weeks: 10 + 1 / 7, hist: uneven }, 4],
      [{ ...RUNNERS.irregular, start: '2031-03-07' }, 5],
      [{ ...RUNNERS.irregular, start: '2031-03-05' }, 6],
    ];
    for (const [r, lostWeek] of cases) {
      const s = live(r, { lostWeek });
      expect(s.days.flatMap((d) => d.errors)).toEqual([]);
      expect(s.done.filter((d) => d.date < s.race && diffDays(s.race, d.date) <= 6).length, `${r.start} ${r.weeks}`).toBeGreaterThan(0);
    }
  });
  it('two key sessions are never closer than three days, the short ones of the taper included', () => {
    // The plan grows a week at a time: one taper session may already be planned when the next is chosen.
    for (const [start, days] of [['2031-03-04', 60], ['2031-03-04', 69], ['2031-03-05', 67], ['2031-03-08', 68]] as const) {
      const s = live({ ...RUNNERS.lowVolumeFast, start, weeks: days / 7, runs: 4, abil: 2450 });
      const keys = s.done.filter((d) => d.item.run && !SESSION_LIBRARY[d.item.run.type].continuous).map((d) => d.date);
      for (let i = 1; i < keys.length; i++) expect(diffDays(keys[i]!, keys[i - 1]!), `${start} ${days} ${keys[i]}`).toBeGreaterThanOrEqual(3);
    }
  });
  it('a small week after a gap still has runs: the plan is never left empty', () => {
    for (const gap of [8, 12, 18, 24]) {
      for (const km of [2.5, 3, 4]) {
        for (const abil of [2700, 3200, 4000]) {
          const r: Runner = { weeks: 12, hist: [[gap, km], [gap + 3, km]], abil, goal: { distanceM: HM, timeS: null }, runs: 3, gym: 2, long: 'sun', mins: everyDay(75, { sun: 150 }), gymDays: ['tue', 'thu'] };
          const s = live(r, { stopAfter: 0 });
          expect(runsOf(s.days[0]!.plan, START).length, `${gap} ${km} ${abil}`).toBeGreaterThan(0);
        }
      }
    }
  });
  it('without a mark, following the plan does not make its own easy pace slower and slower', () => {
    const novice: Runner = { weeks: 14, hist: [2, 5, 9, 12, 16, 19, 23, 26].map((d) => [d, 3] as [number, number]), abil: 4000, goal: { distanceM: HM, timeS: null }, runs: 3, gym: 2, long: 'sun', mins: everyDay(75, { sun: 150 }), gymDays: ['tue', 'thu'] };
    for (const hist of [novice.hist, []]) {
      const s = live({ ...novice, hist });
      const pace = (d: (typeof s.days)[number]) => {
        const i = d.plan.items.find((x) => x.kind === 'run' && x.date >= d.date && x.sessionType === 'easy');
        return i ? (i.durationMin * 60) / ((i.distanceM as number) / 1000) : null;
      };
      const tested = s.done.find((x) => x.item.sessionType === 'test')?.date ?? s.race; // a mark sets the paces from then on
      const paces = s.days.filter((d) => d.date <= tested).map(pace).filter((x): x is number => x !== null);
      // 1.08 until 0.5.0: the plan's own threshold sessions no longer pull the easy pace.
      expect(Math.max(...paces) / paces[0]!).toBeLessThan(1.1);
    }
  });
  it('no window over the cap, no safety error, no run shorter than the minimum, no goal pace beyond the form', () => {
    fc.assert(
      fc.property(runner, fc.record({ seed: fc.integer({ min: 1, max: 1e6 }), miss: fc.constantFrom(0, 0.1, 0.25), fail: fc.constantFrom(0, 0.2), lostWeek: fc.option(fc.integer({ min: 1, max: 8 }), { nil: undefined }), every: fc.constantFrom(0, 1, 5) }), (r, o) => {
        const s = live(r, { seed: o.seed, miss: o.miss, fail: o.fail, lostWeek: o.lostWeek, rebuild: (n) => o.every > 0 && n % o.every === 0 });
        for (const d of s.days) {
          if (d.over > LIMIT_M) throw new Error(`${d.date}: ${Math.round(d.over)} m over the cap`);
          if (d.errors.length > 0) throw new Error(d.errors.join('; '));
          for (const i of d.plan.items) {
            if (i.kind !== 'run' || i.date < d.date) continue;
            if ((i.distanceM ?? 0) < 1400 && !i.blockedBySafety) throw new Error(`${d.date}: ${i.id} of ${i.distanceM} m`);
            if (i.run && !SESSION_LIBRARY[i.run.type].continuous && workMinutes(i) > 62) throw new Error(`${d.date}: ${workMinutes(i)} min of work`);
          }
        }
      }),
      { seed: SEED, numRuns: Number(env.FC_LIVE_RUNS ?? 40) },
    );
  }, 240_000);
});

describe('5. what comes first inside a week (HEUR-016)', () => {
  const steady = (perWeek: Array<[number, number]>, over: Partial<Runner> = {}): Runner => ({ ...RUNNERS.lowVolumeFast, hist: weeksOf(8, () => perWeek), test: { ago: 27, km: 10 }, ...over });
  const firstPlan = (r: Runner, checkIns: CheckIn[] = []) => live(r, { stopAfter: 0, checkIns: () => checkIns });
  const keyOf = (items: PlanItem[]) => items.find((i) => i.kind === 'run' && i.isHard && i.sessionType !== 'long');

  it('the long run gets the distance of the outline before the key session gets its full dose', () => {
    for (const km of [17, 18, 19, 20, 21]) {
      const r = steady([[1, km / 2], [3, km / 4], [5, km / 4]], { abil: 2560 });
      const s = firstPlan(r);
      const items = s.days[0]!.plan.items.filter((i) => i.date < addDays(START, 7));
      const outline = planSeason(s.input)!.weeks[0]!.longRunM!;
      const long = items.find((i) => i.sessionType === 'long')!;
      const key = keyOf(items)!;
      expect(key, 'the key session stays').toBeDefined();
      // Short of the outline only when the key session is already at its shortest useful dose.
      if (long.distanceM! < outline - 300) expect(workMinutes(key)).toBeLessThanOrEqual(DEFAULT_RULES.training.outcomes.minKeyMin);
      expect(long.distanceM!).toBeGreaterThanOrEqual(outline * 0.85);
      expect(long.distanceM!).toBeGreaterThan(key.distanceM!);
    }
  });
  it('a week is split for the dose the runner can take: nothing of its volume is lost when the season asks for more', () => {
    const s = live(RUNNERS.lowVolumeFast);
    const week = (k: number) => s.done.filter((d) => d.date >= addDays(START, k * 7) && d.date < addDays(START, k * 7 + 7)).map((d) => d.item);
    const peak = Math.max(...Array.from({ length: 11 }, (_, k) => metres(week(k))));
    expect(peak).toBeGreaterThanOrEqual(33000);
    expect(Math.max(...s.done.filter((d) => d.item.sessionType === 'long').map((d) => d.item.distanceM!))).toBeGreaterThanOrEqual(16500);
    // The week of the test keeps one easy run next to the whole distance of the test.
    const test = Array.from({ length: 11 }, (_, k) => week(k)).find((w) => w.some((i) => i.sessionType === 'test'))!;
    expect(test.map((i) => i.sessionType).sort()).toEqual(['easy', 'long', 'test']);
  });
  it('giving way to the long run does not stop the key session: never two weeks in a row at the shortest dose', () => {
    for (const km of [17, 18, 19, 20]) {
      const s = live(steady([[1, km / 2], [3, km / 4], [5, km / 4]], { abil: 2560 }), { stopAfter: 27 });
      const works = s.done.filter((d) => d.item.sessionType === 'tempo').map((d) => workMinutes(d.item));
      expect(works.length).toBeGreaterThanOrEqual(3);
      for (let k = 1; k < works.length; k++) if (works[k - 1]! <= DEFAULT_RULES.training.outcomes.minKeyMin) expect(works[k]!, `${km}: ${works}`).toBeGreaterThan(works[k - 1]!);
    }
  });
  it('once the taper starts the race-pace work is the taper one, whatever weekday the plan began on', () => {
    for (let k = 0; k < 7; k++) {
      const s = live({ ...RUNNERS.lowVolumeFast, start: addDays(START, k), weeks: 11 - k / 7 }); // the race does not move
      const before = (from: number, to: number) => s.done.filter((d) => diffDays(s.race, d.date) >= from && diffDays(s.race, d.date) <= to);
      const early = before(8, 13).filter((d) => d.item.isHard && d.item.sessionType !== 'long');
      for (const d of early) expect(workMinutes(d.item), `start +${k}, ${d.date}`).toBeLessThanOrEqual(DEFAULT_RULES.training.goalPace.taperMin.early);
      const keys = before(1, 7).filter((d) => workMinutes(d.item) > 0);
      expect(keys.length, `start +${k}`).toBeLessThanOrEqual(1);
    }
  });
  it('the limit of the second week before the race does not take the volume of the last one', () => {
    for (const runsWanted of [3, 4]) for (let k = 0; k < 7; k++) {
      const s = live({ ...RUNNERS.lowVolumeFast, runs: runsWanted, start: addDays(START, k), weeks: 11 - k / 7 });
      const km = (from: number, to: number) => metres(s.done.filter((d) => diffDays(s.race, d.date) >= from && diffDays(s.race, d.date) <= to).map((d) => d.item));
      const longest = (from: number, to: number) => Math.max(0, ...s.done.filter((d) => d.item.sessionType === 'long' && diffDays(s.race, d.date) >= from && diffDays(s.race, d.date) <= to).map((d) => d.item.distanceM!));
      expect(longest(8, 14), `runs ${runsWanted}, start +${k}`).toBeGreaterThanOrEqual(longest(15, 35) * 0.5);
      expect(km(8, 14)).toBeLessThanOrEqual(km(15, 21) * 1.02 + 500);
      expect(km(1, 7)).toBeLessThanOrEqual(Math.max(km(15, 21), km(22, 28)) * 0.62);
    }
  }, 60000);
  it('the first key session after a recent pain is a short one, and the next one a step up', () => {
    const clean: CheckIn[] = [{ date: addDays(START, -5), pain: { location: 'genoll', severity: 2 } }, { date: addDays(START, -2), painResolved: ['genoll'], walkingPainFree: true } as CheckIn];
    const r = steady([[1, 12], [3, 7], [5, 7]]);
    const works = (checkIns: CheckIn[]) => firstPlan(r, checkIns).days[0]!.plan.items.filter((i) => i.kind === 'run' && i.isHard && i.sessionType !== 'long').map(workMinutes);
    const usual = works([]);
    const after = works(clean);
    expect(usual[0]).toBe(DEFAULT_RULES.training.season.threshold.startMin);
    expect(after[0]).toBe(DEFAULT_RULES.training.outcomes.minKeyMin);
    expect(after[1]!).toBeGreaterThan(after[0]!);
    expect(after[1]!).toBeLessThanOrEqual(20);
  });
});

describe('6. volume that comes back (HEUR-014, HEUR-031)', () => {
  it('being tired today does not cut a week that starts eight days from now; pain still does', () => {
    const r: Runner = { ...RUNNERS.lowVolumeFast };
    const added = (checkIn: Partial<CheckIn> | null) => {
      const s = live(r, { stopAfter: 13, checkIns: (n, date) => (n === 7 && checkIn ? [{ date, ...checkIn } as CheckIn] : []) });
      const day = s.days[7]!;
      const from = addDays(START, 14);
      return { week: day.plan.items.filter((i) => i.kind === 'run' && i.date >= from && i.date < addDays(from, 7)), near: day.plan.items.filter((i) => i.kind === 'run' && i.date >= day.date && i.date <= addDays(day.date, 2)) };
    };
    const km = (x: PlanItem[]) => x.reduce((a, i) => a + i.distanceM!, 0);
    const fresh = added(null);
    const tired = added({ fatigue: 4, mood: 2 });
    expect(km(fresh.week)).toBeGreaterThan(15000);
    expect(km(tired.week)).toBeGreaterThanOrEqual(km(fresh.week) * 0.98);
    expect(tired.week.map((i) => i.sessionType).sort()).toEqual(fresh.week.map((i) => i.sessionType).sort());
    expect(tired.near.every((i) => !i.isHard)).toBe(true);
    expect(km(added({ pain: { location: 'genoll', severity: 5 } }).week)).toBeLessThan(km(fresh.week) * 0.9);
  });
});
