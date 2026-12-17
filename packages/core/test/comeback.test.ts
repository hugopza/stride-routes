import { describe, expect, it } from 'vitest';
import { addDays, diffDays } from '../src/dates';
import { classifyActivities, dedupeActivities, normalizeActivities } from '../src/fitness';
import { computeLoad } from '../src/load';
import { generatePlan } from '../src/training';
import { planInput } from './fixtures';
import type { CheckIn, RawActivity } from '../src/types';
import { HM, START, everyDay, live, type LiveOptions, type Runner } from './live';

/** Weeks before the break: the same shape at three volumes. */
const shape = (km: number): Array<[number, number]> => (km >= 50 ? [[1, 0.32 * km], [3, 0.18 * km], [4, 0.18 * km], [6, 0.32 * km]] : [[1, 0.45 * km], [3, 0.275 * km], [6, 0.275 * km]]);
const back = (km: number, gap: number): Runner => ({
  weeks: 12,
  hist: Array.from({ length: 8 }, (_, w) => shape(km).map(([d, k]) => [w * 7 + d + gap - 1, k] as [number, number])).flat(),
  abil: km >= 50 ? 2500 : km >= 30 ? 2700 : 3000,
  goal: { distanceM: HM, timeS: null },
  runs: km >= 50 ? 4 : 3,
  gym: 2,
  long: 'sun',
  mins: everyDay(75, { sun: 150 }),
  gymDays: ['tue', 'fri'],
});
const season = (r: Runner, o: LiveOptions = {}) => {
  const s = live(r, o);
  const weeks = Array.from({ length: r.weeks }, (_, w) => s.done.filter((d) => Math.floor(diffDays(d.date, START) / 7) === w));
  const km = weeks.map((w) => w.reduce((a, d) => a + d.distanceM, 0) / 1000);
  const long = weeks.map((w) => Math.max(0, ...w.map((d) => d.distanceM)) / 1000);
  return { s, km, long, peak: Math.max(...km), longest: Math.max(...long), over: Math.max(...s.days.map((d) => d.over)), errors: s.days.flatMap((d) => d.errors) };
};
const GAPS = [10, 14, 18, 21, 28, 42];
const confirmed = (gap: number) => ({ inactivity: [{ from: addDays(START, -gap), to: addDays(START, -1) }] });

describe('HEUR-022 a runner who comes back and does every session makes progress', () => {
  for (const km of [15, 30, 50]) {
    for (const [name, opts] of [['nobody has answered about the gap', () => ({})], ['the break is confirmed', confirmed]] as const) {
      it(`${km} km a week before, ${name}`, () => {
        for (const gap of GAPS) {
          const x = season(back(km, gap), opts(gap));
          const at = `${gap} days off: ${x.km.map((k) => k.toFixed(0)).join(' ')}`;
          // Never stuck. The first week back may be the largest of its three, so it is not a step down either.
          const block = (i: number) => x.km.slice(i, i + 3).reduce((a, b) => a + b, 0);
          expect(block(3), at).toBeGreaterThan(Math.min(block(0), km * 3 * 0.6));
          // These runners have no mark. Since 0.6.0 the average of their threshold sessions gives them no paces,
          // so the key session stays by effort instead of growing at race pace; the long run still grows.
          expect(block(6), at).toBeGreaterThan(Math.min(block(0) * 1.28, km * 3 * 0.6));
          expect(block(6), at).toBeGreaterThan(Math.min(block(3) * 1.08, km * 3 * 0.6));
          // What 10 % steps can reach in a season from the starter week (9 km), or most of what there was.
          expect(x.peak, at).toBeGreaterThanOrEqual(Math.min(km * 0.9, 15.5));
          expect(x.longest, at).toBeGreaterThanOrEqual(Math.min(km * 0.35, 6));
          expect(x.errors, at).toEqual([]);
          expect(x.over, at).toBeLessThanOrEqual(50);
        }
      }, 120000);
    }
  }

  it('cycling or gym every day does not hide that there has been no running', () => {
    const load = (other: boolean) => {
      const raw: RawActivity[] = back(30, 21).hist.map(([ago, km], n) => ({ id: `r${n}`, source: 'demo', sport: 'run', start: `${addDays(START, -1 - ago)}T17:00:00Z`, distance: { value: km, unit: 'km' }, movingTime: km * 330, elapsedTime: km * 330, rpe: 4 }));
      if (other) for (let d = 1; d <= 20; d++) raw.push({ id: `b${d}`, source: 'demo', sport: d % 2 ? 'Ride' : 'WeightTraining', start: `${addDays(START, -d)}T17:00:00Z`, movingTime: 3600, elapsedTime: 3600, rpe: 4 });
      return computeLoad(classifyActivities(dedupeActivities(normalizeActivities(raw)).kept, { asOf: addDays(START, -1) }), addDays(START, -1));
    };
    expect(load(false).unknownGap).toBe(true);
    expect(load(true).unknownGap).toBe(true);
    const week = (other: boolean) => generatePlan(planInput({ startDate: START, load: load(other) })).items.filter((i) => i.kind === 'run' && i.date < addDays(START, 7));
    expect(week(true).some((i) => i.isHard)).toBe(false);
    expect(week(true).map((i) => i.distanceM)).toEqual(week(false).map((i) => i.distanceM));
  });

  it('building the plan again every week, or every day, does not take the progress away', () => {
    const novice: Runner = { ...back(15, 0), hist: [[2, 4], [5, 3], [9, 4], [12, 3], [16, 4], [19, 3], [23, 4], [26, 3]], abil: 3900 };
    for (const [name, r] of [['novice', novice], ['30 km, 21 days off', back(30, 21)], ['30 km, 22 days off, half of it in one run', { ...back(30, 0), weeks: 11, hist: Array.from({ length: 8 }, (_, w) => [[1, 14], [3, 8], [6, 8]].map(([d, k]) => [w * 7 + d! + 21, k] as [number, number])).flat() }], ['15 km, 25 days off', back(15, 25)], ['50 km, 28 days off', back(50, 28)]] as const) {
      const plain = season(r);
      for (const every of [7, 1]) {
        const x = season(r, { rebuild: (n) => n > 0 && n % every === 0 });
        const at = `${name}, every ${every}: ${x.km.map((k) => k.toFixed(0)).join(' ')} (plain ${plain.km.map((k) => k.toFixed(0)).join(' ')})`;
        // Every day is more than the app ever does (a rebuild follows a change of settings, race or form).
        expect(x.peak, at).toBeGreaterThanOrEqual(plain.peak * (every === 7 ? 0.75 : 0.55));
        if (every === 7) for (let w = 0; w < 9; w++) expect(x.km[w]!, `${at}, week ${w + 1}`).toBeGreaterThan(plain.km[0]! * 0.5);
        // No week without running before race week: a run due today is not put off to another day each morning.
        expect(Math.min(...x.km.slice(0, r.weeks - 1)), at).toBeGreaterThan(3);
        expect(x.errors, at).toEqual([]);
        expect(x.over, at).toBeLessThanOrEqual(50);
      }
    }
  }, 300000);

  // KNOWN LIMIT, not solved: with 23 or 24 days off (and, less, some days around them), the window the cap (HEUR-018) compares the second
  // week with holds only the first run back. Three kilometres allow 4.5, so one run a week is all that
  // fits. Comparing with the whole first week would lift the cap: that is the owner's decision.
  it.fails('30 km a week before, 24 days off', () => {
    expect(season(back(30, 24)).peak).toBeGreaterThanOrEqual(15.5);
  });

  it('one big week among small ones since the break is not the new level', () => {
    const asOf = addDays(START, -1);
    const runs = ([[0, 2], [5, 2], [10, 4], [15, 8], [17, 8], [19, 8], [24, 5], [40, 8], [43, 8]] as const).map(([ago, km], i) => ({ id: `r${i}`, source: 'demo', sport: 'run', start: `${addDays(asOf, -ago)}T17:00:00Z`, distance: { value: km, unit: 'km' }, movingTime: km * 340, elapsedTime: km * 340 }) as RawActivity);
    const load = computeLoad(classifyActivities(dedupeActivities(normalizeActivities(runs)).kept, { asOf }), asOf);
    expect(load.comeback!.sinceWeeklyM).toBeLessThanOrEqual(12000);
  });

  it('building the plan again during the taper leaves runs in both of its weeks', () => {
    for (const km of [15, 30, 50]) {
      for (const day of [70, 73, 77, 80]) {
        const x = season(back(km, 0), { rebuild: (n) => n === day });
        const runs = (w: number) => x.s.done.filter((d) => Math.floor(diffDays(d.date, START) / 7) === w).length;
        const at = `${km} km, built again on day ${day}: ${x.km.map((k) => k.toFixed(0)).join(' ')}`;
        expect(runs(10), at).toBeGreaterThanOrEqual(2);
        expect(runs(11), at).toBeGreaterThanOrEqual(1);
        expect(x.km[10]!, at).toBeLessThanOrEqual(Math.max(...x.km.slice(8, 10)));
        expect(x.km[11]!, at).toBeLessThanOrEqual(x.peak * 0.62);
        expect(x.over, at).toBeLessThanOrEqual(50);
      }
    }
  }, 120000);

  it('after a severe pain the return stays slower than after a holiday', () => {
    const hurt = (n: number, date: string) =>
      (n === 0
        ? [{ date: addDays(START, -21), pain: { location: 'genoll', severity: 6 } }, { date: addDays(START, -3), walkingPainFree: true }]
        : n <= 14
          ? [{ date, painFreeRun: true, ...(n === 14 ? { painResolved: ['genoll'] } : {}) }]
          : []) as CheckIn[];
    for (const km of [30, 50]) {
      const holiday = season(back(km, 21), confirmed(21));
      const x = season(back(km, 21), { ...confirmed(21), checkIns: hurt });
      const at = `${km}: ${x.km.map((k) => k.toFixed(0)).join(' ')} (holiday ${holiday.km.map((k) => k.toFixed(0)).join(' ')})`;
      expect(x.errors, at).toEqual([]);
      const total = (ks: number[]) => ks.slice(0, 10).reduce((a, b) => a + b, 0);
      expect(total(x.km), at).toBeLessThan(total(holiday.km));
      expect(x.km[0]!, at).toBeLessThanOrEqual(holiday.km[0]! + 0.1);
      expect(x.peak, at).toBeGreaterThan(x.km[0]! * 1.2);
    }
  }, 120000);
});
