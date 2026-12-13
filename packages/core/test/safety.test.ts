import { describe, expect, it } from 'vitest';
import { computeLoad, evaluateRecovery, openPainEpisodes, testReadiness } from '../src/load';
import { generatePlan } from '../src/training';
import { recountWeeks, replan } from '../src/versions';
import { validatePlan } from '../src/validator';
import { addDays, diffDays, weekdayOf } from '../src/dates';
import type { CheckIn, PlanInput, PlanItem, PlanVersion, RawActivity } from '../src/types';
import { CREATED_AT, TODAY, classify, loadFor, planInput, run, strength, syntheticHistory } from './fixtures';

/* Rules 0.4.0, safety set. Synthetic data only. */
const day = (n: number) => addDays(TODAY, n);
const ci = (n: number, extra: Partial<CheckIn>): CheckIn => ({ date: day(n), ...extra });
const at = (n: number, hour: number) => `${day(n)}T${String(hour).padStart(2, '0')}:00:00Z`;
const mild = (n: number, extra: Partial<NonNullable<CheckIn['pain']>> = {}): CheckIn => ci(n, { pain: { location: 'genoll', severity: 2, ...extra } });
const strong = (n: number): CheckIn => ci(n, { pain: { location: 'genoll', severity: 5 } });
const gone = (n: number): CheckIn => ci(n, { painResolved: ['genoll'] });
const runs = (p: PlanVersion) => p.items.filter((i) => i.kind === 'run');
const RACE = (n: number) => ({ raceDate: day(n), distanceM: 21097.5, targetTimeS: 5400, name: 'Mitja sintètica' });

describe('SAFE-001 a medical clearance only lifts what was reported before it', () => {
  const pain = (hour: number | null): CheckIn => ci(0, { symptoms: ['chest_pain'], ...(hour === null ? {} : { at: at(0, hour) }) });
  const ok = (hour: number | null, n = 0): CheckIn => ci(n, { medicalClearance: true, ...(hour === null ? {} : { at: at(n, hour) }) });
  const held = (list: CheckIn[], n = 0) => evaluateRecovery(list, day(n)).hold.active;

  it('clearance at 8 and chest pain at 10: stopped', () => {
    expect(held([ok(8), pain(10)])).toBe(true);
    expect(held([pain(10), ok(8)])).toBe(true);
    expect(runs(generatePlan(planInput({ checkIns: [ok(8), pain(10)] }))).filter((i) => !i.blockedBySafety)).toEqual([]);
  });
  it('chest pain and then clearance: free', () => expect(held([pain(8), ok(10)])).toBe(false));
  it('same day without a known order: stopped', () => {
    expect(held([pain(null), ok(null)])).toBe(true);
    expect(held([pain(8), ok(null)])).toBe(true);
    expect(held([pain(null), ok(10)])).toBe(true);
    expect(held([pain(9), ok(9)])).toBe(true);
    expect(held([ci(0, { symptoms: ['chest_pain'], medicalClearance: true })])).toBe(true);
  });
  it('a clearance of a later day lifts it, with or without the time', () => {
    expect(held([pain(10), ok(null, 1)], 1)).toBe(false);
    expect(held([pain(10), ok(7, 1)], 1)).toBe(false);
  });
  it('a symptom told after the clearance about an earlier day still stops', () => {
    expect(held([ci(-1, { symptoms: ['chest_pain'], at: at(0, 12) }), ok(8)])).toBe(true);
  });
});

describe('SAFE-001 / SAFE-008 a stop suspends the race and the locked sessions', () => {
  const heat = ci(0, { heatSymptoms: true });

  it('race the day after pain 4/10: suspended, kept, and back when the stop ends', () => {
    const input = planInput({ goal: RACE(1), checkIns: [ci(0, { pain: { location: 'genoll', severity: 4 } })] });
    const p = generatePlan(input);
    expect(p.items.find((i) => i.kind === 'race')).toMatchObject({ date: day(1), blockedBySafety: true });
    const v = validatePlan(p, { ...input });
    expect(v.errors).toEqual([]);
    expect(v.blockedBySafety).toContain(`${day(1)}:race`);
    // A plan that keeps the race as recommended is not accepted.
    const forced = { ...p, items: p.items.map((i) => (i.kind === 'race' ? { ...i, blockedBySafety: undefined } : i)) };
    expect(validatePlan(forced, { ...input }).ok).toBe(false);
  });

  it('race on the day of heat symptoms: suspended', () => {
    const input = planInput({ goal: RACE(0), checkIns: [heat] });
    const p = generatePlan(input);
    expect(p.items.find((i) => i.kind === 'race')?.blockedBySafety).toBe(true);
    expect(validatePlan(p, { ...input }).errors).toEqual([]);
  });

  it('replan: a race and a locked run are suspended, then released unchanged', () => {
    const base = planInput({ goal: RACE(8) });
    const p = generatePlan(base);
    const target = runs(p).find((i) => i.date > TODAY) as PlanItem;
    const v1: PlanVersion = { ...p, items: p.items.map((i) => (i.id === target.id ? { ...i, locked: true } : i)) };
    const stop: CheckIn = ci(0, { pain: { location: 'genoll', severity: 6 } });
    const go = (previous: PlanVersion, checkIns: CheckIn[], n: number) =>
      replan({ previous, events: [], today: day(n), createdAt: CREATED_AT, input: { ...base, checkIns } });
    const a = go(v1, [stop], 0);
    expect(a.version.items.find((i) => i.kind === 'race')?.blockedBySafety).toBe(true);
    expect(a.version.items.find((i) => i.id === target.id)).toMatchObject({ locked: true, blockedBySafety: true });
    expect(a.diff.changes.some((c) => c.itemId === `${day(8)}:race` && c.fields.includes('blockedBySafety'))).toBe(true);
    expect(validatePlan(a.version, a.validationContext).errors).toEqual([]);
    const clean = [0, 1, 2].map((n) => ci(2 + n, { walkingPainFree: true, painFreeRun: true, painResolved: ['genoll'] }));
    // Walking without pain is not enough for a race (0.5.0): the three runs of the return are.
    expect(go({ ...a.version, startDate: TODAY }, [stop, ...clean], 4).version.items.find((i) => i.kind === 'race')?.blockedBySafety).toBe(true);
    base.load = { ...base.load, runDates: [...base.load.runDates, ...clean.map((c) => c.date)] };
    const b = go({ ...a.version, startDate: TODAY }, [stop, ...clean], 4);
    expect(b.version.items.find((i) => i.kind === 'race')?.blockedBySafety).toBeUndefined();
  });

  it('heat: every session is suspended, the locked ones too; after the answers only a hard one of that day stays so', () => {
    const base = planInput();
    const p = generatePlan(base);
    const first = p.items.find((i) => i.kind === 'run' || i.kind === 'strength') as PlanItem;
    const today = first.date;
    const v1 = { ...p, items: p.items.map((i) => (i.kind === 'rest' || i.kind === 'race' ? i : { ...i, locked: true })) };
    const r = replan({ previous: v1, events: [], today, createdAt: CREATED_AT, input: { ...base, checkIns: [{ date: today, heatSymptoms: true }] } });
    expect(r.version.items.filter((i) => i.date === today && i.kind !== 'rest').every((i) => i.blockedBySafety === true)).toBe(true);
    expect(r.version.items.filter((i) => i.date > today && i.kind !== 'rest').every((i) => i.blockedBySafety === true)).toBe(true);
    const next = addDays(today, 1);
    const answers = { date: next, heatReturn: { symptomFree: true, conditionsOk: true } };
    const b = replan({ previous: { ...r.version, startDate: today }, events: [], today: next, createdAt: CREATED_AT, input: { ...base, checkIns: [{ date: today, heatSymptoms: true }, answers] } });
    expect(b.version.items.filter((i) => i.date > next).some((i) => i.blockedBySafety)).toBe(false);
  });
});

// ── test gate
const TEST_DAY = 7;
/** Runs on the given days before TODAY plus a steady background. */
const history = (backs: number[], extra: RawActivity[] = []) => [...syntheticHistory(day(-21), { weeks: 4, weeklyKm: 26, runsPerWeek: 3, easyPace: '5:40' }), ...backs.map((b) => run(day(b), 7, '5:40', { declaredKind: 'easy', rpe: 3 })), ...extra];

describe('SAFE-009 a max test needs a runner who is ready', () => {
  const ready = (raws: RawActivity[], checkIns: CheckIn[], today: number) => {
    const load = computeLoad(classify(raws, day(today)), day(today));
    return testReadiness(load, checkIns, day(TEST_DAY), day(today));
  };
  const usual = history([-6, -4, -1, 1, 3, 5]);
  const keys = (r: ReturnType<typeof ready>) => r.missing.map((m) => m.key);

  it('all well, and a closed pain three weeks ago or last week: confirmed the day before', () => {
    expect(ready(usual, [], 6)).toMatchObject({ ok: true, provisional: false });
    expect(ready(usual, [mild(-4), gone(-3)], 6).ok).toBe(true);
    expect(ready(usual, [], 2)).toMatchObject({ ok: true, provisional: true });
  });
  it('a test already run is not judged again', () => {
    const done = run(day(TEST_DAY), 5, '4:10', { declaredKind: 'test', declaredEffort: 'max_test' });
    expect(ready([...usual, done], [mild(TEST_DAY)], TEST_DAY).ok).toBe(true);
  });
  it('no answer about the pain: no test', () => expect(keys(ready(usual, [mild(-4)], 6))).toEqual(['test_gate_unanswered']));
  it('pain the day before, or three days before with a clean answer: no test', () => {
    expect(keys(ready(usual, [mild(6)], 6))).toContain('test_gate_pain');
    expect(keys(ready(usual, [mild(4), gone(6)], 6))).toContain('test_gate_pain');
  });
  it('fewer than three runs after the pain, or fewer than two in seven days: no test', () => {
    expect(keys(ready(history([-6, 1, 5]), [mild(-1), gone(0)], 6))).toEqual(['test_gate_clean_runs']);
    expect(keys(ready(history([-6, -4, 5]), [], 6))).toEqual(['test_gate_few_runs']);
  });
  it('an all-out effort in the last ten days, also a stopped one or one only known by its RPE', () => {
    const hard = (extra: Partial<RawActivity>) => run(day(2), 5, '4:20', { id: 'hard', ...extra });
    expect(keys(ready([...usual, hard({ declaredKind: 'test', declaredEffort: 'max_test' })], [], 6))).toContain('test_gate_all_out');
    expect(keys(ready([...usual, hard({ declaredKind: 'test', declaredEffort: 'max_test', stoppedEarly: true })], [], 6))).toContain('test_gate_all_out');
    expect(keys(ready([...usual, hard({ rpe: 10 })], [], 6))).toContain('test_gate_all_out');
    expect(ready([...usual, hard({ rpe: 4, avgPace: { value: '5:40', per: 'km' } })], [], 6).ok).toBe(true);
  });
});

/** A plan whose run of `TEST_DAY` is a max test. */
function withTest(): { input: PlanInput; plan: PlanVersion; id: string } {
  const input = planInput();
  const p = generatePlan(input);
  const src = runs(p).find((i) => i.isHard) as PlanItem;
  const date = day(TEST_DAY);
  const test: PlanItem = { ...src, id: `${date}:run`, date, weekday: weekdayOf(date), sessionType: 'test', title: 'Test', run: { ...src.run!, type: 'test' }, locked: false };
  return { input, id: test.id, plan: { ...p, items: [...p.items.filter((i) => Math.abs(diffDays(i.date, date)) > 1), test] } };
}

describe('SAFE-009 sequences of the plan', () => {
  const { input, plan, id } = withTest();
  const go = (raws: RawActivity[], checkIns: CheckIn[], today: number) => {
    const load = computeLoad(classify(raws, day(today)), day(today));
    const r = replan({ previous: plan, events: [], today: day(today), createdAt: CREATED_AT, input: { ...input, load, checkIns } });
    expect(validatePlan(r.version, r.validationContext).errors.filter((e) => e.ruleId === 'SAFE-009')).toEqual([]);
    return r;
  };
  const usual = history([-6, -4, -1, 1, 3, 5]);
  const typeOf = (r: ReturnType<typeof go>) => r.version.items.find((i) => i.id === id)?.sessionType;

  it('all well and answered: the test stays', () => expect(typeOf(go(usual, [mild(-4), gone(-3)], 6))).toBe('test'));
  it('no answer, pain the day before, all-out effort five days before: an easy run that says why', () => {
    const cases: Array<[RawActivity[], CheckIn[]]> = [
      [usual, [mild(-4)]],
      [usual, [mild(6)]],
      [usual, [mild(4), gone(6)]],
      // The all-out effort takes the place of an easy run: an extra one fills the seven days (HEUR-018).
      [[...history([-6, -4, -1, 1, 5]), run(day(2), 10, '4:20', { rpe: 10 })], []],
    ];
    for (const [raws, checkIns] of cases) {
      const r = go(raws, checkIns, 6);
      expect(typeOf(r)).toBe('easy');
      const change = r.diff.changes.find((c) => c.itemId === id);
      expect(change?.why.some((w) => w.key === 'test_not_ready')).toBe(true);
      expect(change!.after!.distanceM!).toBeLessThanOrEqual(change!.before!.distanceM!);
    }
  });
  it('a plan that keeps the test is refused by the validator', () => {
    const r = go(usual, [mild(6)], 6);
    expect(validatePlan(plan, { ...r.validationContext, previous: null }).errors.map((e) => e.ruleId)).toContain('SAFE-009');
  });
});

describe('HEUR-022 seven days or more without runs soften the plan that already exists', () => {
  const raws = syntheticHistory(TODAY, { weeks: 6, weeklyKm: 30, runsPerWeek: 3, easyPace: '5:40' });
  const base = planInput({ load: computeLoad(classify(raws), TODAY) });
  const plan = generatePlan(base);
  const go = (n: number, extra: RawActivity[] = []) =>
    replan({ previous: plan, events: [], today: day(n), createdAt: CREATED_AT, input: { ...base, load: computeLoad(classify([...raws, ...extra], day(n)), day(n)) } });
  const last = Math.max(...raws.map((r) => diffDays(r.start as string, TODAY)));
  const week = (p: PlanVersion, n: number) => runs(p).filter((i) => i.date >= day(n) && i.date < day(n + 7));

  it('nine days: every run of the next week is easy and none is longer than it was', () => {
    const n = last + 9;
    const r = go(n);
    const before = new Map(week(plan, n).map((i) => [i.id, i]));
    const after = week(r.version, n).filter((i) => before.has(i.id));
    expect(before.size).toBeGreaterThan(0);
    expect(after.length).toBeGreaterThan(0);
    for (const i of after) {
      expect(i.intensity).toBe('easy');
      expect(i.isHard).toBe(false);
      expect(i.distanceM!).toBeLessThanOrEqual(before.get(i.id)!.distanceM!);
    }
    const sum = (xs: PlanItem[]) => xs.reduce((a, i) => a + i.distanceM!, 0);
    expect(sum(after)).toBeLessThan(sum([...before.values()]));
    expect(validatePlan(r.version, r.validationContext).errors).toEqual([]);
  });
  it('gym in between is not running', () => expect(week(go(last + 9, [strength(day(last + 5))]).version, last + 9).every((i) => i.intensity === 'easy')).toBe(true));
  it('three days: nothing changes', () => expect(go(last + 3).version.items.some((i) => i.reasons.some((x) => x.key === 'gap_easy'))).toBe(false));
  it('a runner with no history at all is not a gap', () => {
    const b = planInput({}, 'beginner');
    const p = generatePlan(b);
    const r = replan({ previous: p, events: [], today: day(1), createdAt: CREATED_AT, input: b });
    expect(r.version.items.some((i) => i.reasons.some((x) => x.key === 'gap_easy'))).toBe(false);
  });
});

describe('SAFE-001 a pain that gets worse does not expire in silence', () => {
  const worse = [mild(0), mild(1, { severity: 3, worsening: true })];
  it('weeks without an answer: no hard sessions, easy running allowed', () => {
    for (const n of [1, 6, 7, 20, 60]) expect(evaluateRecovery(worse, day(n))).toMatchObject({ status: 'caution', qualityPaused: true, freezeProgression: true, runningSuspended: false });
    expect(openPainEpisodes(worse, day(20))).toMatchObject([{ worsening: true, stop: false }]);
    const p = generatePlan(planInput({ startDate: day(20), checkIns: worse }));
    expect(runs(p).length).toBeGreaterThan(0);
    expect(runs(p).every((i) => !i.isHard)).toBe(true);
  });
  it('rising over three reports counts as worse', () => {
    const rising = [1, 2, 3].map((s, n) => mild(n, { severity: s }));
    expect(evaluateRecovery(rising, day(20)).qualityPaused).toBe(true);
  });
  it('"the same" after a long silence is not "gone"', () => expect(evaluateRecovery([...worse, mild(15)], day(15)).qualityPaused).toBe(true));
  it('once gone, the usual five days and then nothing is left', () => {
    expect(evaluateRecovery([...worse, gone(2)], day(2)).freezeProgression).toBe(true);
    expect(evaluateRecovery([...worse, gone(2)], day(7)).status).toBe('ok');
    expect(evaluateRecovery([...worse, gone(12)], day(12)).status).toBe('ok');
  });
  it('a mild pain that did not get worse stops holding volume back; only new intensity waits', () =>
    expect(evaluateRecovery([mild(0)], day(7))).toMatchObject({ intensityPaused: true, qualityPaused: false, freezeProgression: false, evaluationRecommended: false, noHardUntil: null }));
});

describe('SAFE-001 the return counts recorded runs of different days', () => {
  const back = [strong(0), ci(2, { walkingPainFree: true })];
  const tap = (n: number, extra: Partial<CheckIn> = {}) => ci(n, { painFreeRun: true, ...extra });
  const left = (list: CheckIn[], n: number, runDates?: number[]) => evaluateRecovery([...back, ...list], day(n), undefined, runDates ? { runDates: runDates.map(day) } : {}).maxRunMinutes;

  it('three taps on one day are one run', () => {
    expect(left([tap(3), tap(3), tap(3)], 3, [3])).toBe(20);
    expect(left([tap(3), tap(3), tap(3)], 3)).toBe(20);
  });
  it('taps without a recorded run do not count', () => {
    expect(left([tap(3), tap(5), tap(7)], 7, [])).toBe(20);
    expect(left([tap(3), tap(5), tap(7)], 7, [3, 5])).toBe(20);
    expect(left([tap(3), tap(5), tap(7)], 7, [3, 5, 7])).toBeNull();
  });
  it('a recorded run nobody answered about is not pain-free', () => expect(left([], 9, [3, 5, 7])).toBe(20));
  it('a day with pain at that site above the limit does not count', () => {
    const sore = ci(5, { pain: { location: 'Genoll', severity: 3 } });
    expect(left([tap(3), tap(5), sore, tap(7)], 7, [3, 5, 7])).toBe(20);
    expect(left([tap(3), tap(5), ci(5, { pain: { location: 'espatlla', severity: 3 } }), tap(7)], 7, [3, 5, 7])).toBeNull();
  });
  it('the plan reads the recorded runs from the load', () => {
    const checkIns = [strong(-10), ci(-8, { walkingPainFree: true }), tap(-7), tap(-5), tap(-3)];
    const load = loadFor('intermediate');
    const hard = (dates: number[]) => runs(generatePlan(planInput({ checkIns, load: { ...load, runDates: dates.map(day) } }))).some((i) => i.isHard);
    expect(hard([-7, -5])).toBe(false);
    expect(hard([-7, -5, -3])).toBe(true);
  });
});

describe('weekly totals after an edit', () => {
  it('are added up again from the sessions', () => {
    const p = generatePlan(planInput());
    const first = runs(p)[0] as PlanItem;
    const edited = recountWeeks({ ...p, items: p.items.map((i) => (i.id === first.id ? { ...i, distanceM: (i.distanceM ?? 0) - 1000 } : i)) });
    const w = p.summary.weeks.findIndex((x) => first.date >= x.startDate && first.date <= x.endDate);
    expect(edited.summary.weeks[w]!.runDistanceM).toBe(p.summary.weeks[w]!.runDistanceM - 1000);
    expect(edited.summary.weeks.map((x) => x.phase)).toEqual(p.summary.weeks.map((x) => x.phase));
    expect(recountWeeks(p).summary).toEqual(p.summary);
  });
});

/* ── 0.5.0: protections nobody can wave away, and each thing back on its own criteria ── */
describe('SAFE-001 mild pain: easy running yes, new intensity and tests no, until a clean answer', () => {
  const hardKey = (p: PlanVersion) => runs(p).filter((i) => i.blockedBySafety !== true && i.isHard && i.sessionType !== 'long');
  const base = planInput();
  it('1 to 3 out of 10: the key session waits, easy and long running stay', () => {
    expect(hardKey(generatePlan(base)).length).toBeGreaterThan(0);
    for (const severity of [1, 2, 3]) {
      const checkIns = [mild(0, { severity })];
      expect(evaluateRecovery(checkIns, day(0))).toMatchObject({ status: 'caution', intensityPaused: true, runningSuspended: false, qualityPaused: false, freezeProgression: false, volumeFactor: 1 });
      const p = generatePlan({ ...base, checkIns });
      expect(hardKey(p)).toEqual([]);
      expect(runs(p).filter((i) => i.sessionType === 'easy').length).toBeGreaterThan(0);
      expect(runs(p).some((i) => i.sessionType === 'long')).toBe(true);
      expect(validatePlan(p, { ...base, checkIns }).errors).toEqual([]);
      expect(validatePlan(generatePlan(base), { ...base, checkIns }).errors.map((e) => e.ruleId)).toContain('SAFE-001');
    }
  });
  it('silence is not a clean answer; "it is gone" or a later run without pain is', () => {
    expect(evaluateRecovery([mild(0)], day(20)).intensityPaused).toBe(true);
    expect(evaluateRecovery([mild(0), gone(1)], day(1))).toMatchObject({ status: 'ok', intensityPaused: false });
    expect(evaluateRecovery([mild(0), ci(2, { painFreeRun: true })], day(2)).intensityPaused).toBe(false);
    expect(evaluateRecovery([mild(0), gone(1), mild(2)], day(2)).intensityPaused).toBe(true);
    expect(evaluateRecovery([mild(0), ci(0, { pain: { location: 'turmell', severity: 1 } }), gone(1)], day(1)).intensityPaused).toBe(true);
  });
  it('a plan that already exists: its key sessions become easy and no longer', () => {
    const p = generatePlan(base);
    const r = replan({ previous: p, events: [], today: day(1), createdAt: CREATED_AT, input: { ...base, checkIns: [mild(1)] } });
    expect(hardKey(r.version)).toEqual([]);
    for (const i of runs(r.version)) expect(i.distanceM!).toBeLessThanOrEqual((p.items.find((x) => x.id === i.id)?.distanceM ?? Infinity) + 1);
    expect(validatePlan(r.version, r.validationContext).errors).toEqual([]);
  });
});

describe('SAFE-001 the race comes back on its own criteria', () => {
  const walk = ci(2, { walkingPainFree: true });
  const tap = (n: number) => ci(n, { painFreeRun: true });
  const race = (checkIns: CheckIn[], n: number, at: number) => {
    const input = planInput({ startDate: day(n), goal: RACE(at), checkIns });
    const p = generatePlan(input);
    expect(validatePlan(p, { ...input }).errors).toEqual([]);
    const forced = { ...p, items: p.items.map((i) => (i.kind === 'race' ? { ...i, blockedBySafety: undefined } : i)) };
    const blocked = p.items.find((i) => i.kind === 'race')?.blockedBySafety === true;
    expect(validatePlan(forced, { ...input }).ok).toBe(!blocked);
    return blocked;
  };
  it('after a severe pain it waits for the whole return, not only for the walking answer', () => {
    expect(race([strong(0), walk], 3, 8)).toBe(true);
    expect(race([strong(0), walk, tap(3), tap(5)], 5, 8)).toBe(true);
    const load = { ...loadFor('intermediate'), runDates: [3, 5, 7].map(day) };
    const p = generatePlan(planInput({ startDate: day(7), goal: RACE(9), checkIns: [strong(0), walk, tap(3), tap(5), tap(7)], load }));
    expect(p.items.find((i) => i.kind === 'race')?.blockedBySafety).toBeUndefined();
  });
  it('a pain that got worse, and the easy days after an illness or the heat, hold it too', () => {
    expect(race([mild(0), mild(1, { severity: 3, worsening: true })], 2, 8)).toBe(true);
    const ill = [ci(0, { illnessSymptoms: ['fever'] }), ci(2, { symptomFree: true })];
    expect(race(ill, 2, 4)).toBe(true);
    expect(race(ill, 2, 8)).toBe(false);
    expect(race([ci(0, { heatSymptoms: true })], 0, 1)).toBe(true);
    expect(race([ci(0, { heatSymptoms: true })], 0, 2)).toBe(true); // it no longer ends on its own
    const cool = ci(1, { heatReturn: { symptomFree: true, conditionsOk: true } });
    expect(race([ci(0, { heatSymptoms: true }), cool], 1, 1)).toBe(true);
    expect(race([ci(0, { heatSymptoms: true }), cool], 1, 3)).toBe(false);
  });
  it('a mild pain or a tired day does not take the race away', () => {
    expect(race([mild(0)], 0, 3)).toBe(false);
    expect(race([ci(0, { fatigue: 5 })], 0, 1)).toBe(false);
  });
});

describe('SAFE-001 a stop pauses the plan, it does not delete it', () => {
  const base = planInput();
  const plan = generatePlan(base);
  const go = (previous: PlanVersion, checkIns: CheckIn[], n: number) => replan({ previous, events: [], today: day(n), createdAt: CREATED_AT, input: { ...base, checkIns } });
  it('every run stays on its day, paused; a level that was missing and a clean answer bring the same sessions back', () => {
    const unknown = ci(0, { pain: { location: 'genoll' } });
    const a = go(plan, [unknown], 0);
    expect(runs(a.version).map((i) => i.id)).toEqual(runs(plan).map((i) => i.id));
    expect(runs(a.version).every((i) => i.blockedBySafety === true)).toBe(true);
    expect(a.version.summary.weeks.every((w) => w.runDistanceM === 0)).toBe(true);
    expect(validatePlan(a.version, a.validationContext).errors).toEqual([]);
    const b = go(a.version, [unknown, gone(2)], 2);
    const ahead = (p: PlanVersion) => runs(p).filter((i) => i.date >= day(2)).map((i) => [i.id, i.sessionType, i.distanceM, i.blockedBySafety]);
    expect(ahead(b.version)).toEqual(ahead(plan));
  });
});

describe('SAFE-008 the easy days of a return also hold for locked sessions, and 24 hours are 24 hours', () => {
  const base = generatePlan(planInput());
  const locked = (n: number, pick: (i: PlanItem) => boolean): PlanItem => {
    const i = runs(base).find(pick)!;
    return { ...i, id: `${day(n)}:run`, date: day(n), locked: true };
  };
  const after = (item: PlanItem, checkIns: CheckIn[], today = day(0)) => {
    const previous = { ...base, items: [...base.items.filter((i) => i.date !== item.date), item].sort((a, b) => a.date.localeCompare(b.date)) };
    return replan({ previous, events: [], input: planInput({ checkIns }), today, createdAt: CREATED_AT }).version.items.find((i) => i.id === item.id);
  };
  it('a locked hard session on the first day back after heat symptoms is paused, a later one is not', () => {
    const hard = (n: number) => locked(n, (i) => i.isHard && i.sessionType !== 'long');
    const heat = [ci(-1, { heatSymptoms: true }), ci(0, { heatReturn: { symptomFree: true, conditionsOk: true } })];
    expect(after(hard(0), heat)?.blockedBySafety).toBe(true);
    expect(after(hard(4), heat)?.blockedBySafety).toBeUndefined();
  });
  it('a locked long run in the half-duration days after an illness is paused', () => {
    const long = locked(1, (i) => i.sessionType === 'long');
    const ill = [ci(-2, { illnessSymptoms: ['fever'] }), ci(0, { symptomFree: true })];
    expect(after({ ...long, isHard: false, sessionType: 'easy' }, ill)?.blockedBySafety).toBe(true);
  });
  it('without symptoms ten minutes after a fever is not 24 hours; the next evening is', () => {
    const fever = ci(0, { illnessSymptoms: ['fever'], at: `${day(0)}T22:55:00Z` });
    const free = (time: string) => ci(1, { symptomFree: true, at: `${day(1)}T${time}:00Z` });
    expect(evaluateRecovery([fever, free('00:05')], day(1)).hold.active).toBe(true);
    expect(evaluateRecovery([fever, free('22:56')], day(1)).hold.active).toBe(false);
    expect(evaluateRecovery([{ ...fever, at: undefined }, free('00:05')], day(1)).hold.active).toBe(false);
  });
});
