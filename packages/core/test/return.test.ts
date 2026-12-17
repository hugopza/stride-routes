import { describe, expect, it } from 'vitest';
import { addDays, diffDays } from '../src/dates';
import { fitRolling } from '../src/rolling';
import { regainToM } from '../src/training';
import { DEFAULT_RULES } from '../src/rules';
import { buildRunSession } from '../src/library';
import { replan } from '../src/versions';
import type { LoadSummary, PlanItem, PlanVersion } from '../src/types';
import { computeLoad } from '../src/load';
import { CREATED_AT, TODAY, classify, planInput, run } from './fixtures';
import { HM, START, everyDay, live, type LiveOptions, type Runner } from './live';

/** Fictional runner with eight even weeks before day 0, or before a break of `gap` days. */
const shape = (km: number): Array<[number, number]> => (km >= 50 ? [[1, 0.32 * km], [3, 0.18 * km], [4, 0.18 * km], [6, 0.32 * km]] : [[1, 0.45 * km], [3, 0.275 * km], [6, 0.275 * km]]);
const runner = (km: number, long: 'fri' | 'sun' = 'fri', gap = 0): Runner => ({
  weeks: 12,
  hist: Array.from({ length: 8 }, (_, w) => shape(km).map(([d, k]) => [w * 7 + d + Math.max(0, gap - 1), k] as [number, number])).flat(),
  abil: km >= 50 ? 2500 : km >= 30 ? 2700 : 3000,
  goal: { distanceM: HM, timeS: null },
  runs: km >= 50 ? 4 : 3,
  gym: 2,
  long,
  mins: everyDay(75, { [long]: 150 }),
  gymDays: long === 'fri' ? ['tue', 'thu', 'sat'] : ['tue', 'fri'],
});
const day = (d: string) => diffDays(d, START);
const season = (r: Runner, o: LiveOptions = {}) => {
  const s = live(r, { app: true, ...o });
  const weeks = Array.from({ length: r.weeks }, (_, w) => s.done.filter((d) => Math.floor(day(d.date) / 7) === w));
  const km = weeks.map((w) => w.reduce((a, d) => a + d.distanceM, 0) / 1000);
  const long = weeks.map((w) => Math.max(0, ...w.map((d) => d.distanceM)) / 1000);
  return { s, km, long, peak: Math.max(...km), over: Math.max(...s.days.map((d) => d.over)), errors: s.days.flatMap((d) => d.errors), at: km.map((k, i) => `${k.toFixed(0)}/${long[i]!.toFixed(0)}`).join(' ') };
};
/** `ill` days with fever from day `n0`, and nothing run until `off` days have gone by. */
const fever = (n0: number, ill: number, off = ill): LiveOptions => ({
  checkIns: (n, date) => (n >= n0 && n < n0 + ill ? [{ date, illnessSymptoms: ['fever'] }] : n === n0 + ill ? [{ date, symptomFree: true }] : []),
  skip: (i) => day(i.date) >= n0 && day(i.date) < n0 + off,
});
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const EARLY = 16;
const LATE = 44;

/** A run as the plan holds it, and the load of somebody who ran only on the days given (metres). */
const easy = (n: number, m: number, minutes = 60): PlanItem => {
  const spec = buildRunSession('easy', { paces: {}, easyPaceSPerKm: 360, targetDistanceM: m, minMinutes: 10 })!;
  return { id: `e${n}`, date: addDays(TODAY, n), kind: 'run', sessionType: 'easy', title: 'Rodatge', phase: 'base', intensity: 'easy', isHard: false, legsLoad: 'none', durationMin: Math.min(minutes, spec.estDurationMin), distanceM: m, window: null, run: spec, strength: null, locked: false, reasons: [] } as unknown as PlanItem;
};
const ran = (days: Record<number, number>): LoadSummary => {
  const runByDate = Object.fromEntries(Object.entries(days).map(([n, m]) => [addDays(TODAY, Number(n)), m]));
  return { ...planInput().load, runByDate, runDates: Object.keys(runByDate).sort(), longestRun30d: null } as LoadSummary;
};

describe('HEUR-022 the return after an illness', () => {
  it('only the answer that ends the stop counts, and the runs after it', () => {
    const on = (n: number) => addDays(TODAY, n);
    const load = { ...ran({ [-7]: 8000, 2: 3000, 4: 3000, 6: 3000, 8: 3000, 10: 3000, 12: 3000 }), comeback: { lastBefore: on(-7), firstAfter: on(2), beforeWeeklyM: 30000, beforeLongM: 12000, sinceWeeklyM: 9000 } } as unknown as LoadSummary;
    const ill = { date: on(0), at: `${on(0)}T22:50:00Z`, illnessSymptoms: ['fever' as const] };
    const tenMinutesLater = { date: on(1), at: `${on(0)}T23:10:00Z`, symptomFree: true };
    const wellLater = { date: on(7), at: `${on(7)}T08:00:00Z`, symptomFree: true };
    const at = (n: number, checkIns: object[]) => regainToM({ load: { ...load, runDates: load.runDates.filter((d) => d < on(n)) }, checkIns: checkIns as never, startDate: on(n) }, DEFAULT_RULES);
    expect(at(11, [ill, tenMinutesLater])).toBeNull();
    expect(at(11, [ill, tenMinutesLater, wellLater])).toBeNull();
    expect(at(14, [ill, tenMinutesLater, wellLater])).not.toBeNull();
    // A run of that same day counts only when it is known to come after the answer.
    const sameDay = { ...load, runDates: [on(7), on(9), on(11)] };
    const start = (hour: string) => regainToM({ load: { ...sameDay, runStarts: { [on(7)]: [`${on(7)}T${hour}:00:00Z`] } }, checkIns: [ill, wellLater] as never, startDate: on(14) }, DEFAULT_RULES);
    expect(start('06')).toBeNull();
    expect(start('18')).not.toBeNull();
    // Two answers on that day, and only the second one came late enough to count.
    const ill2 = { date: on(6), at: `${on(6)}T18:00:00Z`, illnessSymptoms: ['fever' as const] };
    const early = { date: on(7), at: `${on(7)}T08:00:00Z`, symptomFree: true };
    const late = { date: on(7), at: `${on(7)}T19:00:00Z`, symptomFree: true };
    const noon = (answers: object[]) => regainToM({ load: { ...sameDay, runStarts: { [on(7)]: [`${on(7)}T12:00:00Z`] } }, checkIns: [ill2, ...answers] as never, startDate: on(14) }, DEFAULT_RULES);
    expect(noon([early, late])).toBeNull();
  });
  for (const km of [15, 30, 50]) {
    it(`${km} km a week: a fever of 2, 4 or 7 days, early and late, costs weeks and not the season`, () => {
      const healthy = season(runner(km));
      for (const n0 of [EARLY, LATE]) {
        for (const ill of [2, 4, 7]) {
          const x = season(runner(km), fever(n0, ill));
          const at = `${ill} days from day ${n0}: ${x.at}`;
          expect(x.errors, at).toEqual([]);
          expect(x.over, at).toBeLessThanOrEqual(50);
          // Nothing while ill, nothing hard in the three days after it.
          const after = x.s.done.filter((d) => day(d.date) >= n0 && day(d.date) < n0 + ill + 3);
          expect(after.filter((d) => day(d.date) < n0 + ill), at).toEqual([]);
          expect(after.some((d) => d.item.isHard), at).toBe(false);
          // The weeks after the first one back, against the same weeks without the fever.
          const from = Math.floor((n0 + ill) / 7) + 2;
          expect(sum(x.km.slice(from, 10)), at).toBeGreaterThan(sum(healthy.km.slice(from, 10)) * 0.7);
          expect(Math.max(...x.long.slice(from)), at).toBeGreaterThan(Math.max(...healthy.long.slice(from)) * 0.75);
        }
      }
    }, 240000);
  }

  it('the first two weeks back grow again once the illness is over', () => {
    for (const [km, n0, least] of [[30, EARLY, 35], [30, LATE, 37], [50, EARLY, 67], [50, LATE, 67]] as const) {
      const x = season(runner(km), fever(n0, 3, 6));
      const w = Math.floor((n0 + 6) / 7) + 1;
      expect(x.km[w - 1]! + x.km[w]!, `${km} from day ${n0}: ${x.at}`).toBeGreaterThan(least);
      expect(x.errors).toEqual([]);
    }
  }, 120000);

  it('it waits for the answer, for a week and for three runs', () => {
    const r = runner(30);
    const n0 = EARLY;
    const plain = season(r, fever(n0, 3, 6));
    // Not said to be well until later: nothing is run and nothing is given back before.
    const quiet = season(r, { ...fever(n0, 3, 6), checkIns: (n, date) => (n >= n0 && n < n0 + 3 ? [{ date, illnessSymptoms: ['fever'] }] : n === n0 + 8 ? [{ date, symptomFree: true }] : []) });
    expect(quiet.s.done.some((d) => day(d.date) >= n0 && day(d.date) < n0 + 8)).toBe(false);
    expect(sum(quiet.km.slice(0, 5)), `${quiet.at} / ${plain.at}`).toBeLessThan(sum(plain.km.slice(0, 5)));
    // A relapse in the first week back starts everything again.
    const again = season(r, { ...fever(n0, 3, 6), checkIns: (n, date) => ((n >= n0 && n < n0 + 3) || n === n0 + 10 ? [{ date, illnessSymptoms: ['fever'] }] : n === n0 + 3 || n === n0 + 12 ? [{ date, symptomFree: true }] : []) });
    expect(again.s.done.some((d) => day(d.date) >= n0 + 10 && day(d.date) < n0 + 12)).toBe(false);
    expect(sum(again.km.slice(3, 6)), `${again.at} / ${plain.at}`).toBeLessThan(sum(plain.km.slice(3, 6)));
  }, 120000);
});

describe('HEUR-018 a very small week that is split', () => {
  it('no run takes longer than the time it had', () => {
    const items = [easy(1, 3200, 15), easy(3, 3200, 15)];
    const out = fitRolling(items, { load: ran({ [-6]: 3200 }), past: [], today: TODAY, end: addDays(TODAY, 13), weeklyM: 3200, ctx: { paces: {}, easyPaceSPerKm: 360, rules: DEFAULT_RULES } });
    expect(out.length).toBeGreaterThan(0);
    for (const i of out) expect(i.durationMin, i.id).toBeLessThanOrEqual(15);
  });
  it('a very short first run stays when the next one cannot be done', () => {
    const base = planInput();
    const before = [61, 58, 54, 51, 47, 44, 40].map((ago, k) => run(addDays(TODAY, -ago), 5, '30:00', { id: `b${k}` }));
    const load = computeLoad(classify(before, addDays(TODAY, -1)), addDays(TODAY, -1));
    const previous = { id: 'p', parentId: null, startDate: TODAY, endDate: addDays(TODAY, 13), items: [easy(1, 2100), easy(4, 4000)], summary: { notes: [], weeks: [], weeklyPlannedM: [], runDaysPerWeek: 3 }, events: [], engineVersion: '0.5.1', rulesVersion: '0.5.1' } as unknown as PlanVersion;
    const closed = addDays(TODAY, 4);
    const shut = { type: 'availability_change' as const, date: closed, availability: { available: false, windows: [], maxMinutes: 0, gym: false } };
    const first = (events: unknown[]) => replan({ previous, events: events as never, today: TODAY, createdAt: CREATED_AT, input: { ...base, load, startDate: TODAY } }).version.items.filter((i) => i.kind === 'run' && i.date <= closed).map((i) => i.id);
    expect(first([])).not.toContain('e1');
    expect(first([shut])).toContain('e1');
  });
});

describe('HEUR-022 breaks, with no jump from one length to the next', () => {
  it('the plan made again after the easy week never takes running away', () => {
    for (const [km, least] of [[15, 55], [30, 80], [50, 130]] as const) {
      const x = season(runner(km), { skip: (i) => day(i.date) >= LATE && day(i.date) < LATE + 8 });
      expect(sum(x.km.slice(8)), `${km}: ${x.at}`).toBeGreaterThan(least);
    }
  }, 120000);

  for (const km of [15, 30, 50]) {
    it(`${km} km a week: 21 to 25 days off never leave the runner at 3 km a week`, () => {
      const all = [21, 22, 23, 24, 25].map((gap) => ({ gap, ...season(runner(km, 'sun', gap)) }));
      for (const x of all) {
        const at = `${x.gap} days off: ${x.at}`;
        expect(x.errors, at).toEqual([]);
        expect(x.over, at).toBeLessThanOrEqual(50);
        expect(x.peak, at).toBeGreaterThan(11);
        expect(sum(x.km.slice(6, 9)), at).toBeGreaterThan(sum(x.km.slice(1, 4)) * 1.2);
        expect(Math.min(...x.s.done.map((d) => d.distanceM)), at).toBeGreaterThanOrEqual(2000);
      }
      for (let i = 1; i < all.length; i++) expect(Math.min(all[i]!.peak, all[i - 1]!.peak) / Math.max(all[i]!.peak, all[i - 1]!.peak), `${all[i - 1]!.at} | ${all[i]!.at}`).toBeGreaterThan(0.5);
    }, 240000);
  }

  for (const km of [15, 30, 50]) {
    it(`${km} km a week: 10 to 42 days off in the season, early and late`, () => {
      const byGap: Array<{ gap: number; total: number; at: string }> = [];
      for (const n0 of [14, 35]) {
        for (const gap of [10, 14, 18, 21, 22, 23, 24, 25, 28, 42]) {
          const x = season(runner(km, 'sun'), { skip: (i) => day(i.date) >= n0 && day(i.date) < n0 + gap });
          const at = `${gap} days off from day ${n0}: ${x.at}`;
          expect(x.errors, at).toEqual([]);
          expect(x.over, at).toBeLessThanOrEqual(50);
          const back = Math.ceil((n0 + gap) / 7);
          const weeks = x.km.slice(back, 10);
          // Never stuck at one short run a week, and never an empty week once back.
          if (weeks.length > 0) expect(Math.min(...weeks), at).toBeGreaterThan(2);
          if (weeks.length >= 4) expect(sum(weeks.slice(2, 4)), at).toBeGreaterThan(10.5);
          if (n0 === 14) byGap.push({ gap, total: sum(weeks), at });
        }
      }
      // One more day off never costs half of what comes after it.
      for (let i = 1; i < byGap.length; i++) if (byGap[i]!.gap - byGap[i - 1]!.gap === 1) expect(byGap[i]!.total / byGap[i - 1]!.total, `${byGap[i - 1]!.at} | ${byGap[i]!.at}`).toBeGreaterThan(0.5);
    }, 400000);
  }
});
