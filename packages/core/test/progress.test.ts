import { describe, expect, it } from 'vitest';
import { addDays } from '../src/dates';
import { classifyActivities, deriveFitnessProfile, normalizeActivities } from '../src/fitness';
import { assessSessions, applyOutcomes, growthHeldUntil } from '../src/outcomes';
import { computeLoad, plannedDistance } from '../src/load';
import { isKeyRun, rollingCapM, workMinutes } from '../src/rolling';
import { DEFAULT_RULES } from '../src/rules';
import { planSeason } from '../src/training';
import { everyDay, HM, live, START, type Runner } from './live';
import type { CheckIn, PlanItem, RawActivity } from '../src/types';

/* Done, assimilated and fitter are three different things. Fictional runners. */
const shares: Array<[number, number]> = [[1, 0.45], [3, 0.275], [6, 0.275]];
const runner = (km: number, abil = 2700): Runner => ({ weeks: 11, hist: Array.from({ length: 8 }, (_, w) => shares.map(([d, k]) => [w * 7 + d, k * km] as [number, number])).flat(), abil, goal: { distanceM: HM, timeS: 5700 }, runs: 3, gym: 2, long: 'fri', mins: everyDay(75, { fri: 150 }), gymDays: ['tue', 'thu', 'sat'] });
const kmOf = (s: ReturnType<typeof live>) => Array.from({ length: 11 }, (_, w) => s.done.filter((d) => d.date >= addDays(START, w * 7) && d.date < addDays(START, w * 7 + 7)).reduce((a, d) => a + d.distanceM, 0) / 1000);
const D = START;
const first = live(runner(30), { stopAfter: 0 }).days[0]!.plan;
const key = first.items.find((i) => isKeyRun(i) && i.sessionType !== 'test')!;

const raw = (date: string, km: number, pace: number, extra: Partial<RawActivity> = {}): RawActivity => ({ id: `${date}-${km}`, source: 'demo', sport: 'run', start: `${date}T17:00:00Z`, distance: { value: km, unit: 'km' }, movingTime: Math.round(km * pace), elapsedTime: Math.round(km * pace), avgHr: 140, maxHr: 150, ...extra });
const usual = [5, 8, 12, 15, 19, 22].map((n) => raw(addDays(key.date, -n), 7, 340, { rpe: 3, declaredKind: 'easy' }));
const session = (extra: Partial<RawActivity> = {}) => raw(key.date, key.distanceM! / 1000, (key.durationMin * 60) / (key.distanceM! / 1000), { avgHr: 160, rpe: 7, declaredKind: 'quality', ...extra });
const how = (acts: RawActivity[], checkIns: CheckIn[] = [], on = 4, more: { items?: PlanItem[]; blockRpe?: Record<string, number> } = {}) => {
  const asOf = addDays(key.date, on);
  const seen = classifyActivities(normalizeActivities([...usual, ...acts]), { asOf });
  return assessSessions({ items: more.items ?? [key], activities: seen, checkIns, asOf, ...(more.blockRpe ? { blockRpe: more.blockRpe } : {}) })[0]!;
};
const next = (n: number, pace: number, extra: Partial<RawActivity> = {}) => raw(addDays(key.date, n), 7, pace, { declaredKind: 'easy', ...extra });

describe('executed and assimilated are told apart', () => {
  it('done and nothing else known: assimilation is unknown', () => {
    expect(how([session()])).toMatchObject({ status: 'done', assimilated: 'unknown' });
  });
  it('a good sign and no bad one: yes', () => {
    expect(how([session(), next(2, 340, { rpe: 3 })]).assimilated).toBe('yes');
    expect(how([session(), next(2, 340)]).assimilated).toBe('yes');
    expect(how([session()], [{ date: addDays(key.date, 1), mood: 4 }]).assimilated).toBe('yes');
  });
  it('one tired day after hard work decides nothing; several signs do, and so does pain', () => {
    const tired = (n: number): CheckIn => ({ date: addDays(key.date, n), fatigue: 4, mood: 2 });
    expect(how([session()], [tired(1)])).toMatchObject({ status: 'done', assimilated: 'unknown' });
    expect(how([session()], [tired(1), tired(2)])).toMatchObject({ status: 'done', assimilated: 'no' });
    expect(how([session(), next(2, 340, { rpe: 7 })], [tired(1)]).assimilated).toBe('no');
    expect(how([session(), next(2, 340, { avgHr: 156, rpe: 6 })]).assimilated).toBe('no');
    expect(how([session()], [{ date: addDays(key.date, 1), pain: { location: 'genoll', severity: 2 } }]).assimilated).toBe('no');
    expect(how([session()], [{ date: addDays(key.date, 1), pain: { location: 'genoll', severity: 0 } }]).assimilated).toBe('unknown');
  });
  it('going slower on purpose is not a bad sign', () => {
    expect(how([session(), next(2, 400, { avgHr: 128 })]).assimilated).not.toBe('no');
  });
  it('the effort of the blocks is not the effort of the whole run', () => {
    expect(how([session({ rpe: 4 })]).status).toBe('done');
    const id = session().id as string;
    expect(how([session({ rpe: 6 })], [], 4, { blockRpe: { [id]: 9 } }).status).toBe('borderline');
    expect(how([session({ rpe: 6 })], [], 4, { blockRpe: { [id]: 10 } }).status).toBe('failed');
    expect(how([session({ rpe: 4 })], [], 4, { blockRpe: { [id]: 7 } }).status).toBe('done');
  });
  it('a long or easy run at a slower pace for the planned time is not cut short', () => {
    const long = first.items.find((i) => i.sessionType === 'long')!;
    const km = (long.distanceM! / 1000) * 0.78;
    const acts = classifyActivities(normalizeActivities([...usual, raw(long.date, km, (long.durationMin * 60) / km, { rpe: 4, declaredKind: 'long' })]), { asOf: long.date });
    expect(assessSessions({ items: [long], activities: acts, asOf: long.date })[0]!.status).toBe('done');
  });
});

describe('what each one changes', () => {
  const ctx = { paces: {}, easyPaceSPerKm: 340, rules: DEFAULT_RULES };
  const coming = { ...key, id: 'next', date: addDays(key.date, 7), run: { ...key.run!, blocks: [{ ...key.run!.blocks.find((b) => b.zone !== 'easy')!, reps: 2, workMin: 12 }] } } as PlanItem;
  const doneKey = { itemId: key.id, date: key.date, sessionType: key.sessionType, isKey: true, status: 'done' as const, workMin: 12, activityId: 'a' };
  const after = (assimilated?: 'yes' | 'no' | 'unknown') => workMinutes(applyOutcomes([coming], { outcomes: [{ ...doneKey, ...(assimilated ? { assimilated } : {}) }], today: addDays(key.date, 3), weeklyM: 30000, ctx })[0]!);
  it('the planned step stands when it is good or unknown, and waits when it was not assimilated', () => {
    expect(after('yes')).toBe(after());
    expect(after('unknown')).toBe(after());
    expect(after('yes')).toBeGreaterThan(12);
    expect(after('no')).toBeLessThanOrEqual(12);
  });
  it('volume waits for a week, and only then', () => {
    const o = [{ ...doneKey, assimilated: 'no' as const }];
    expect(growthHeldUntil(o, addDays(key.date, 3))).toBe(addDays(key.date, 7));
    expect(growthHeldUntil(o, addDays(key.date, 8))).toBeNull();
    expect(growthHeldUntil([{ ...doneKey, assimilated: 'unknown' }], addDays(key.date, 3))).toBeNull();
    const series = () => 4000;
    expect(rollingCapM(series, D, DEFAULT_RULES, true)).toBe(28000);
    expect(rollingCapM(series, D)).toBeGreaterThan(28000);
  });
  it('a hold never lets the week be larger than without it', () => {
    for (const m of [3000, 5000, 12000, 30000]) {
      const series = (d: string) => (d < D ? m / 7 : m);
      const end = addDays(D, -1);
      expect(rollingCapM(series, end, DEFAULT_RULES, true)).toBeLessThanOrEqual(m + 1);
      expect(rollingCapM(series, end, DEFAULT_RULES, true)).toBeLessThan(rollingCapM(series, end, DEFAULT_RULES));
    }
  });
  it('a later session nobody knows about does not end the hold; one that was assimilated does', () => {
    const later = (assimilated: 'yes' | 'unknown') => growthHeldUntil([{ ...doneKey, assimilated: 'no' }, { ...doneKey, itemId: 'b', date: addDays(key.date, 3), assimilated }], addDays(key.date, 4));
    expect(later('unknown')).toBe(addDays(key.date, 7));
    expect(later('yes')).toBeNull();
  });
  it('a low effort does not speed anything up', () => {
    const at = (rpe: number) => how([session({ rpe })]);
    expect({ ...at(4), assimilated: null }).toEqual({ ...at(6), assimilated: null });
  });
  it('two tired days after every session slow a season down, and never break it', () => {
    const calm = live(runner(30), { app: true });
    const tired = live(runner(30), { app: true, checkIns: (n, date) => (n % 7 === 1 || n % 7 === 3 ? [{ date, fatigue: 4 }] : []) });
    expect(tired.days.flatMap((d) => d.errors)).toEqual([]);
    expect(kmOf(tired).slice(0, 8).reduce((a, b) => a + b, 0)).toBeLessThan(kmOf(calm).slice(0, 8).reduce((a, b) => a + b, 0));
  });
});

describe('form goes up with consistent evidence', () => {
  const hard = (n: number, pace: number) => raw(addDays(D, n), 8, pace, { rpe: 8, declaredKind: 'quality', declaredEffort: 'controlled', avgHr: 168 });
  const thr = (raws: RawActivity[], on: number) => deriveFitnessProfile(classifyActivities(normalizeActivities(raws), { asOf: addDays(D, on) }), addDays(D, on), DEFAULT_RULES, { targetDistanceM: HM }).thresholdPaceSPerKm!;
  const start = [hard(0, 300), hard(7, 302)];
  it('one or two better sessions change nothing; three on different days over a week do', () => {
    const v = thr(start, 60);
    expect(thr([...start, hard(30, 280)], 60)).toBe(v);
    expect(thr([...start, hard(30, 280), hard(37, 282)], 60)).toBe(v);
    expect(thr([...start, hard(30, 280), hard(37, 282), hard(44, 281)], 60)).toBeLessThan(v);
    expect(thr([...start, hard(30, 280), hard(31, 282), hard(32, 281)], 60)).toBe(v);
  });
  it('what was run before the plan forms the reading it starts from', () => {
    const at = (raws: RawActivity[], startedOn: string) => deriveFitnessProfile(classifyActivities(normalizeActivities(raws), { asOf: addDays(D, 60) }), addDays(D, 60), DEFAULT_RULES, { targetDistanceM: HM, startedOn }).thresholdPaceSPerKm!;
    const raws = [...start, hard(30, 280)];
    expect(at(raws, addDays(D, 40))).toBeLessThan(thr(start, 60));
    expect(at(raws, addDays(D, 20))).toBe(thr(start, 60));
  });
  it('once the plan has started, the first reading is not raised by the next run alone', () => {
    const at = (raws: RawActivity[]) => deriveFitnessProfile(classifyActivities(normalizeActivities(raws), { asOf: addDays(D, 60) }), addDays(D, 60), DEFAULT_RULES, { targetDistanceM: HM, startedOn: D }).thresholdPaceSPerKm!;
    expect(at([hard(1, 330), hard(4, 300)])).toBe(at([hard(1, 330)]));
    expect(at([hard(1, 330), hard(4, 300), hard(7, 300), hard(12, 300)])).toBeLessThan(at([hard(1, 330)]));
  });
  it('a plan that starts on the last day of a break, with a run that day, still has a reading', () => {
    const raws = [hard(1, 300), hard(16, 300)];
    const p = deriveFitnessProfile(classifyActivities(normalizeActivities(raws), { asOf: addDays(D, 17) }), addDays(D, 17), DEFAULT_RULES, { targetDistanceM: HM, startedOn: addDays(D, 16), confirmedInactivity: [{ from: addDays(D, 2), to: addDays(D, 16) }] });
    expect(p.thresholdPaceSPerKm).not.toBeNull();
  });
  it('after a break, what was run before it does not bring form back', () => {
    const at = (raws: RawActivity[]) => deriveFitnessProfile(classifyActivities(normalizeActivities(raws), { asOf: addDays(D, 60) }), addDays(D, 60), DEFAULT_RULES, { targetDistanceM: HM, startedOn: addDays(D, 14), confirmedInactivity: [{ from: addDays(D, 15), to: addDays(D, 35) }] }).thresholdPaceSPerKm!;
    const old = [hard(0, 300), hard(7, 300), hard(14, 300)];
    expect(at([...old, hard(36, 345)])).toBe(at(old));
    expect(at([...old, hard(35, 298)])).toBe(at(old)); // on the last day of the break
    expect(at([...old, hard(36, 298), hard(40, 298), hard(44, 298)])).toBeLessThan(at(old));
  });
  it('a race or a test changes it at once', () => {
    expect(thr([...start, raw(addDays(D, 30), 10, 270, { rpe: 10, declaredKind: 'test', declaredEffort: 'max_test' })], 60)).toBeLessThan(thr(start, 60));
  });
  it('the order of the first two runs does not matter', () => {
    expect(thr([hard(0, 310), hard(4, 280)], 10)).toBe(thr([hard(0, 280), hard(4, 310)], 10));
  });
});

describe('easy pace', () => {
  it('a few faster easy runs do not pull the range', () => {
    const base = [raw(addDays(D, -20), 8, 300, { rpe: 8, declaredKind: 'quality', declaredEffort: 'controlled' })];
    const at = (pace: number) => deriveFitnessProfile(classifyActivities(normalizeActivities([...base, ...[3, 6, 9, 12].map((n) => raw(addDays(D, -n), 8, pace, { declaredKind: 'easy', rpe: 3 }))]), { asOf: D }), D, DEFAULT_RULES, { targetDistanceM: HM });
    const zone = (p: ReturnType<typeof at>, z: string) => p.paceRanges.find((r) => r.zone === z)!.paceSPerKm!;
    expect(zone(at(310), 'easy')).toEqual(zone(at(380), 'easy'));
    const p = at(340);
    expect(zone(p, 'easy').min / p.thresholdPaceSPerKm!).toBeCloseTo(1.16, 6);
    expect(zone(p, 'easy').max / p.thresholdPaceSPerKm!).toBeCloseTo(1.29, 6);
    expect(zone(p, 'easy').min).toBeGreaterThanOrEqual(zone(p, 'steady').max);
  });
});

describe('distance really run', () => {
  const asked = (s: ReturnType<typeof live>) => Array.from({ length: 11 }, (_, w) => s.done.filter((d) => d.date >= addDays(START, w * 7) && d.date < addDays(START, w * 7 + 7)).reduce((a, d) => a + d.item.distanceM!, 0) / 1000);
  const bigKey = (share: number) => live(runner(30), { app: true, share: (i, n) => (n < 8 && isKeyRun(i) ? share : 1) });
  it('counts whole in the week and for the cap', () => {
    const items = [{ ...key, date: D, distanceM: 5800 }, { ...key, id: 'b', date: addDays(D, 2), distanceM: 5000 }];
    const acts = classifyActivities(normalizeActivities([raw(D, 7.4, 330)]), { asOf: addDays(D, 1) });
    const load = computeLoad(acts, addDays(D, 1), DEFAULT_RULES, { planned: plannedDistance(items) });
    expect(load.last7.runDistanceM).toBe(7400);
    expect(load.runByDate[D]).toBe(7400);
  });
  it('one week far above the plan does not raise the level; four of them do', () => {
    const start = addDays(D, -27);
    const byDate = Object.fromEntries(Array.from({ length: 28 }, (_, n) => [addDays(start, n), 20000 / 7]));
    const level = (weeks: number[]) => {
      const raws = weeks.flatMap((km, w) => [1, 3, 5].map((d) => raw(addDays(start, w * 7 + d), km / 3, 340, { rpe: 3 })));
      return computeLoad(classifyActivities(normalizeActivities(raws), { asOf: D }), D, DEFAULT_RULES, { planned: { from: start, byDate } });
    };
    expect(level([20, 20, 20, 50]).usualWeeklyRunDistanceM).toBeCloseTo(20000, -2);
    expect(level([20, 20, 20, 50]).bestWeeklyRunDistanceM).toBeCloseTo(20000, -2);
    expect(level([20, 20, 20, 50]).weeklyAvgRunDistanceM).toBeCloseTo(27500, -2);
    expect(level([26, 26, 26, 26]).usualWeeklyRunDistanceM).toBeCloseTo(26000, -2);
  });
  it('one longer session is not taken back, and does not raise the next weeks', () => {
    const [plain, more] = [bigKey(1), bigKey(1.28)];
    expect(kmOf(more)[1]!).toBeGreaterThan(kmOf(plain)[1]! + 1);
    // Its own week may hold less, because the cap counts what was run; the later ones are the planned ones.
    asked(plain).forEach((km, w) => w > 0 && expect(Math.abs(asked(more)[w]! - km), `week ${w}`).toBeLessThan(0.1));
    expect(more.days.flatMap((d) => d.errors)).toEqual([]);
  });
});

describe('the peak is a destination, not a debt', () => {
  it('a missed week is not made up for', () => {
    const r = runner(30);
    const [all, lost] = [live(r, { app: true }), live(r, { app: true, lostWeek: 4 })];
    expect(Math.max(...kmOf(lost))).toBeLessThanOrEqual(Math.max(...kmOf(all)) + 0.5);
    expect(planSeason(lost.input)).toBeDefined();
  });
  it('the text says it depends on how the weeks go', () => {
    const o = planSeason(live(runner(30), { stopAfter: 0 }).input)!;
    expect(o.checkpoints.find((c) => c.key === 'long_run')!.text).toMatch(/[Ss]i tot va bé/);
  });
});
