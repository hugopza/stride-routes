import { describe, expect, it } from 'vitest';
import { addDays } from '../src/dates';
import { evaluateRecovery, testReadiness } from '../src/load';
import { assessSessions } from '../src/outcomes';
import { painBrake, pastPains, withoutPainSetAside } from '../src/past-pain';
import { generatePlan, planSeason } from '../src/training';
import type { CheckIn, LocalDate, PainReport } from '../src/types';
import { TODAY, loadFor, planInput } from './fixtures';

/* A pain that has passed: how long it slows the plan, and setting it aside. Synthetic data. */
const day = (n: number): LocalDate => addDays(TODAY, n);
const at = (n: number, h = 12) => `${day(n)}T${String(h).padStart(2, '0')}:00:00Z`;
const hurt = (n: number, p: Partial<PainReport> = { severity: 2 }, over: Partial<CheckIn> = {}): CheckIn => ({ date: day(n), at: at(n), pain: { location: 'turmell', ...p }, ...over });
const gone = (n: number, location = 'turmell'): CheckIn => ({ date: day(n), at: at(n), painResolved: [location] });
const mark = (n: number, ignored = true, location = 'turmell', h = 18): CheckIn => ({ date: day(n), at: at(n, h), painSetAside: { location, ignored } });
const brake = (checkIns: CheckIn[], ran: number[] = [], today = day(0)) => painBrake(checkIns, { runDates: ran.map(day) }, today, 3);
const FULL = 21;

describe('the brake after a pain is in proportion to it', () => {
  it('brief, mild, gone, and three runs on different days since: no brake left', () => {
    expect(brake([hurt(-8), gone(-6)], [-6, -4, -2])).toBeNull();
  });
  it('the same one before the three runs: until they are expected, not for a whole block', () => {
    const b = brake([hurt(-4), gone(-2)], [-2])!;
    expect(b.lastPain).toBe(day(-4));
    expect(b.until > day(0) && b.until < addDays(day(-4), FULL)).toBe(true);
    expect(brake([hurt(-4), gone(-2)], [-2, -2, -2])).not.toBeNull(); // the same day is one day
  });
  it('silence is not an answer', () => {
    expect(brake([hurt(-8)], [-6, -4, -2])?.until).toBe(addDays(day(-8), FULL));
  });
  it('severe, unknown level, limp or worsening: the cautious path, gone or not', () => {
    for (const p of [{ severity: 5 }, {}, { severity: null }, { severity: 2, altersGait: true }, { severity: 2, swelling: true }, { severity: 2, numbness: true }, { severity: 2, cannotBearWeight: true }, { severity: 2, risesDuringRun: true }, { severity: 2, worsening: true }, { severity: 2, persistent: true }])
      expect(brake([hurt(-8, p), gone(-6)], [-6, -4, -2])?.until, JSON.stringify(p)).toBe(addDays(day(-8), FULL));
  });
  it('mild but coming back, or lasting for days: the cautious path', () => {
    expect(brake([hurt(-24), gone(-22), hurt(-8), gone(-6)], [-6, -4, -2])?.until).toBe(addDays(day(-8), FULL));
    expect(brake([hurt(-12), hurt(-10), hurt(-8), gone(-6)], [-6, -4, -2])?.until).toBe(addDays(day(-8), FULL));
  });
  it('another site still open keeps its own brake', () => {
    expect(brake([hurt(-8), gone(-6), hurt(-5, { severity: 2, location: 'maluc' })], [-6, -4, -2])?.lastPain).toBe(day(-5));
  });
  it('the outline grows again as soon as the evidence is there', () => {
    const load = loadFor('intermediate');
    const peak = (checkIns: CheckIn[], runDates: LocalDate[]) => planSeason({ ...planInput({ goal: { raceDate: day(76), distanceM: 21097.5, targetTimeS: null }, checkIns }), load: { ...load, runDates } })!.peakWeeklyM;
    const runs = [-6, -4, -2].map(day);
    const clean = peak([], runs);
    expect(peak([hurt(-8), gone(-6)], runs)).toBe(clean);
    expect(peak([hurt(-8, { severity: 5 }), gone(-6)], runs)).toBeLessThan(clean);
  });
});

describe('a past discomfort can be set aside, and only then', () => {
  const state = (list: CheckIn[], today = day(0)) => pastPains(list, today).map((p) => p.state);
  const seen = (list: CheckIn[], today = day(0)) => withoutPainSetAside(list, today).filter((c) => c.pain).length;
  it('gone, mild and brief: it can; then it has no effect; undone, it counts again', () => {
    const past = [hurt(-8), gone(-6)];
    expect(state(past)).toEqual(['can']);
    expect(seen(past)).toBe(1);
    expect(state([...past, mark(-1)])).toEqual(['aside']);
    expect(seen([...past, mark(-1)])).toBe(0);
    expect(seen([...past, mark(-1), mark(-1, false, 'turmell', 19)])).toBe(1);
    expect(past[0]!.pain).toBeDefined(); // what is stored is not touched
  });
  it('still active, or never answered: it cannot, and a mark changes nothing', () => {
    expect(state([hurt(-3)])).toEqual(['active']);
    expect(seen([hurt(-3), mark(-1)])).toBe(1);
    expect(seen([hurt(-8), gone(-6), hurt(-2), mark(-1)])).toBe(2);
  });
  it('without a level it is asked for, never taken as mild', () => {
    expect(state([hurt(-8, {}), gone(-6)])).toEqual(['level']);
    expect(seen([hurt(-8, {}), gone(-6), mark(-1)])).toBe(1);
  });
  it('severe, limp, swelling, numbness, no weight, worsening, recurring, lasting or with an alarm symptom: it cannot', () => {
    const no = (list: CheckIn[], n = 1) => {
      expect(pastPains(list, day(0)).every((p) => p.state === 'no')).toBe(true);
      expect(seen([...list, mark(-1)])).toBe(n);
    };
    for (const p of [{ severity: 4 }, { severity: 2, altersGait: true }, { severity: 2, swelling: true }, { severity: 2, numbness: true }, { severity: 2, cannotBearWeight: true }, { severity: 2, worsening: true }]) no([hurt(-8, p), gone(-6)]);
    no([hurt(-24), gone(-22), hurt(-8), gone(-6)], 2);
    no([hurt(-12), hurt(-10), hurt(-8), gone(-6)], 3);
    no([hurt(-8, { severity: 2 }, { symptoms: ['dizziness'] }), gone(-6), { date: day(-5), at: at(-5), medicalClearance: true }]);
    no([hurt(-8), gone(-6), { date: day(-2), at: at(-2), symptoms: ['chest_pain'] }]);
  });
  it('the same site again counts from then on, and shows as a recurrence', () => {
    const list = [hurt(-8), gone(-6), mark(-5), hurt(-2), gone(-1)];
    expect(seen(list)).toBe(2);
    expect(brake(withoutPainSetAside(list, day(0)), [-6, -4, 0])?.until).toBe(addDays(day(-2), FULL));
    expect(seen([hurt(-8), gone(-6), mark(-5), hurt(-2, { severity: 2, location: 'maluc' })])).toBe(1); // another site is another pain
    // Told after the mark, about a day before it.
    expect(seen([hurt(-8), gone(-6), mark(-3), hurt(-5, { severity: 2 }, { at: at(-2) })])).toBe(2);
  });
  it('an older severe pain at the same site that was never checked: it cannot, and it keeps the pause', () => {
    const open = [hurt(-40, { severity: 7 }), hurt(-8), gone(-6), mark(-1)];
    expect(state(open)).toEqual(['active']);
    expect(evaluateRecovery(withoutPainSetAside(open, day(0)), day(0)).runningSuspended).toBe(true);
    // A newer severe pain somewhere else does not hide it.
    expect(state([...open.slice(0, 3), hurt(-5, { severity: 8, location: 'maluc' }), mark(-1)])[0]).toBe('active');
    // Checked and back to running long ago: the last one may be set aside, and only that one leaves.
    const ok = (n: number, c: Partial<CheckIn>): CheckIn => ({ date: day(n), at: at(n), ...c });
    const over = [hurt(-60, { severity: 7 }), ok(-57, { walkingPainFree: true }), ...[-55, -53, -51].map((n) => ok(n, { painFreeRun: true })), gone(-50), hurt(-8), gone(-6), mark(-1)];
    expect(state(over)).toEqual(['aside']);
    expect(seen(over)).toBe(1);
  });
  it('fever, heat and alarm symptoms in the same report stay', () => {
    const list = [hurt(-8, { severity: 2 }, { illnessSymptoms: ['fever'], heatSymptoms: true }), gone(-6), mark(-1)];
    expect(withoutPainSetAside(list, day(0))[0]).toMatchObject({ illnessSymptoms: ['fever'], heatSymptoms: true });
    expect(evaluateRecovery(withoutPainSetAside(list, day(0)), day(0)).hold.active).toBe(true);
  });
  it('a date before the mark does not know about it', () => {
    expect(withoutPainSetAside([hurt(-8), gone(-6), mark(-1)], day(-3)).filter((c) => c.pain)).toHaveLength(1);
  });
  it('plan, test gate and session results are those of a runner without it; the hard effort still spaces the test', () => {
    const list = withoutPainSetAside([hurt(-5), gone(-3), mark(-1)], day(0));
    const load = { ...loadFor('intermediate'), lastAllOutDate: day(-5), runDates: [-5, -3, -1].map(day) };
    const gate = testReadiness(load, list, day(1), day(0)).missing.map((m) => m.key);
    expect(gate).not.toContain('test_gate_pain');
    expect(gate).toContain('test_gate_all_out');
    const ids = (c: CheckIn[]) => generatePlan(planInput({ load, checkIns: c })).items.map((i) => [i.id, i.sessionType, i.distanceM]);
    expect(ids(list)).toEqual(ids([]));
    const key = generatePlan(planInput()).items.find((i) => i.isHard && i.sessionType !== 'long')!;
    const run = { id: 'a', sport: 'run', localDate: key.date, distanceM: 1000, stoppedEarly: true, rpe: { min: 9, max: 10 }, classification: { isHard: true } } as never;
    const judged = (c: CheckIn[]) => assessSessions({ items: [key], activities: [run], checkIns: c, asOf: addDays(key.date, 4) }).map((x) => x.status);
    const that = { date: key.date, at: `${key.date}T12:00:00Z`, pain: { location: 'turmell', severity: 2 } };
    const after = [that, { date: addDays(key.date, 2), painResolved: ['turmell'] }, { date: addDays(key.date, 3), at: `${addDays(key.date, 3)}T12:00:00Z`, painSetAside: { location: 'turmell', ignored: true } }];
    expect(judged([that])).toEqual(['paused_for_pain']);
    expect(assessSessions({ items: [key], activities: [run], checkIns: [], asOf: key.date }).map((x) => x.status)).toEqual(['cut_short']); // today's run counts today
    expect(judged(withoutPainSetAside(after, addDays(key.date, 4)))).toEqual([]); // neither a success nor a failure
  });
});
