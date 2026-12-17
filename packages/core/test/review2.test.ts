import { describe, expect, it } from 'vitest';
import { computeLoad, evaluateRecovery } from '../src/load';
import { generatePlan, paceContext, planSeason } from '../src/training';
import { replan } from '../src/versions';
import { validatePlan } from '../src/validator';
import { predict } from '../src/prediction';
import { DEFAULT_RULES } from '../src/rules';
import { assessSessions } from '../src/outcomes';
import { rollingCapM, loadSeries, workMinutes } from '../src/rolling';
import { addDays, diffDays } from '../src/dates';
import { buildRunSession } from '../src/library';
import type { CheckIn, PlanItem, PlanVersion, RawActivity, SessionOutcome } from '../src/types';
import { CREATED_AT, TODAY, classify, planInput, run, syntheticHistory } from './fixtures';

/* Second independent review: each case failed before it was fixed. Synthetic data only. */
const day = (n: number) => addDays(TODAY, n);
const loadFrom = (raws: RawActivity[], asOf: string, over: Parameters<typeof computeLoad>[3] = {}) => computeLoad(classify(raws, asOf), asOf, undefined, over);
const runs = (p: PlanVersion) => p.items.filter((i) => i.kind === 'run');
const key = (p: PlanVersion) => runs(p).find((i) => i.isHard && i.sessionType !== 'long')!;
const half = (n: number) => ({ raceDate: day(n), distanceM: 21097.5, targetTimeS: 5400, name: 'Mitja sintètica' });

describe('SAFE-008 24 hours without symptoms are 24 hours in any time zone', () => {
  const fever = (at: string): CheckIn => ({ date: '2031-07-02', illnessSymptoms: ['fever'], at }) as CheckIn;
  const fine = (date: string, at: string): CheckIn => ({ date, symptomFree: true, at }) as CheckIn;
  const held = (list: CheckIn[], asOf: string) => evaluateRecovery(list, asOf).hold.active;
  it('fever told at 01:50 in Madrid, still the day before in UTC', () => {
    const ill = fever('2031-07-01T23:50:00Z');
    expect(held([ill, fine('2031-07-03', '2031-07-02T22:05:00Z')], '2031-07-03')).toBe(true);
    expect(held([ill, fine('2031-07-03', '2031-07-03T06:00:00Z')], '2031-07-03')).toBe(false);
  });
});

describe('SAFE-001 a mild pain without an answer pauses every bit of faster running', () => {
  const goal = half(6);
  const input = planInput({ goal });
  const plan = generatePlan(input);
  const sore: CheckIn[] = [{ date: TODAY, pain: { location: 'genoll', severity: 2 } } as CheckIn];
  it('also the short blocks of the taper, planned or locked', () => {
    const taper = runs(plan).find((i) => i.sessionType === 'taper')!;
    expect(workMinutes(taper)).toBeGreaterThan(0);
    for (const locked of [false, true]) {
      const previous = { ...plan, items: plan.items.map((i) => (i.id === taper.id ? { ...i, locked } : i)) };
      const next = replan({ previous, events: [], input: planInput({ goal, checkIns: sore }), today: TODAY, createdAt: CREATED_AT });
      const i = next.version.items.find((x) => x.id === taper.id)!;
      expect(i.blockedBySafety === true || workMinutes(i) === 0, `locked ${locked}`).toBe(true);
      expect(validatePlan(next.version, next.validationContext).errors).toEqual([]);
    }
  });
});

describe('SAFE-001 a mild pain without an answer keeps the long run easy', () => {
  it('a race-pace finish goes away and the distance stays', () => {
    const input = planInput();
    const plan = generatePlan(input);
    const long = runs(plan).find((i) => i.sessionType === 'long')!;
    const spec = buildRunSession('long', { paces: { ...paceContext(input.fitness, input.load, DEFAULT_RULES, input.goal).paces, goal: { min: 250, max: 260 } } as never, easyPaceSPerKm: 350, targetDistanceM: long.distanceM!, maxMinutes: 200, goalFinishMin: 10 })!;
    expect(spec.intensityMinutes.moderate).toBeGreaterThan(0);
    const sore: CheckIn[] = [{ date: TODAY, pain: { location: 'genoll', severity: 2 } } as CheckIn];
    for (const locked of [false, true]) {
      const previous = { ...plan, items: plan.items.map((i) => (i.id === long.id ? { ...i, run: spec, locked } : i)) };
      const next = replan({ previous, events: [], input: planInput({ checkIns: sore }), today: TODAY, createdAt: CREATED_AT });
      const i = next.version.items.find((x) => x.id === long.id)!;
      if (locked) expect(i.blockedBySafety).toBe(true);
      else {
        expect(workMinutes(i)).toBe(0);
        expect(i.blockedBySafety).not.toBe(true);
        expect(i.distanceM!).toBeGreaterThanOrEqual(long.distanceM! * 0.95);
      }
      expect(validatePlan(next.version, next.validationContext).errors).toEqual([]);
    }
  });
});

describe('HEUR-018 sessions that come back after a pause count for the cap', () => {
  it('three runs, one of them paused until today', () => {
    const raws = Array.from({ length: 6 }, (_, w) => run(day(-7 * w - 3), 6, '5:40', { id: `h${w}` }));
    const load = loadFrom(raws, day(-1));
    const base = generatePlan(planInput({ goal: null, load }));
    const proto = runs(base)[0]!;
    const easy = (n: number, extra: Partial<PlanItem> = {}): PlanItem => ({ ...proto, id: `${day(n)}:run`, date: day(n), distanceM: 3600, durationMin: 21, sessionType: 'easy', isHard: false, intensity: 'easy', run: { ...proto.run!, type: 'easy', estDistanceM: 3600, estDurationMin: 21 }, ...extra });
    const previous: PlanVersion = { ...base, items: [easy(0, { blockedBySafety: true }), easy(2), easy(4)] };
    const r = replan({ previous, events: [], input: planInput({ goal: null, load }), today: TODAY, createdAt: CREATED_AT }).version;
    const series = loadSeries(load, r.items, TODAY);
    for (let n = 0; n <= 6; n++) {
      let sum = 0;
      for (let k = 0; k < 7; k++) sum += series(day(n - k));
      expect(sum, `day ${n}`).toBeLessThanOrEqual(rollingCapM(series, day(n)) + 100);
    }
  });
});

describe('HEUR-021 what is not known does not count as done', () => {
  const pain: CheckIn[] = [
    { date: day(-5), pain: { location: 'genoll', severity: 2 } } as CheckIn,
    { date: day(-4), painResolved: ['genoll'] } as CheckIn,
  ];
  const unknown: SessionOutcome[] = [{ itemId: 'x', date: day(-2), sessionType: 'tempo', isKey: true, status: 'unknown', workMin: 24, activityId: 'a' }];
  it('after a pain, a session without a result does not bring the whole dose back', () => {
    const first = (outcomes: SessionOutcome[]) => workMinutes(key(generatePlan(planInput({ checkIns: pain, outcomes }))));
    expect(first([])).toBe(12);
    expect(first(unknown)).toBe(12);
  });
  it('a quiet jog of the same length is not the session that was planned', () => {
    const plan = generatePlan(planInput());
    const tempo = key(plan);
    const jog = (rpe: number) => classify([run(tempo.date, tempo.distanceM! / 1000, '6:10', { id: 'jog', declaredKind: 'easy', rpe })], addDays(tempo.date, 1));
    const status = (rpe: number) => assessSessions({ items: [tempo], activities: jog(rpe), asOf: addDays(tempo.date, 1) })[0]!.status;
    expect(status(3)).toBe('unknown');
    expect(status(7)).toBe('done');
  });
});

describe('the dose that is left decides the week, and key sessions keep their distance', () => {
  it('a failed session also leaves its room to the rest of the week', () => {
    const failed: SessionOutcome[] = [{ itemId: 'x', date: day(-7), sessionType: 'tempo', isKey: true, status: 'failed', workMin: 24, activityId: 'a' }];
    const week = (outcomes: SessionOutcome[]) => runs(generatePlan(planInput({ outcomes }))).filter((i) => i.date < day(7));
    const km = (x: PlanItem[]) => x.reduce((a, i) => a + i.distanceM!, 0);
    expect(workMinutes(week(failed).find((i) => i.isHard && i.sessionType !== 'long')!)).toBeLessThan(24);
    expect(km(week(failed))).toBeGreaterThanOrEqual(km(week([])) * 0.97);
  });
  it('a key session is not put two days before a locked one in the taper', () => {
    const goal = half(16);
    const proto = runs(generatePlan(planInput({ goal: half(6) }))).find((i) => i.sessionType === 'taper')!;
    const locked: PlanItem = { ...proto, id: `${day(3)}:run`, date: day(3), locked: true };
    const p = generatePlan(planInput({ goal, lockedItems: [locked], preferences: { ...planInput().preferences, runDaysPerWeek: { min: 4, max: 4 } } }));
    const keys = runs(p).filter((i) => i.sessionType !== 'long' && workMinutes(i) > 0).map((i) => i.date);
    expect(keys).toContain(day(3));
    for (const d of keys) if (d !== day(3)) expect(Math.abs(diffDays(d, day(3))), d).toBeGreaterThanOrEqual(3);
  });
});

describe('HEUR-014 the weeks after a break do not go down', () => {
  it('the second week is not shorter than the first', () => {
    const raws = syntheticHistory(day(-8), { weeks: 8, weeklyKm: 20, runsPerWeek: 3, easyPace: '5:10' });
    const confirmedInactivity = [{ from: day(-7), to: day(-1), reason: 'other' } as never];
    const input = (start: number, over = {}) => planInput({ startDate: day(start), goal: half(80), load: loadFrom(raws, day(-1), { confirmedInactivity }), confirmedInactivity, ...over });
    const first = generatePlan(input(0, { horizonDays: 7 }));
    const next = replan({ previous: first, events: [], input: input(0), today: TODAY, createdAt: CREATED_AT }).version;
    const km = (a: number) => runs(next).filter((i) => i.date >= day(a) && i.date < day(a + 7)).reduce((x, i) => x + i.distanceM!, 0);
    expect(km(0)).toBeGreaterThan(0);
    expect(km(7)).toBeGreaterThanOrEqual(km(0) * 0.97);
  });
});

describe('HEUR-001 an old mark over the race distance does not hide recent training', () => {
  it('gives the same as without a target distance', () => {
    const D = '2030-10-01';
    const raws: RawActivity[] = [run(D, 10, '0:00', { id: 'm', avgPace: null, movingTime: 2700, elapsedTime: 2700, declaredKind: 'test', declaredEffort: 'max_test' })];
    for (let n = 20; n <= 140; n += 20) raws.push(run(addDays(D, n), 6, '5:40', { id: `e${n}`, declaredKind: 'easy' }));
    // Several on different days: one good run does not move form (0.6.0).
    for (const d of ['2031-02-11', '2031-02-18', '2031-02-25']) raws.push(run(d, 10, '0:00', { id: `q${d}`, avgPace: null, movingTime: 2500, elapsedTime: 2500, declaredKind: 'quality' }));
    const p = predict({ efforts: classify(raws, TODAY), targetDistanceM: 10000, asOf: TODAY });
    expect(p.expectedTimeS!).toBeLessThan(2600);
  });
});

describe('third review', () => {
  const D = '2030-07-15';
  it('HEUR-018 taking a run out for a real rest day does not leave the next week over the cap', () => {
    const raws = Array.from({ length: 6 }, (_, w) => run(day(-7 * w - 7), 6, '5:40', { id: `h${w}` }));
    const load = loadFrom(raws, day(-1));
    const base = generatePlan(planInput({ goal: null, load }));
    const proto = runs(base)[0]!;
    const gym = generatePlan(planInput()).items.find((i) => i.kind === 'strength')!;
    const easy = (n: number, m: number, extra: Partial<PlanItem> = {}): PlanItem => ({ ...proto, id: `${day(n)}:run`, date: day(n), distanceM: m, durationMin: Math.round(m / 170), sessionType: 'easy', isHard: false, intensity: 'easy', locked: false, run: { ...proto.run!, type: 'easy', estDistanceM: m, estDurationMin: Math.round(m / 170) }, ...extra });
    const items = [easy(0, 2500), easy(1, 2500), ...[2, 3, 4, 5].map((n) => ({ ...gym, id: `${day(n)}:strength`, date: day(n), locked: true })), easy(6, 2500, { blockedBySafety: true }), easy(9, 4500), easy(13, 4500)].sort((a, b) => a.date.localeCompare(b.date));
    const r = replan({ previous: { ...base, items }, events: [], input: planInput({ goal: null, load }), today: TODAY, createdAt: CREATED_AT }).version;
    const series = loadSeries(load, r.items, TODAY);
    for (let n = 0; n <= 13; n++) {
      let sum = 0;
      for (let k = 0; k < 7; k++) sum += series(day(n - k));
      expect(sum, `day ${n}`).toBeLessThanOrEqual(rollingCapM(series, day(n)) + 100);
    }
  });
  it('HEUR-021 a session without a result does not raise the next dose over the last known one', () => {
    const done: SessionOutcome = { itemId: 'a', date: day(-9), sessionType: 'tempo', isKey: true, status: 'done', workMin: 12, activityId: 'a' };
    const first = (outcomes: SessionOutcome[]) => workMinutes(key(generatePlan(planInput({ outcomes }))));
    expect(first([done, { ...done, itemId: 'b', date: day(-2), status: 'unknown', workMin: 32, activityId: 'b' }])).toBeLessThanOrEqual(first([done]));
  });
  it('HEUR-020 a key session locked in the next plan week also counts for the spacing', () => {
    const proto = runs(generatePlan(planInput({ goal: half(6) }))).find((i) => i.sessionType === 'taper')!;
    const locked: PlanItem = { ...proto, id: `${day(7)}:run`, date: day(7), locked: true };
    const p = generatePlan(planInput({ goal: half(10), lockedItems: [locked] }));
    for (const i of runs(p)) if (i.date !== day(7) && i.sessionType !== 'long' && workMinutes(i) > 0) expect(Math.abs(diffDays(i.date, day(7))), i.date).toBeGreaterThanOrEqual(3);
  });
  it('HEUR-002 a worse mark waiting for a second look does not hide recent training once it is old', () => {
    const mark = (n: number, km: number, s: number) => run(addDays(D, n), km, '0:00', { id: `m${n}`, avgPace: null, movingTime: s, elapsedTime: s, declaredKind: 'test', declaredEffort: 'max_test' });
    const raws: RawActivity[] = [mark(0, 10, 2400), mark(80, 8, 2800)];
    for (let n = 20; n <= 220; n += 20) if (n !== 80) raws.push(run(addDays(D, n), 6, '5:40', { id: `e${n}`, declaredKind: 'easy' }));
    for (const n of [214, 221, 228]) raws.push(run(addDays(D, n), 10, '0:00', { id: `q${n}`, avgPace: null, movingTime: 2300, elapsedTime: 2300, declaredKind: 'quality' }));
    const p = predict({ efforts: classify(raws, addDays(D, 230)), targetDistanceM: 10000, asOf: addDays(D, 230) });
    expect(p.expectedTimeS!).toBeLessThan(2450);
  });
  it('HEUR-016 the outline shown and the plan agree after a confirmed break', () => {
    const raws = [...syntheticHistory(day(-16), { weeks: 8, weeklyKm: 28, runsPerWeek: 4 }), run(day(-6), 8, '5:50', { id: 'r1' }), run(day(-4), 7, '5:50', { id: 'r2' }), run(day(-2), 9, '5:50', { id: 'r3' })];
    const confirmedInactivity = [{ from: day(-15), to: day(-9), reason: 'other' } as never];
    for (let d = 56; d <= 91; d += 7) {
      const outline = planSeason(planInput({ goal: { ...half(d), distanceM: 10000, targetTimeS: 2700 }, load: loadFrom(raws, day(-1), { confirmedInactivity }), confirmedInactivity }))!;
      expect(outline.weeks.slice(0, 3).some((w) => w.recoveryWeek), `race in ${d} days`).toBe(false);
    }
  });
});
