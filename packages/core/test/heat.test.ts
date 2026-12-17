import { describe, expect, it } from 'vitest';
import { addDays, localDateTimeToInstant } from '../src/dates';
import { computeLoad, evaluateRecovery } from '../src/load';
import { generatePlan } from '../src/training';
import { replan } from '../src/versions';
import { validatePlan } from '../src/validator';
import type { CheckIn, LocalDate, PlanItem } from '../src/types';
import { CREATED_AT, TODAY, classify, planInput } from './fixtures';

/* SAFE-008 Branch H: the pause after heat symptoms waits for two answers. Synthetic data. */
const day = (n: number): LocalDate => addDays(TODAY, n);
const at = (n: number, hour: number) => `${day(n)}T${String(hour).padStart(2, '0')}:00:00Z`;
const hot: CheckIn = { date: day(0), at: at(0, 12), heatSymptoms: true };
const says = (n: number, heatReturn: CheckIn['heatReturn'], hour = 8): CheckIn => ({ date: day(n), at: at(n, hour), heatReturn });
const both = { symptomFree: true, conditionsOk: true };
const on = (n: number, checkIns: CheckIn[], ran: number[] = []) => evaluateRecovery([hot, ...checkIns], day(n), undefined, { runDates: ran.map(day) });
const held = (n: number, checkIns: CheckIn[] = [], ran: number[] = []) => on(n, checkIns, ran).hold;

describe('SAFE-008 the pause after heat symptoms waits for the runner', () => {
  it('silence never ends it', () => {
    for (const n of [0, 1, 2, 10, 90]) expect(held(n)).toMatchObject({ active: true, kind: 'heat' });
  });
  it('one answer, a no or an unknown keeps it', () => {
    expect(held(1, [says(1, { symptomFree: true })]).active).toBe(true);
    expect(held(1, [says(1, { conditionsOk: true })]).active).toBe(true);
    expect(held(1, [says(1, { symptomFree: true, conditionsOk: false })]).active).toBe(true);
    expect(held(1, [says(1, { symptomFree: false, conditionsOk: true })]).active).toBe(true);
    expect(held(1, [says(1, { symptomFree: null, conditionsOk: true })]).active).toBe(true);
    expect(held(1, [says(1, { symptomFree: true, conditionsOk: null })]).active).toBe(true);
  });
  it('both, from the day after on: that day is easy and short, and the race still waits', () => {
    expect(held(0, [says(0, both, 20)]).active).toBe(true); // no return on the same day
    const r = on(1, [says(1, both)]);
    expect(r.hold.active).toBe(false);
    expect(r).toMatchObject({ noHardUntil: day(1), raceHoldUntil: day(1), limitsUntil: day(1) });
    expect(r.durationFactor).toBeLessThan(1);
  });
  it('the conditions count for their day only; how the runner is holds until told otherwise', () => {
    expect(held(2, [says(1, both)]).active).toBe(true);
    expect(held(2, [says(1, both), says(2, { conditionsOk: true })]).active).toBe(false);
    expect(held(2, [says(1, both), says(2, { symptomFree: false }), says(2, { conditionsOk: true }, 9)]).active).toBe(true);
  });
  it('the last answer of the day is the one that counts', () => {
    expect(held(1, [says(1, both, 8), says(1, { conditionsOk: false }, 17)]).active).toBe(true);
    expect(held(1, [says(1, both, 19), says(1, { conditionsOk: false }, 12)]).active).toBe(false);
  });
  it('an easy run on a confirmed day ends it; a run nobody confirmed does not', () => {
    expect(on(2, [says(1, both)], [1]).status).toBe('ok');
    expect(on(30, [says(1, both)], [1]).status).toBe('ok');
    expect(held(2, [], [1]).active).toBe(true);
    expect(held(2, [says(1, { symptomFree: true, conditionsOk: false })], [1]).active).toBe(true);
  });
  it('symptoms again start it again', () => {
    expect(held(2, [says(1, both), { date: day(1), at: at(1, 19), heatSymptoms: true }], [1]).active).toBe(true);
  });
  it('confusion, fainting or collapse stay a medical stop, and a clearance does not answer for the heat', () => {
    for (const s of ['confusion', 'fainting', 'collapse'] as const) {
      const bad: CheckIn = { date: day(0), at: at(0, 12), symptoms: [s] };
      expect(held(1, [bad, says(1, both)], [1])).toMatchObject({ active: true, kind: 'red_flag' });
      const cleared: CheckIn = { date: day(3), at: at(3, 10), medicalClearance: true };
      expect(held(3, [bad, cleared])).toMatchObject({ active: true, kind: 'heat' });
      expect(held(3, [bad, cleared, says(3, both)]).active).toBe(false);
    }
  });
  it('an unknown after a yes is an unknown; an answer left out changes nothing', () => {
    const yes = says(1, both, 8);
    expect(held(1, [yes, says(1, { conditionsOk: null }, 10)]).active).toBe(true);
    expect(held(1, [yes, says(1, { symptomFree: null }, 10)]).active).toBe(true);
    expect(held(1, [yes, says(1, { symptomFree: true }, 10)]).active).toBe(false);
  });
  it('a run before the answers is not the first one back', () => {
    const after = (hours: number[], answers = [says(1, both, 17)]) => evaluateRecovery([hot, ...answers], day(2), undefined, { runDates: [day(1)], runStarts: { [day(1)]: hours.map((h) => at(1, h)) } }).hold;
    expect(after([7])).toMatchObject({ active: true, kind: 'heat' });
    expect(after([18]).active).toBe(false);
    // One good run is enough, whatever is answered or run after it.
    expect(after([8, 19], [says(1, both, 7), says(1, { conditionsOk: null }, 12)]).active).toBe(false);
  });
  it('a run written down without its hour has no start: the day is enough', () => {
    const load = (start: string) => computeLoad(classify([{ id: 'a', source: 'demo', sport: 'run', start, distance: { value: 5, unit: 'km' }, movingTime: 1800 }], day(1)), day(1));
    expect(load(day(1)).runStarts).toEqual({});
    expect(load(at(1, 7)).runStarts).toEqual({ [day(1)]: [new Date(at(1, 7)).toISOString()] });
  });
  it('a run started at noon has its hour: before the answers it does not close the pause', () => {
    const noon = localDateTimeToInstant(day(1), 12 * 60, 'Europe/Madrid');
    const load = computeLoad(classify([{ id: 'a', source: 'demo', sport: 'run', start: noon, distance: { value: 5, unit: 'km' }, movingTime: 1800 }], day(2)), day(2));
    expect(load.runStarts).toEqual({ [day(1)]: [noon] });
    expect(evaluateRecovery([hot, says(1, both, 17)], day(2), undefined, { runDates: load.runDates, runStarts: load.runStarts }).hold.active).toBe(true);
  });
  it('what is missing is said', () => {
    const why = (n: number, c: CheckIn[]) => on(n, c).reasons.find((r) => r.key === 'heat.exhaustion')?.params;
    expect(why(1, [])).toMatchObject({ date: day(0), symptomFree: null, conditionsOk: null });
    expect(why(1, [says(1, { symptomFree: true, conditionsOk: false })])).toMatchObject({ symptomFree: true, conditionsOk: false });
    expect(why(2, [says(1, both)])).toMatchObject({ symptomFree: true, conditionsOk: null });
  });

  it('plan: everything is paused, locked sessions too; the first day back is easy and short', () => {
    const base = planInput();
    const plan = generatePlan(base);
    const first = plan.items.find((i) => i.kind === 'run' && i.isHard && i.date > day(0)) as PlanItem;
    const v1 = { ...plan, items: plan.items.map((i) => (i.id === first.id ? { ...i, locked: true } : i)) };
    const go = (checkIns: CheckIn[], today: LocalDate, load = base.load) => replan({ previous: v1, events: [], today, createdAt: CREATED_AT, input: { ...base, load, checkIns: [hot, ...checkIns] } });
    const a = go([], day(0));
    expect(a.version.items.filter((i) => i.kind !== 'rest' && i.blockedBySafety !== true)).toEqual([]);
    expect(validatePlan(a.version, a.validationContext).errors).toEqual([]);
    const answers: CheckIn = { date: first.date, at: `${first.date}T08:00:00Z`, heatReturn: both };
    const b = go([answers], first.date);
    // Locked and hard: still paused on the day back. Later sessions are there again.
    expect(b.version.items.find((i) => i.id === first.id)?.blockedBySafety).toBe(true);
    expect(b.version.items.filter((i) => i.kind === 'run' && i.date > first.date && i.blockedBySafety !== true).length).toBeGreaterThan(0);
    expect(validatePlan(b.version, b.validationContext).errors).toEqual([]);
    const free = replan({ previous: plan, events: [], today: first.date, createdAt: CREATED_AT, input: { ...base, checkIns: [hot, answers] } }).version.items.find((i) => i.date === first.date && i.kind === 'run');
    expect(free?.isHard ?? false).toBe(false);
    if (free) expect(free.durationMin).toBeLessThan(first.durationMin);
  });
});
