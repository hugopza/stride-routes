import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { DEFAULT_RULES } from '../src/rules';
import { addDays } from '../src/dates';
import { predict } from '../src/prediction';
import { deriveFitnessProfile } from '../src/fitness';
import { HALF_MARATHON_M, formatDuration } from '../src/units';
import type { PredictionInput, RawActivity } from '../src/types';
import { classify, run } from './fixtures';

/** Fictional runner. Day 0 is the first day of the season. */
const D0 = '2031-01-06';
const day = (n: number) => addDays(D0, n);
const mark = (id: string, n: number, km: number, s: number, x: Partial<RawActivity> = {}) =>
  run(day(n), km, '0:00', { id, avgPace: null, movingTime: s, elapsedTime: s, declaredKind: 'test', declaredEffort: 'max_test', ...x });
const hard = (id: string, n: number, km: number, s: number, x: Partial<RawActivity> = {}) => mark(id, n, km, s, { declaredKind: 'quality', declaredEffort: null, ...x });
const easy = (id: string, n: number, sPerKm: number, hr: number, x: Partial<RawActivity> = {}) =>
  run(day(n), 6, '0:00', { id, avgPace: null, movingTime: 6 * sPerKm, elapsedTime: 6 * sPerKm, avgHr: hr, declaredKind: 'easy', ...x });
const at = (raws: RawActivity[], n: number, over: Partial<PredictionInput> = {}) =>
  predict({ efforts: classify(raws, day(n)), targetDistanceM: HALF_MARATHON_M, asOf: day(n), ...over });
const T = (raws: RawActivity[], n: number, over: Partial<PredictionInput> = {}) => at(raws, n, over).expectedTimeS as number;
const eq = (km: number, s: number) => s * Math.pow(HALF_MARATHON_M / (km * 1000), 1.07);

describe('one estimate for paces and prediction (HEUR-001/002)', () => {
  const base = mark('m1', 0, 10, 2700);

  it('uses k = 1.07, and the paces rest on the same effort', () => {
    expect(T([base], 5)).toBeCloseTo(eq(10, 2700), 6);
    const f = deriveFitnessProfile(classify([base], day(5)), day(5), DEFAULT_RULES, { targetDistanceM: HALF_MARATHON_M });
    expect(f.basis?.activityId).toBe('m1');
    const hour = 3600 / (f.thresholdPaceSPerKm! / 1000) / 1; // metres in one hour at threshold
    expect(T([base], 5)).toBeCloseTo(3600 * Math.pow(HALF_MARATHON_M / hour, 1.07), 4);
  });

  it('a day passing, or a fast mark leaving the window, never changes the value', () => {
    const raws = [mark('fast', 0, 10, 2600), hard('slow', 60, 10, 2900), hard('slow2', 100, 8, 2350)];
    const before = T(raws, 110);
    for (const n of [119, 120, 121, 122, 140, 180]) expect(T(raws, n)).toBeCloseTo(before, 6);
    expect(at(raws, 180).range!.slowS).toBeGreaterThan(at(raws, 110).range!.slowS);
  });

  it('easy runs, intervals, heat or illness days do not move it', () => {
    const v = T([base], 40);
    expect(T([base, easy('e', 30, 420, 165)], 40)).toBe(v);
    expect(T([base, hard('i', 30, 6, 2100)], 40)).toBe(v);
    const steady = [4, 8, 12, 16, 20].map((n) => easy(`b${n}`, n, 330, 148));
    const slow = [45, 50, 56].map((n) => easy(`s${n}`, n, 360, 150));
    const hot = { excludeDates: [45, 50, 56].map(day) };
    expect(T([base, ...steady, ...slow], 60, hot)).toBe(v);
  });

  it('three tired days in a row are not a loss of form; three comparable runs over a week ask for a control and cost 2 % at most', () => {
    const v = T([base], 60);
    const steady = [4, 8, 12, 16, 20, 24].map((n) => easy(`b${n}`, n, 330, 148));
    expect(T([base, ...steady, ...[57, 58, 59].map((n) => easy(`s${n}`, n, 360, 150))], 60)).toBe(v);
    const p = at([base, ...steady, ...[46, 52, 58].map((n) => easy(`s${n}`, n, 372, 152))], 60);
    expect(p.expectedTimeS! / v).toBeGreaterThan(1.005);
    expect(p.expectedTimeS! / v).toBeLessThanOrEqual(1.02 + 1e-9);
    expect(p.assumptions.some((a) => a.key === 'comparable_runs')).toBe(true);
  });

  it('easy runs made slower on purpose, at a lower heart rate, are not a loss of form', () => {
    const v = T([base], 60);
    const steady = [4, 8, 12, 16, 20, 24].map((n) => easy(`b${n}`, n, 330, 148));
    expect(T([base, ...steady, ...[46, 52, 58].map((n) => easy(`s${n}`, n, 372, 141))], 60)).toBe(v);
  });

  it('a worse mark counts in full up to 2 %, in part beyond it, and in full once confirmed', () => {
    expect(T([base, mark('m2', 30, 10, 2700 * 1.02)], 31)).toBeCloseTo(eq(10, 2700 * 1.02), 4);
    const part = T([base, mark('m2', 30, 10, 2700 * 1.06)], 31);
    expect(part).toBeCloseTo(eq(10, 2700 * 1.04), 4);
    expect(T([base, mark('m2', 30, 10, 2700 * 1.06), mark('m3', 44, 10, 2700 * 1.06)], 45)).toBeCloseTo(eq(10, 2700 * 1.06), 4);
  });

  it('a confirmed break costs 0.15 % a day beyond ten, 6 % at most; silence only widens the range', () => {
    const v = T([base], 5);
    const b = (to: number) => ({ confirmedInactivity: [{ from: day(5), to: day(to) }] });
    expect(T([base], 14, b(14))).toBeCloseTo(v, 6);
    expect(T([base], 34, b(34)) / v).toBeCloseTo(1.03, 6);
    expect(T([base], 89, b(89)) / v).toBeCloseTo(1.06, 6);
    expect(T([base], 34)).toBe(v);
    expect(at([base], 34).range!.slowS).toBeGreaterThan(at([base], 5).range!.slowS);
  });

  it('training can only improve it, and needs three runs that agree, over a week at least', () => {
    const v = T([base], 40);
    expect(T([base, hard('q1', 20, 10, 2500)], 40)).toBe(v);
    expect(T([base, hard('q1', 20, 10, 2500), hard('q2', 30, 10, 2540)], 40)).toBe(v);
    expect(T([base, hard('q1', 20, 10, 2500), hard('q2', 25, 10, 2520), hard('q3', 30, 10, 2540)], 40)).toBeCloseTo(eq(10, 2540), 1);
    expect(T([base, hard('q1', 26, 10, 2500), hard('q2', 28, 10, 2520), hard('q3', 30, 10, 2540)], 40)).toBe(v);
    expect(T([base, hard('q1', 20, 10, 2950), hard('q2', 30, 10, 2960)], 40)).toBe(v);
  });

  it('a stopped effort never sets the estimate, and the same run counts once', () => {
    expect(at([hard('x', 20, 4.8, 1120, { stoppedEarly: true })], 25).status).toBe('insufficient');
    const raws = [base, mark('m2', 30, 10, 2862), mark('copy', 30, 10, 2862, { source: 'intervals' })];
    expect(T(raws, 31)).toBeCloseTo(T(raws.slice(0, 2), 31), 6);
  });

  it('a real mark at the distance rules alone for 60 days', () => {
    const raws = [mark('hm', 0, 21.0975, 5700, { isOfficialRace: true }), mark('five', 20, 5, 1180)];
    expect(T(raws, 25)).toBe(5700);
    expect(formatDuration(T(raws, 80))).toBe('1:35:00'); // and nothing happens on day 61
  });

  it('PROPERTY a better mark never gives a worse prediction (seeded)', () => {
    const history = fc.array(fc.record({ gap: fc.integer({ min: 3, max: 40 }), km: fc.constantFrom(5, 8, 10, 15), f: fc.double({ min: 0.93, max: 1.12, noNaN: true }), max: fc.boolean() }), { minLength: 1, maxLength: 6 });
    fc.assert(
      fc.property(history, fc.nat(5), fc.double({ min: 0.9, max: 0.999, noNaN: true }), (h, i, better) => {
        const build = (scale: number) => {
          let n = 0;
          const raws = h.map((e, j) => {
            n += e.gap;
            const s = 2700 * Math.pow(e.km / 10, 1.07) * e.f * (j === i % h.length ? scale : 1);
            return e.max || j === i % h.length ? mark(`e${j}`, n, e.km, s) : hard(`e${j}`, n, e.km, s);
          });
          return T(raws, n + 1);
        };
        expect(build(better)).toBeLessThanOrEqual(build(1) * (1 + 1e-6));
      }),
      { seed: 20261213, numRuns: 1500 },
    );
  });

  it('PROPERTY without new evidence, the value is the same every day (seeded)', () => {
    fc.assert(
      fc.property(fc.array(fc.record({ n: fc.integer({ min: 0, max: 90 }), km: fc.constantFrom(5, 8, 10, 12), f: fc.double({ min: 0.93, max: 1.12, noNaN: true }), max: fc.boolean() }), { minLength: 1, maxLength: 7 }), (es) => {
        const raws = [mark('anchor', 90, 10, 2750), ...es.map((e, j) => (e.max ? mark : hard)(`e${j}`, e.n, e.km, 2700 * Math.pow(e.km / 10, 1.07) * e.f))];
        const v = T(raws, 91);
        for (const n of [100, 130, 160, 200, 209]) expect(T(raws, n)).toBeCloseTo(v, 6);
      }),
      { seed: 20261213, numRuns: 400 },
    );
  });
});

describe('a mark that gets old does not take the form away', () => {
  const run6 = (n: number) => easy(`e${n}`, n, 330, 146);
  const weekly = (to: number) => Array.from({ length: Math.floor(to / 5) }, (_, k) => run6(5 + k * 5));
  it('someone who keeps running keeps the estimate past day 120, with a wider range', () => {
    const raws = [mark('m1', 0, 10, 2700), ...weekly(200)];
    const before = at(raws, 120);
    for (const n of [121, 150, 200]) {
      expect(T(raws, n)).toBeCloseTo(before.expectedTimeS!, 6);
      expect(deriveFitnessProfile(classify(raws, day(n)), day(n)).thresholdPaceSPerKm).not.toBeNull();
      expect(at(raws, n).range!.slowS).toBeGreaterThanOrEqual(before.range!.slowS);
    }
  });
  it('once the mark is old, recent training counts as it does without one: it can only improve the value, and only on the day of a run', () => {
    const runs = [...weekly(125), hard('t1', 130, 10, 2700), hard('t2', 135, 10, 2730), hard('t3', 140, 10, 2760)];
    const slow = mark('m1', 0, 5, 1400);
    const alone = T(runs, 141);
    // As good as the slowest of the three that agree: a single one does not set it.
    expect(T([slow, ...runs], 141)).toBeCloseTo(eq(10, 2760), 1);
    expect(T([slow, ...runs.slice(0, -1)], 141)).toBeGreaterThan(eq(10, 2760) + 60);
    expect(T([slow, ...runs], 160)).toBeCloseTo(T([slow, ...runs], 141), 6);
    expect(T([mark('m1', 0, 5, 1200), ...runs], 141)).toBeLessThan(alone);
    // While it is recent the mark still rules: one quick run is not a race.
    expect(T([mark('m1', 100, 5, 1400), ...runs], 141)).toBeGreaterThan(alone);
  });
  it('after a long time without running it does end', () => {
    expect(at([mark('m1', 0, 10, 2700), ...weekly(40)], 170).status).toBe('insufficient');
  });
});
