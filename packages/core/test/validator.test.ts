import { describe, expect, it } from 'vitest';
import * as validatorModule from '../src/validator';
import { validatePlan } from '../src/validator';
import { generatePlan } from '../src/training';
import { checkSessionSpike, computeLoad, evaluateRecovery, metricCoverage } from '../src/load';
import { markFatiguedEfforts } from '../src/fitness';
import { predict, riegel } from '../src/prediction';
import { DEFAULT_RULES, RULE_IDS, mergeRules, validateRules } from '../src/rules';
import { ENGINE_VERSION, RULES_VERSION } from '../src/version';
import { HALF_MARATHON_M } from '../src/units';
import { addDays } from '../src/dates';
import type { PlanItem, PlanVersion, RawActivity, ValidationResult } from '../src/types';
import { TODAY, classify, planInput, run, strength, syntheticHistory } from './fixtures';

const input = planInput();
const plan = generatePlan(input);
const day = (n: number) => addDays(TODAY, n);
const item = (id: string) => plan.items.find((i) => i.id === id)!;
const withItems = (fn: (items: PlanItem[]) => PlanItem[]): PlanVersion => ({ ...plan, items: fn(plan.items.map((i) => ({ ...i }))) });
const patch = (id: string, p: Partial<PlanItem>) => withItems((items) => items.map((i) => (i.id === id ? { ...i, ...p } : i)));
const check = (p: PlanVersion, ctx: Partial<Parameters<typeof validatePlan>[1]> = {}) => validatePlan(p, { ...input, ...ctx });
const has = (v: ValidationResult, ruleId: string, severity: 'error' | 'warning' | 'info', date?: string) =>
  v.violations.some((x) => x.ruleId === ruleId && x.severity === severity && (date === undefined || x.date === date));
const QUALITY = `${day(1)}:run`; // Tuesday
const LONG = `${day(4)}:run`; // Friday
const LEGS = `${day(2)}:strength`; // Wednesday

describe('validator: structure and availability (SAFE-101)', () => {
  it('a generated plan is valid; violations carry rule, severity, category and explanation', () => {
    const v = check(plan);
    expect(v).toMatchObject({ ok: true, errors: [], rulesVersion: '0.6.0', blockedBySafety: [] });
    const bad = check(patch(QUALITY, { date: day(6), weekday: 'sun', id: `${day(6)}:run` }));
    expect(bad.ok).toBe(false);
    for (const x of bad.violations) {
      expect(x.ruleId).toMatch(/^(SAFE|HEUR|PREF)-\d{3}$/);
      expect(['safety', 'heuristic', 'preference']).toContain(x.category);
      expect(x.message.length).toBeGreaterThan(5);
      expect(x.explanation.length).toBeGreaterThan(10);
    }
    expect(bad.errors.length + bad.warnings.length + bad.infos.length).toBe(bad.violations.length);
  });
  it('strength on a day the gym is closed, or outside opening hours', () => {
    const sunday = day(6);
    const moved = withItems((items) => [...items.filter((i) => i.date !== sunday), { ...item(LEGS), id: `${sunday}:strength`, date: sunday, weekday: 'sun' }]);
    expect(has(check(moved), 'SAFE-101', 'error', sunday)).toBe(true);
    const early = patch(LEGS, { window: { startMin: 6 * 60, endMin: 7 * 60 } });
    expect(has(check(early), 'SAFE-101', 'error', day(2))).toBe(true);
  });
  it('session outside the available window, longer than its window, or overlapping another', () => {
    expect(has(check(patch(QUALITY, { window: { startMin: 10 * 60, endMin: 10 * 60 + 50 } })), 'SAFE-101', 'error', day(1))).toBe(true);
    expect(has(check(patch(QUALITY, { durationMin: 400 })), 'SAFE-101', 'error', day(1))).toBe(true);
    const mondayRun = item(`${TODAY}:run`);
    expect(has(check(patch(`${TODAY}:strength`, { window: mondayRun.window })), 'SAFE-101', 'error', TODAY)).toBe(true);
  });
  it('an availability override is honoured', () => {
    const v = check(plan, { availabilityOverrides: { [day(4)]: { windows: [], gymOpen: false } } });
    expect(has(v, 'SAFE-101', 'error', day(4))).toBe(true);
  });
  it('duplicate ids and wrong weekdays are structural errors', () => {
    expect(has(check(withItems((items) => [...items, { ...item(QUALITY) }])), 'SAFE-101', 'error')).toBe(true);
    expect(has(check(patch(QUALITY, { weekday: 'fri' })), 'SAFE-101', 'error', day(1))).toBe(true);
  });
});

describe('validator: SAFE-004 hard-session spacing and same-day pairing', () => {
  const hardOn = (n: number, p: Partial<PlanItem> = {}) =>
    withItems((items) => [...items.filter((i) => !(i.date === day(n) && i.kind !== 'strength')), { ...item(QUALITY), id: `${day(n)}:run`, date: day(n), weekday: item(`${day(n)}:strength`)?.weekday ?? plan.items.find((i) => i.date === day(n))!.weekday, ...p }]);

  it('SAFE-004 blocks two hard sessions same day', () => {
    const heavySameDay = withItems((items) => [...items, { ...item(LEGS), id: `${day(1)}:strength`, date: day(1), weekday: 'tue', legsLoad: 'heavy', window: { startMin: 1140, endMin: 1200 } }]);
    const v = check(heavySameDay);
    expect(v.errors.some((e) => e.ruleId === 'SAFE-004' && e.date === day(1) && e.message.includes('mateix dia'))).toBe(true);
  });
  it('SAFE-004 blocks consecutive-day hard across midnight', () => {
    // Tuesday evening quality followed by a Wednesday early-morning long run: 2 calendar days in a row
    const v = check(hardOn(2, { sessionType: 'long', window: { startMin: 18 * 60, endMin: 18 * 60 + 50 } }));
    expect(v.errors.some((e) => e.ruleId === 'SAFE-004' && e.date === day(2) && e.message.includes('consecutius'))).toBe(true);
  });
  it('SAFE-004 allows quality + controlled legs with gap', () => {
    // generated plan: Tuesday quality, Wednesday controlled legs (moderate) → allowed
    expect(item(LEGS).legsLoad).toBe('moderate');
    expect(check(plan).violations.filter((x) => x.ruleId === 'SAFE-004')).toEqual([]);
    // the same legs session marked heavy is a hard session the day after quality → blocked
    expect(has(check(patch(LEGS, { legsLoad: 'heavy' })), 'SAFE-004', 'error', day(2))).toBe(true);
  });
  it('SAFE-004 enforces 48h end-to-start after intervals', () => {
    // catalog example: intervals end Tue 19:45, tempo starts Thu 07:00 → 35.25 h < 48 h
    const tue = patch(QUALITY, { sessionType: 'intervals', window: { startMin: 18 * 60 + 55, endMin: 19 * 60 + 45 }, durationMin: 50 });
    const both: PlanVersion = { ...tue, items: [...tue.items.filter((i) => i.date !== day(3)), { ...item(QUALITY), id: `${day(3)}:run`, date: day(3), weekday: 'thu', sessionType: 'tempo', window: { startMin: 7 * 60, endMin: 7 * 60 + 50 } }] };
    const v = check(both, { availability: { ...input.availability, thu: { windows: [{ startMin: 360, endMin: 1320 }], gymOpen: true } } });
    const e = v.errors.find((x) => x.ruleId === 'SAFE-004' && x.date === day(3))!;
    expect(e.explanation).toContain('35 h');
    expect(e.explanation).toContain('48 h');
    // the same pair after a long run (not high intensity) needs 36 h: 35.25 h is still blocked
    const afterLong: PlanVersion = { ...both, items: both.items.map((i) => (i.id === QUALITY ? { ...i, sessionType: 'long' as const } : i)) };
    expect(check(afterLong, { availability: { ...input.availability, thu: { windows: [{ startMin: 360, endMin: 1320 }], gymOpen: true } } }).errors.find((x) => x.ruleId === 'SAFE-004' && x.date === day(3))!.explanation).toContain('36 h');
    // and Thursday evening (≥ 46 h after a long run) is fine
    const evening: PlanVersion = { ...afterLong, items: afterLong.items.map((i) => (i.id === `${day(3)}:run` ? { ...i, window: { startMin: 18 * 60, endMin: 18 * 60 + 50 } } : i)).filter((i) => i.id !== LONG) };
    expect(check(evening).errors.filter((x) => x.ruleId === 'SAFE-004')).toEqual([]);
  });
  it('SAFE-004 locked violation is blockedBySafety, not acceptable', () => {
    const v = check(hardOn(2, { locked: true, sessionType: 'tempo' }));
    const e = v.errors.find((x) => x.ruleId === 'SAFE-004' && x.date === day(2))!;
    expect(e.explanation).toContain('no pot acceptar');
    expect(v.blockedBySafety).toContain(`${day(2)}:run`);
    expect(v.ok).toBe(false);
  });
  it('hard days logged outside the plan count for spacing', () => {
    const v = check(plan, { externalHardDates: [TODAY] });
    expect(has(v, 'SAFE-004', 'error', day(1))).toBe(true);
    const viaLoad = check(plan, { load: { ...input.load, lastHardDate: TODAY } });
    expect(has(viaLoad, 'SAFE-004', 'error', day(1))).toBe(true);
  });
  it('a hard day right before the race is reported as a warning: the race cannot be moved', () => {
    const goal = { raceDate: day(9), distanceM: 21097.5 };
    const inp = planInput({ goal });
    const p = generatePlan(inp);
    const v = validatePlan(p, { ...inp, externalHardDates: [day(8)] });
    expect(v.warnings.some((x) => x.ruleId === 'SAFE-004' && x.date === day(9))).toBe(true);
    expect(v.errors.filter((x) => x.ruleId === 'SAFE-004')).toEqual([]);
  });
});

describe('validator: SAFE-005 key sessions after heavy legs', () => {
  const test = (startMin: number): PlanItem => ({ ...item(QUALITY), id: `${day(4)}:run`, date: day(4), weekday: 'fri', sessionType: 'test', window: { startMin, endMin: startMin + 50 } });
  const heavy: PlanItem = { ...item(LEGS), legsLoad: 'heavy', window: { startMin: 18 * 60, endMin: 19 * 60 } };
  const build = (t: PlanItem): PlanVersion => ({ ...plan, items: [heavy, t] });

  it('SAFE-005 blocks key 47h after heavy legs', () => {
    // heavy legs end Wed 19:00; a 5K test on Fri 18:00 is 47 h later → blocked
    const v = check(build(test(18 * 60)));
    const e = v.errors.find((x) => x.ruleId === 'SAFE-005')!;
    expect(e.date).toBe(day(4));
    expect(e.explanation).toContain('47 h');
    expect(e.itemIds).toEqual([LEGS, `${day(4)}:run`]);
    // 48 h later is allowed
    expect(check(build(test(19 * 60))).errors.filter((x) => x.ruleId === 'SAFE-005')).toEqual([]);
  });
  it('ordinary quality after heavy legs is governed by SAFE-004 only; logged heavy legs count too', () => {
    const quality = build({ ...test(18 * 60), sessionType: 'tempo' });
    expect(check(quality).violations.filter((x) => x.ruleId === 'SAFE-005')).toEqual([]);
    const v = check({ ...plan, items: [{ ...test(18 * 60), id: `${day(1)}:run`, date: day(1), weekday: 'tue' }] }, { load: { ...input.load, lastHeavyLegsDate: TODAY, lastHardDate: null } });
    expect(has(v, 'SAFE-005', 'error', day(1))).toBe(true);
  });
  it('SAFE-005 fatigued key result marked ineligible', () => {
    const effort = (id: string, date: string, extra: Partial<RawActivity> = {}): RawActivity =>
      run(date, 5, '0:00', { id, avgPace: null, movingTime: '20:00', elapsedTime: '20:00', declaredKind: 'test', declaredEffort: 'max_test', ...extra });
    const acts = classify([strength('2031-02-19', { id: 'heavy', muscleGroups: ['legs'], legsLoad: 'heavy' }), effort('tired', '2031-02-20'), effort('fresh', '2031-02-10', { movingTime: '21:00', elapsedTime: '21:00' })], '2031-03-01');
    const marked = markFatiguedEfforts(acts);
    expect(marked.find((a) => a.id === 'tired')!.fatiguedContext).toBe(true);
    expect(marked.find((a) => a.id === 'fresh')!.fatiguedContext).toBe(false);
    expect(acts.find((a) => a.id === 'tired')!.fatiguedContext).toBe(false); // input not mutated
    // HEUR-002 fatigued effort is ineligible: the fresh (slower, older) one is the source
    const p = predict({ efforts: marked, targetDistanceM: 10000, asOf: '2031-03-01' });
    expect(p.contributions.map((c) => c.activityId)).toEqual(['fresh']);
    expect(p.expectedTimeS).toBeCloseTo(riegel(1260, 5000, 10000), 6);
    // user-declared fatigued context is respected as well
    const declared = classify([effort('only', '2031-02-20', { fatiguedContext: true })], '2031-03-01');
    expect(predict({ efforts: declared, targetDistanceM: 10000, asOf: '2031-03-01' }).status).toBe('insufficient');
  });
});

describe('validator: SAFE-002 alert against completed runs', () => {
  const ref = (m: number | null, date = day(-3)) => ({ asOf: day(-1), longestRun30d: m === null ? null : { distanceM: m, activityId: 'x', localDate: date } });
  it('SAFE-002 planned sessions do not raise completedRef', () => {
    const grown = patch(LONG, { distanceM: 16000 });
    const v = check(patch(`${day(11)}:run`, { distanceM: 17000 }).items.length ? { ...grown, items: grown.items.map((i) => (i.id === `${day(11)}:run` ? { ...i, distanceM: 17000 } : i)) } : grown);
    const alerts = v.violations.filter((x) => x.ruleId === 'SAFE-002');
    // both are measured against the completed 11.2 km, not against each other
    expect(alerts.map((a) => a.date)).toEqual([day(4), day(11)]);
    expect(alerts[0]!.message).toContain('+30–100 %');
    expect(alerts[1]!.message).toContain('+30–100 %');
    expect(alerts.every((a) => a.severity === 'info')).toBe(true);
    expect(v.ok).toBe(true); // an alert, never a prohibition
  });
  it('SAFE-002 no alert at exactly +10%; bands labelled by distance change', () => {
    expect(checkSessionSpike(15400, ref(14000))).toBeNull();
    expect(checkSessionSpike(15401, ref(14000))).toMatchObject({ level: 1, heuristic: true, params: { band: '+10–30 %' } });
    expect(checkSessionSpike(18200, ref(14000))!.level).toBe(1); // exactly +30 % stays in the first band
    expect(checkSessionSpike(18300, ref(14000))).toMatchObject({ level: 2, params: { band: '+30–100 %' } });
    expect(checkSessionSpike(28100, ref(14000))).toMatchObject({ level: 3, params: { band: '>+100 %' } });
    expect(checkSessionSpike(16900, ref(14000))!.text).toContain('no una prohibició');
  });
  it('SAFE-002 null reference when no completed runs', () => {
    const a = checkSessionSpike(8000, ref(null))!;
    expect(a).toMatchObject({ code: 'no_recent_data', severity: 'info', params: { longestM: null } });
  });
  it('SAFE-002 rejects bandUpperPct <= thresholdPct', () => {
    expect(() => mergeRules({ load: { sessionSpike: { thresholdPct: 30 } } })).toThrow(/bandUpperPct/);
    expect(() => mergeRules({ load: { sessionSpike: { bandUpperPct: [50, 40] } } })).toThrow(/ascending/);
    expect(mergeRules({ load: { sessionSpike: { thresholdPct: 20, bandUpperPct: [40, 120] } } }).load.sessionSpike.bandUpperPct).toEqual([40, 120]);
  });
  it('SAFE-002 stale note after confirmed break', () => {
    expect(checkSessionSpike(16900, ref(14000))!.params!.stale).toBe(0);
    expect(checkSessionSpike(16900, ref(14000, day(-25)))!.params!.stale).toBe(1); // older than staleRefDays (21)
    const afterBreak = checkSessionSpike(16900, ref(14000, day(-12)), DEFAULT_RULES, { breakSince: day(-10) })!;
    expect(afterBreak.params!.stale).toBe(1);
    expect(afterBreak.text).toContain('anterior a una aturada');
  });
});

describe('validator: holds, race week, rest and heuristics', () => {
  it('SAFE-102 race day: the race must be there, alone', () => {
    const goal = { raceDate: day(9), distanceM: 21097.5 };
    const inp = planInput({ goal });
    const p = generatePlan(inp);
    const noRace: PlanVersion = { ...p, items: p.items.filter((i) => i.kind !== 'race') };
    expect(validatePlan(noRace, { ...inp }).errors.some((e) => e.ruleId === 'SAFE-102' && e.date === day(9))).toBe(true);
    const extra: PlanVersion = { ...p, items: [...p.items, { ...item(`${TODAY}:strength`), id: `${day(9)}:strength`, date: day(9), weekday: 'wed' }] };
    expect(validatePlan(extra, { ...inp }).errors.some((e) => e.ruleId === 'SAFE-102' && e.date === day(9))).toBe(true);
    const hardBefore: PlanVersion = { ...p, items: [...p.items.filter((i) => i.date !== day(7)), { ...item(QUALITY), id: `${day(7)}:run`, date: day(7), weekday: 'mon' }] };
    expect(validatePlan(hardBefore, { ...inp }).errors.some((e) => e.ruleId === 'SAFE-102' && e.date === day(7))).toBe(true);
    const testInTaper: PlanVersion = { ...p, items: [...p.items.filter((i) => i.date !== day(3)), { ...item(QUALITY), id: `${day(3)}:run`, date: day(3), weekday: 'thu', sessionType: 'test' }] };
    expect(validatePlan(testInTaper, { ...inp }).errors.some((e) => e.ruleId === 'HEUR-020' && e.date === day(3))).toBe(true);
  });
  it('HEUR-020 yields to illness hold', () => {
    const goal = { raceDate: day(9), distanceM: 21097.5 };
    const checkIns = [{ date: TODAY, illnessSymptoms: ['fever' as const, 'chills' as const] }];
    const inp = planInput({ goal, checkIns });
    const p = generatePlan(inp);
    expect(p.items.filter((i) => i.blockedBySafety !== true).every((i) => i.kind === 'rest')).toBe(true);
    expect(p.items.find((i) => i.kind === 'race')!.blockedBySafety).toBe(true);
    const v = validatePlan(p, { ...inp });
    expect(v.errors).toEqual([]);
    // the normal taper plan is NOT acceptable while the hold is active
    const taper = generatePlan(planInput({ goal }));
    const bad = validatePlan(taper, { ...inp });
    expect(bad.errors.length).toBeGreaterThan(0);
    expect(bad.errors.every((e) => e.ruleId === 'SAFE-008')).toBe(true);
    expect(bad.errors.some((e) => e.itemIds.includes(`${day(9)}:race`))).toBe(true);
  });
  it('HEUR-013 keeps one rest day: seven days in a row with sessions is an error', () => {
    const noRest = withItems((items) => [...items.filter((i) => i.date !== day(6)), { ...item(`${TODAY}:run`), id: `${day(6)}:run`, date: day(6), weekday: 'sun', window: { startMin: 600, endMin: 636 } }]);
    expect(has(check(noRest), 'HEUR-013', 'error')).toBe(true);
  });
  it('HEUR-011 / HEUR-012 / HEUR-040: warnings, not errors', () => {
    const twoQuality = patch(`${day(3)}:run`, { sessionType: 'tempo', isHard: true, intensity: 'hard' });
    expect(has(check(twoQuality), 'HEUR-011', 'warning')).toBe(true);
    const nearFailure = patch(LEGS, { strength: { ...item(LEGS).strength!, exercises: item(LEGS).strength!.exercises.map((e) => ({ ...e, rir: 0 })) } });
    expect(has(check(nearFailure), 'HEUR-040', 'warning', day(2))).toBe(true);
  });
  it('SAFE-003 validator never references ACWR', () => {
    const everything = [check(plan), check(patch(LONG, { distanceM: 30000 })), check(plan, { externalHardDates: [TODAY] })];
    const text = JSON.stringify(everything).toLowerCase() + Object.keys(validatorModule).join(' ').toLowerCase();
    expect(text).not.toMatch(/acwr|acute.?chronic|agut.?cr[oò]nic|sweet spot/);
    // no parameter anywhere in the load, training or validator config relates to such a ratio
    expect(JSON.stringify([DEFAULT_RULES.load, DEFAULT_RULES.training, DEFAULT_RULES.validator]).toLowerCase()).not.toMatch(/acwr|acutechronic|chronic/);
  });
});

describe('SAFE-007 missing data ≠ rest; coverage per metric', () => {
  const asOf = '2031-03-02';
  // 7 days, 5 runs on 5 distinct days, 3 of them with RPE (catalog example)
  const raws = [0, 1, 2, 4, 5].map((back, k) => run(addDays(asOf, -back), 6, '6:00', { id: `r${k}`, ...(k < 3 ? { rpe: 4 } : {}) }));
  const load = computeLoad(classify(raws, asOf), asOf);

  it('SAFE-007 unknown RPE is not zero; SAFE-007 partial sums labelled partial', () => {
    expect(load.sessionRpe.coverage7).toBeCloseTo(0.6, 9);
    expect(load.sessionRpe.detail7).toMatchObject({ have: 3, total: 5, status: 'partial', label: 'parcial: 3/5 sessions' });
    expect(load.sessionRpe.load7).toBe(3 * 36 * 4);
    expect(load.sessionRpe.partial7).toBe(load.sessionRpe.load7);
  });
  it('below minimum coverage the metric is null with an "insufficient" label, never a total', () => {
    const sparse = computeLoad(classify(raws.map((r, k) => (k === 0 ? r : { ...r, rpe: null })), asOf), asOf);
    expect(sparse.sessionRpe.detail7).toMatchObject({ have: 1, total: 5, status: 'insufficient' });
    expect(sparse.sessionRpe.load7).toBeNull();
    expect(sparse.sessionRpe.partial7).toBe(36 * 4);
    expect(metricCoverage(0, 0, 'sessions').status).toBe('none');
    expect(metricCoverage(5, 5, 'sessions').status).toBe('complete');
  });
  it('SAFE-007 noData day is not rest', () => {
    expect(load.daysWithoutActivity7).toBe(2);
    expect(load.restDays7).toBe(0);
    expect(load.noDataDays7).toBe(2);
    const confirmed = computeLoad(classify(raws, asOf), asOf, DEFAULT_RULES, { confirmedRestDays: [addDays(asOf, -3)] });
    expect(confirmed.restDays7).toBe(1);
    expect(confirmed.noDataDays7).toBe(1);
  });
  it('SAFE-007 coverage computed per metric: check-ins have their own denominator', () => {
    const three = [0, 2, 4].map((b) => ({ date: addDays(asOf, -b), fatigue: 2 }));
    const r = evaluateRecovery(three, asOf);
    expect(r.checkInCoverage).toMatchObject({ have: 3, total: 7, status: 'insufficient' }); // 0.43 < 0.5
    expect(r.missingCheckInDays).toBe(4);
    expect(r.penalizedForMissing).toBe(false);
    expect(r.status).toBe('ok');
    expect(evaluateRecovery([], asOf)).toMatchObject({ status: 'ok', volumeFactor: 1, checkInCoverage: { status: 'insufficient', have: 0 } });
  });
  it('an unexplained gap prompts; a confirmed one does not', () => {
    const old = classify(syntheticHistory(addDays(asOf, -9), { weeks: 4, weeklyKm: 25, runsPerWeek: 3 }), asOf);
    const gap = computeLoad(old, asOf);
    expect(gap.unknownGap).toBe(true);
    expect(gap.dataNotes.some((n) => n.key === 'gap')).toBe(true);
    expect(gap.daysSinceLastRun).toBeGreaterThanOrEqual(7);
    const confirmed = computeLoad(old, asOf, DEFAULT_RULES, { confirmedInactivity: [{ from: addDays(asOf, -9), to: asOf }] });
    expect(confirmed.unknownGap).toBe(false);
    expect(confirmed.restDays7).toBe(7);
  });
});

describe('prediction pipeline and rules config (v0.2.0)', () => {
  const AS_OF = '2031-03-01';
  const effort = (id: string, date: string, km: number, time: string, extra: Partial<RawActivity> = {}): RawActivity =>
    run(date, km, '0:00', { id, avgPace: null, movingTime: time, elapsedTime: time, declaredKind: 'test', declaredEffort: 'max_test', ...extra });
  const history = classify(syntheticHistory(AS_OF, { weeks: 8, weeklyKm: 40, runsPerWeek: 4}), AS_OF);
  const load = computeLoad(history, AS_OF);
  const tenK = classify([effort('ten', '2031-01-30', 10, '41:00')], AS_OF);

  it('versions and renamed parameters', () => {
    expect(ENGINE_VERSION).toBe('0.6.1');
    expect(RULES_VERSION).toBe('0.6.0');
    expect(DEFAULT_RULES.version).toBe('0.6.0');
    expect(DEFAULT_RULES.prediction).toMatchObject({ riegelK: 1.07, kLow: 1.05, kHigh: 1.1, maxAgeDays: 120, maxDistanceRatio: 4.5, minSourceDistanceM: 3000 });
    expect(DEFAULT_RULES.training.spacing).toEqual({ minHoursBetweenHard: 36, minHoursAfterHighIntensity: 48 });
    expect(DEFAULT_RULES.training.return).toMatchObject({ disruptionDays: 7, returnWeekPct: 70, noQualityDays: 7 });
    expect(DEFAULT_RULES.training.longRun.stepPct).toBe(10);
    expect(DEFAULT_RULES.training.strength.keyAfterHeavyLegsHours).toBe(48);
    expect(DEFAULT_RULES.load.pain).toMatchObject({ acutePainNrs: 4, stopReviewHours: 48, returnTestRunMin: 20, returnMaxPainNrs: 2, returnPainFreeRuns: 3, persistentDays: 5, persistentSessions: 3, emergencyNumber: '112' });
    expect(DEFAULT_RULES.load.illness).toEqual({ illnessSymptomFreeHours: 24, illnessReturnDays: 3, illnessReturnDurationPct: 50, hotTempC: 25 });
    expect(DEFAULT_RULES.load.sessionSpike).toEqual({ windowDays: 30, thresholdPct: 10, bandUpperPct: [30, 100], staleRefDays: 21 });
    expect(RULE_IDS.illnessHold).toBe('SAFE-008');
    expect(RULE_IDS.longRunCeiling).toBe('HEUR-015');
    expect(validateRules(DEFAULT_RULES)).toEqual([]);
  });
  it('HEUR-004 rejects kLow > riegelK; HEUR-001 k range validated', () => {
    expect(() => mergeRules({ prediction: { kLow: 1.08 } })).toThrow(/kLow/);
    expect(() => mergeRules({ prediction: { kHigh: 1.05 } })).toThrow(/kLow ≤ riegelK ≤ kHigh/);
    expect(() => mergeRules({ prediction: { riegelK: 1.2, kHigh: 1.2 } })).toThrow(/outside/);
    expect(mergeRules({ prediction: { riegelK: 1.07 } }).prediction.riegelK).toBe(1.07);
    const bad = { ...DEFAULT_RULES, prediction: { ...DEFAULT_RULES.prediction, kLow: 1.08 } };
    expect(() => predict({ efforts: tenK, targetDistanceM: HALF_MARATHON_M, asOf: AS_OF }, bad)).toThrow(/kLow/);
  });
  it('HEUR-004 bounds labelled by time for shorter target; HEUR-004 equal distance yields ties', () => {
    const longer = predict({ efforts: classify([effort('five', '2031-02-20', 5, '20:00')], AS_OF), targetDistanceM: HALF_MARATHON_M, asOf: AS_OF });
    const byBound = (p: typeof longer) => Object.fromEntries(p.scenarios.map((s) => [s.bound, s]));
    expect(byBound(longer).faster!.exponent).toBe(1.05);
    expect(byBound(longer).slower!.exponent).toBe(1.1);
    expect(Math.round(byBound(longer).expected!.timeS)).toBe(5600);
    expect(Math.round(byBound(longer).faster!.timeS)).toBe(5441); // 1:30:41
    expect(byBound(longer).slower!.timeS).toBeCloseTo(5880.3, 0); // 5 % slower
    // shorter target: the higher exponent gives the FASTER time, and the labels stay correct
    const hm = classify([effort('hm', '2031-02-20', 21.0975, '1:30:00')], AS_OF);
    const shorter = predict({ efforts: hm, targetDistanceM: 10000, asOf: AS_OF });
    expect(byBound(shorter).faster!.exponent).toBe(1.1);
    expect(byBound(shorter).slower!.exponent).toBe(1.05);
    expect(Math.round(byBound(shorter).faster!.timeS)).toBe(2368); // 2.5 % faster than 40:29
    expect(Math.round(byBound(shorter).slower!.timeS)).toBe(2551); // 5 % slower
    expect(byBound(shorter).faster!.timeS).toBeLessThan(byBound(shorter).expected!.timeS);
    const same = predict({ efforts: tenK, targetDistanceM: 10000, asOf: AS_OF });
    // a measured mark keeps its own narrow margin
    expect(same.expectedTimeS).toBe(2460);
    expect(byBound(same).faster!.timeS).toBeCloseTo(2460 * 0.98, 6);
    expect(byBound(same).slower!.timeS / 2460).toBeLessThan(1.06); // 2 %, plus a month without any other run
    for (const s of [...longer.scenarios, ...shorter.scenarios]) expect(JSON.stringify(s)).not.toMatch(/probab(?!ilitats)/i);
  });
  it('HEUR-002 ranking kind > ratio > recency', () => {
    const controlled = (id: string, date: string, km: number, time: string) => effort(id, date, km, time, { declaredKind: 'quality', declaredEffort: 'controlled' });
    const efforts = classify(
      [controlled('ctrl-hm', '2031-02-25', 21.0975, '1:40:00'), effort('test-5', '2031-01-10', 5, '21:30'), effort('test-10-old', '2031-01-05', 10, '44:30'), effort('test-10-new', '2031-02-01', 10, '44:40')],
      AS_OF,
    );
    const p = predict({ efforts, targetDistanceM: HALF_MARATHON_M, asOf: AS_OF });
    // tests outrank the controlled session even though it is at the exact distance and newer;
    // among tests the 10K is closer than the 5K; between the two 10Ks the newer wins
    expect(p.contributions.map((c) => c.activityId)).toEqual(['test-10-new', 'test-10-old', 'test-5', 'ctrl-hm']);
    expect(p.contributions[0]!.primary).toBe(true);
    expect(p.contributions.filter((c) => c.primary)).toHaveLength(1);
  });
  it('HEUR-003 computed on selected source; HEUR-003 confirmed break downgrades one level', () => {
    const base = predict({ efforts: tenK, targetDistanceM: HALF_MARATHON_M, asOf: AS_OF, load });
    expect(base.confidence.level).toBe('high'); // race/test 30 d ago, ratio 2.11, 8/8 weeks, long run ≥ 75 %
    expect(base.confidence.criteria.find((c) => c.id === 'high.source')!.met).toBe(true);
    const brk = predict({ efforts: tenK, targetDistanceM: HALF_MARATHON_M, asOf: AS_OF, load, confirmedInactivity: [{ from: '2031-02-05', to: '2031-02-14' }] });
    expect(brk.confidence.level).toBe('medium');
    expect(brk.confidence.criteria.find((c) => c.id === 'break.none_since_source')!.met).toBe(false);
    expect(brk.expectedTimeS).toBe(base.expectedTimeS); // confidence changes, the number does not
    // a break before the source date, or shorter than disruptionDays, does not count
    expect(predict({ efforts: tenK, targetDistanceM: HALF_MARATHON_M, asOf: AS_OF, load, confirmedInactivity: [{ from: '2031-01-10', to: '2031-01-25' }] }).confidence.level).toBe('high');
    expect(predict({ efforts: tenK, targetDistanceM: HALF_MARATHON_M, asOf: AS_OF, load, confirmedInactivity: [{ from: '2031-02-05', to: '2031-02-08' }] }).confidence.level).toBe('high');
    // a worse, newer mark is the source: it is the latest real evidence
    const two = classify([effort('ten', '2031-01-30', 10, '41:00'), effort('five', '2031-02-20', 5, '21:30')], AS_OF);
    const dis = predict({ efforts: two, targetDistanceM: HALF_MARATHON_M, asOf: AS_OF, load });
    expect(dis.contributions.find((c) => c.primary)!.activityId).toBe('five');
    expect(dis.expectedTimeS!).toBeGreaterThan(riegel(2460, 10000, HALF_MARATHON_M));
    expect(dis.expectedTimeS!).toBeLessThan(riegel(1290, 5000, HALF_MARATHON_M));
  });
  it('HEUR-003 gpsBestEffort caps at low; HEUR-003 insufficient returns no time', () => {
    const est = classify([effort('gps', '2031-02-20', 10, '43:00', { declaredKind: 'easy', declaredEffort: 'estimate' })], AS_OF);
    const p = predict({ efforts: est, targetDistanceM: HALF_MARATHON_M, asOf: AS_OF, load });
    expect(p.status).toBe('ok');
    expect(p.confidence.level).toBe('low');
    const none = predict({ efforts: [], targetDistanceM: HALF_MARATHON_M, asOf: AS_OF, load, goalTimeS: 5400 });
    expect(none).toMatchObject({ status: 'insufficient', expectedTimeS: null, range: null, scenarios: [] });
    expect(none.intermediateTargets.map((t) => t.key)).toContain('do_reference_effort');
  });
  it('HEUR-002 no test suggestion during safety hold', () => {
    const held = predict({ efforts: [], targetDistanceM: HALF_MARATHON_M, asOf: AS_OF, load, goalTimeS: 5400, safetyHoldActive: true });
    expect(held.onHold).toBe(true);
    expect(held.intermediateTargets.map((t) => t.key)).not.toContain('do_reference_effort');
    expect(held.insufficiency.some((i) => i.key === 'on_hold')).toBe(true);
    const withData = predict({ efforts: tenK, targetDistanceM: HALF_MARATHON_M, asOf: AS_OF, load, safetyHoldActive: true });
    expect(withData.onHold).toBe(true);
    expect(withData.confidence.level).toBe('medium'); // no High while a hold is active
    expect(withData.assumptions.some((a) => a.key === 'on_hold')).toBe(true);
    expect(predict({ efforts: tenK, targetDistanceM: HALF_MARATHON_M, asOf: AS_OF, load }).onHold).toBe(false);
  });
});
