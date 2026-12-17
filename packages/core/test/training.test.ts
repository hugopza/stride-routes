import { describe, expect, it } from 'vitest';
import { generatePlan, phaseForDate, strengthWindows, taperDaysFor } from '../src/training';
import { DEFAULT_STRENGTH_SPLIT, SESSION_LIBRARY, buildRunSession } from '../src/library';
import { validatePlan } from '../src/validator';
import { deriveFitnessProfile } from '../src/fitness';
import { computeLoad } from '../src/load';
import { mergeRules } from '../src/rules';
import { addDays, diffDays, weekdayOf } from '../src/dates';
import type { PlanInput, PlanItem, PlanVersion, RunSessionType } from '../src/types';
import { AVAIL_A, AVAIL_B, PREFS_A, PREFS_B, TODAY, classify, levelHistory, planInput, run, strength, syntheticHistory } from './fixtures';

const runs = (p: PlanVersion) => p.items.filter((i) => i.kind === 'run');
const strengths = (p: PlanVersion) => p.items.filter((i) => i.kind === 'strength');
const on = (p: PlanVersion, date: string) => p.items.filter((i) => i.date === date);
const week = (p: PlanVersion, n: number) => p.items.filter((i) => i.date >= addDays(p.startDate, 7 * n) && i.date <= addDays(p.startDate, 7 * n + 6));
const quality = (items: PlanItem[]) => items.filter((i) => i.kind === 'run' && i.isHard && i.sessionType !== 'long');
const noErrors = (p: PlanVersion, input: PlanInput) => expect(validatePlan(p, { ...input }).errors.map((e) => `${e.ruleId} ${e.date} ${e.message}`)).toEqual([]);

describe('training: 14-day plan for synthetic user A (intermediate)', () => {
  const input = planInput();
  const plan = generatePlan(input);

  it('covers 14 days with versioned metadata and passes the validator', () => {
    expect(plan.startDate).toBe(TODAY);
    expect(plan.endDate).toBe(addDays(TODAY, 13));
    expect(plan).toMatchObject({ version: 1, parentId: null, engineVersion: '0.6.1', rulesVersion: '0.6.0', timezone: 'Europe/Madrid', reason: 'initial' });
    for (let d = 0; d < 14; d++) expect(on(plan, addDays(TODAY, d)).length).toBeGreaterThan(0);
    const v = validatePlan(plan, { ...input });
    expect(v.ok).toBe(true);
    expect(v.errors).toEqual([]);
    expect(v.warnings).toEqual([]);
    expect(v.blockedBySafety).toEqual([]);
  });
  it('every item explains itself (Catalan reasons with keys) and has a stable id', () => {
    for (const i of plan.items) {
      expect(i.id).toBe(`${i.date}:${i.kind}`);
      expect(i.reasons.length).toBeGreaterThan(0);
      for (const r of i.reasons) {
        expect(r.key).toMatch(/^[a-z0-9_.]+$/);
        expect(r.text.length).toBeGreaterThan(5);
      }
      expect(i.locked).toBe(false);
    }
  });
  it('PREF-001 template applied when no conflict: long run Friday, quality Tuesday, legs Wednesday', () => {
    for (const n of [0, 1]) {
      const w = week(plan, n);
      expect(w.filter((i) => i.sessionType === 'long').map((i) => i.weekday)).toEqual(['fri']);
      expect(quality(w).map((i) => i.weekday)).toEqual(['tue']);
      expect(w.find((i) => i.strength?.templateKey === 'legs_core')!.weekday).toBe('wed');
      expect(w.find((i) => i.strength?.templateKey === 'chest_triceps')!.weekday).toBe('mon');
      expect(w.find((i) => i.strength?.templateKey === 'back_biceps_core')!.weekday).toBe('sat');
    }
  });
  it('HEUR-011 default one quality per week; HEUR-012 long run easy', () => {
    for (const w of plan.summary.weeks) expect(w.hardCount).toBe(2); // 1 quality + 1 long
    for (const long of runs(plan).filter((i) => i.sessionType === 'long')) {
      expect(long.intensity).toBe('easy');
      expect(long.run!.rpe.max).toBeLessThanOrEqual(4);
      expect(long.run!.intensityMinutes.moderate + long.run!.intensityMinutes.high).toBe(0);
    }
  });
  it('HEUR-010 low intensity predominates by time', () => {
    for (const w of plan.summary.weeks) {
      expect(w.intensityShare!.low).toBeGreaterThanOrEqual(0.75);
      expect(w.intensityShare!.low + w.intensityShare!.moderate + w.intensityShare!.high).toBeCloseTo(1, 9);
    }
  });
  it('HEUR-013 keeps one rest day per week: Sunday (gym closed), nothing scheduled', () => {
    for (const n of [0, 1]) {
      expect(on(plan, addDays(TODAY, 6 + 7 * n)).map((i) => i.kind)).toEqual(['rest']);
      expect(plan.summary.weeks[n]!.restDays).toBeGreaterThanOrEqual(1);
    }
  });
  it('gym: 4–5 sessions, chest twice, all groups covered, closed days and opening hours respected', () => {
    for (const [n, w] of plan.summary.weeks.entries()) {
      expect(w.strengthCount).toBeGreaterThanOrEqual(4);
      expect(w.strengthCount).toBeLessThanOrEqual(5);
      expect(w.muscleGroupCounts.chest).toBe(2);
      for (const g of ['legs', 'back', 'shoulders', 'arms', 'core'] as const) expect(w.muscleGroupCounts[g]).toBeGreaterThanOrEqual(1);
      const items = week(plan, n).filter((i) => i.kind === 'strength');
      expect(items.some((i) => i.weekday === 'sun')).toBe(false);
      expect(items.find((i) => i.weekday === 'sat')!.window!.endMin).toBeLessThanOrEqual(14 * 60);
    }
    for (const s of strengths(plan)) {
      expect(s.window!.startMin).toBeGreaterThanOrEqual(s.weekday === 'sat' ? 9 * 60 : 18 * 60);
      for (const e of s.strength!.exercises) {
        expect(e.sets).toBeGreaterThanOrEqual(2);
        expect(e.reps.min).toBeLessThanOrEqual(e.reps.max);
        expect(e.rir).toBeGreaterThanOrEqual(1);
        expect(e.loadKg ?? null).toBeNull(); // loads are optional, never invented
      }
    }
  });
  it('HEUR-040 no failure prescriptions on legs: controlled (moderate) with RIR ≥ 3, away from hard runs', () => {
    const legs = strengths(plan).filter((s) => s.legsLoad !== 'none');
    expect(legs).toHaveLength(2);
    for (const s of legs) {
      expect(s.legsLoad).toBe('moderate');
      for (const e of s.strength!.exercises.filter((x) => x.muscleGroup === 'legs')) expect(e.rir).toBeGreaterThanOrEqual(3);
      const near = [...on(plan, s.date), ...on(plan, addDays(s.date, 1))].filter((i) => i.kind === 'run');
      expect(near.some((i) => i.isHard)).toBe(false);
    }
  });
  it('SAFE-004 hard sessions are at least three days apart (36 h / 48 h end → start at day level)', () => {
    const hard = plan.items.filter((i) => i.isHard).map((i) => i.date);
    for (let k = 1; k < hard.length; k++) expect(diffDays(hard[k]!, hard[k - 1]!)).toBeGreaterThanOrEqual(3);
  });
  it('doubles are occasional and never on long-run or test days; items never overlap', () => {
    for (const n of [0, 1]) {
      const doubles = [...new Set(week(plan, n).map((i) => i.date))].filter((d) => on(plan, d).some((i) => i.kind === 'run') && on(plan, d).some((i) => i.kind === 'strength'));
      expect(doubles.length).toBeLessThanOrEqual(2);
      for (const d of doubles) expect(on(plan, d).some((i) => i.sessionType === 'long' || i.sessionType === 'test')).toBe(false);
    }
    for (const i of plan.items.filter((x) => x.kind === 'run' || x.kind === 'strength')) {
      expect(i.window!.endMin - i.window!.startMin).toBe(i.durationMin);
      for (const o of on(plan, i.date).filter((x) => x !== i && x.window)) expect(i.window!.endMin <= o.window!.startMin || o.window!.endMin <= i.window!.startMin).toBe(true);
    }
  });
});

describe('training: progression from completed runs', () => {
  it('weekly distance grows in small steps from the usual recent week', () => {
    const input = planInput();
    const plan = generatePlan(input);
    const base = input.load.usualWeeklyRunDistanceM;
    expect(plan.summary.baseWeeklyDistanceM).toBe(base);
    expect(plan.summary.weeks[0]!.runDistanceM).toBeLessThanOrEqual(base * 1.1 + 1);
    expect(plan.summary.weeks[0]!.runDistanceM).toBeGreaterThan(base * 0.9);
    expect(plan.summary.weeks[1]!.runDistanceM).toBeLessThanOrEqual(base * 1.21 + 1);
  });
  it('HEUR-015 ceiling uses completed runs only: planned runs never raise it', () => {
    const input = planInput();
    const plan = generatePlan(input);
    const ceiling = input.load.longestRun30d!.distanceM * 1.1;
    // Only a later long run may count on the planned one before it, one step, and it says that it is provisional.
    for (const r of week(plan, 0).filter((i) => i.kind === 'run')) expect(r.distanceM!).toBeLessThanOrEqual(ceiling);
    const first = week(plan, 0).find((i) => i.sessionType === 'long')!.distanceM!;
    for (const r of week(plan, 1).filter((i) => i.kind === 'run')) {
      if (r.distanceM! <= ceiling) continue;
      expect(r.sessionType).toBe('long');
      expect(r.distanceM!).toBeLessThanOrEqual(first * 1.1);
      expect(r.reasons.map((x) => x.key)).toContain('long_provisional');
    }
    expect(Math.max(...week(plan, 1).map((i) => i.distanceM ?? 0))).toBeGreaterThan(input.load.longestRun30d!.distanceM);
    // and the validator raises at most a notice, on a provisional long run only
    const alerts = validatePlan(plan, { ...input }).violations.filter((v) => v.ruleId === 'SAFE-002');
    expect(alerts.every((v) => v.severity === 'info')).toBe(true);
    for (const id of alerts.flatMap((v) => v.itemIds)) expect(plan.items.find((i) => i.id === id)!.reasons.map((x) => x.key)).toContain('long_provisional');
    const wider = generatePlan(input, mergeRules({ training: { longRun: { stepPct: 5 } } }));
    for (const r of week(wider, 0).filter((i) => i.kind === 'run')) expect(r.distanceM!).toBeLessThanOrEqual(input.load.longestRun30d!.distanceM * 1.05);
  });
  it('PREF-020 range never forces a spike: the goal time does not inflate volume', () => {
    const easy = generatePlan(planInput({ goal: { raceDate: addDays(TODAY, 80), distanceM: 21097.5, targetTimeS: 7200 } }, 'novice'));
    const ambitious = generatePlan(planInput({ goal: { raceDate: addDays(TODAY, 80), distanceM: 21097.5, targetTimeS: 4800 } }, 'novice'));
    expect(ambitious.summary.weeks.map((w) => w.runDistanceM)).toEqual(easy.summary.weeks.map((w) => w.runDistanceM));
  });
  it('different levels: beginner starts prudently, by RPE, with no quality', () => {
    const input = planInput({}, 'beginner');
    const plan = generatePlan(input);
    expect(input.load.longestRun30d).toBeNull();
    for (const [n, w] of plan.summary.weeks.entries()) {
      expect(w.runDistanceM).toBeLessThanOrEqual(9000 * Math.pow(1.1, n));
      expect(w.runCount).toBe(3);
    }
    for (const r of runs(plan)) {
      expect(r.distanceM!).toBeLessThanOrEqual(5000);
      expect(r.run!.paceSPerKm).toBeNull();
      expect(r.run!.rpe.max).toBeLessThanOrEqual(4);
      expect(r.sessionType === 'easy' || r.sessionType === 'long').toBe(true);
    }
    expect(plan.summary.notes.map((n) => n.key)).toEqual(expect.arrayContaining(['paces_rpe_only', 'quality_needs_base']));
    noErrors(plan, input);
  });
  it('different levels: novice gets 3 easy-only run days; advanced gets 4 with quality', () => {
    const novice = generatePlan(planInput({}, 'novice'));
    expect(novice.summary.runDaysPerWeek).toBe(3);
    expect(quality(novice.items)).toEqual([]);
    const advIn = planInput({}, 'advanced');
    const advanced = generatePlan(advIn);
    expect(advanced.summary.runDaysPerWeek).toBe(4);
    expect(quality(advanced.items)).toHaveLength(2);
    expect(advanced.summary.weeks[0]!.runDistanceM).toBeGreaterThan(50000);
    noErrors(advanced, advIn);
  });
  it('running days go 3 → 4 only when the current frequency is tolerated', () => {
    const tolerated = generatePlan(planInput());
    expect(tolerated.summary.runDaysPerWeek).toBe(4);
    expect(tolerated.summary.notes.some((n) => n.key === 'run_days_up')).toBe(true);
    expect(generatePlan(planInput({ checkIns: [{ date: TODAY, fatigue: 5 }] })).summary.runDaysPerWeek).toBe(3);
    expect(generatePlan(planInput({ preferences: { ...PREFS_A, runDaysPerWeek: { min: 3, max: 3 } } })).summary.runDaysPerWeek).toBe(3);
  });
  it('with a fitness profile, sessions carry pace ranges from the current form (not the goal)', () => {
    const acts = classify(levelHistory('intermediate', addDays(TODAY, -1)), TODAY);
    const fitness = deriveFitnessProfile(acts, addDays(TODAY, -1));
    const plan = generatePlan(planInput({ fitness }));
    const easyRange = fitness.paceRanges.find((r) => r.zone === 'easy')!.paceSPerKm!;
    const q = quality(plan.items)[0]!;
    expect(q.run!.blocks.every((b) => b.paceSPerKm !== null)).toBe(true);
    expect(runs(plan).find((r) => r.sessionType === 'easy')!.run!.paceSPerKm).toEqual(easyRange);
    expect(easyRange.min).toBeGreaterThan(5400 / 21.0975);
    expect(plan.summary.notes.some((n) => n.key === 'paces_rpe_only')).toBe(false);
  });
});

describe('training: phases and taper', () => {
  const goal = { raceDate: '2031-06-01', distanceM: 21097.5 };
  it('phases are computed backwards from the race date', () => {
    expect(phaseForDate('2031-06-02', goal)).toBe('post_race');
    expect(phaseForDate('2031-06-01', goal)).toBe('taper');
    expect(phaseForDate('2031-05-22', goal)).toBe('taper'); // 10 days
    expect(phaseForDate('2031-05-21', goal)).toBe('specific');
    expect(phaseForDate('2031-04-24', goal)).toBe('specific'); // 10 + 28
    expect(phaseForDate('2031-04-23', goal)).toBe('aerobic_development');
    expect(phaseForDate('2031-03-20', goal)).toBe('aerobic_development'); // 10 + 28 + 35
    expect(phaseForDate('2031-03-19', goal)).toBe('base');
    expect(phaseForDate('2031-03-19', null)).toBe('base');
  });
  it('HEUR-020 taper length 10–14 days, individualised by volume and configurable (7–21)', () => {
    expect(taperDaysFor(15000)).toBe(10);
    expect(taperDaysFor(30000)).toBe(12);
    expect(taperDaysFor(45000)).toBe(14);
    expect(phaseForDate('2031-05-18', goal, 45000)).toBe('taper');
    expect(phaseForDate('2031-05-18', goal, 15000)).toBe('specific');
    expect(taperDaysFor(45000, mergeRules({ training: { phases: { taperMinDays: 7, taperMaxDays: 21 } } }))).toBe(21);
  });
  it('quality type follows the phase', () => {
    const types = (raceInDays: number) =>
      quality(generatePlan(planInput({ goal: { raceDate: addDays(TODAY, raceInDays), distanceM: 21097.5 }, preferences: { ...PREFS_A, allowTests: false } })).items)
        .map((r) => r.sessionType)
        .sort();
    // Strategy D: capacity work first, tempo with a faster session now and then.
    for (const far of [120, 70]) for (const t of types(far)) expect(['tempo', 'intervals'], `${far}`).toContain(t);
    expect(types(28)).toContain('hm_specific'); // race block: from the week after the test
  });
});

describe('training: race in less than 14 days', () => {
  const raceDate = addDays(TODAY, 9); // Wednesday of week 2
  const input = planInput({ goal: { raceDate, distanceM: 21097.5, targetTimeS: 5700, name: 'Mitja sintètica' } });
  const plan = generatePlan(input);

  it('race item on race day, alone and locked; rest the day before', () => {
    const day = on(plan, raceDate);
    expect(day).toHaveLength(1);
    expect(day[0]).toMatchObject({ kind: 'race', sessionType: 'race', distanceM: 21097.5, locked: true, title: 'Mitja sintètica', durationMin: 95 });
    expect(on(plan, addDays(raceDate, -1)).map((i) => i.kind)).toEqual(['rest']);
    expect(plan.summary.daysToRace).toBe(9);
    noErrors(plan, input);
  });
  it('HEUR-020 keeps race-pace stimulus with reduced volume; no test in final 7 days', () => {
    const before = plan.items.filter((i) => i.date < raceDate);
    expect(before.some((i) => i.sessionType === 'taper')).toBe(true);
    expect(before.some((i) => i.sessionType === 'test')).toBe(false);
    expect(before.every((i) => i.phase === 'taper')).toBe(true);
    const base = input.load.weeklyAvgRunDistanceM;
    expect(plan.summary.weeks[0]!.runDistanceM).toBeLessThanOrEqual(base * 0.75 + 1);
    const finalWeek = runs(plan).filter((r) => diffDays(raceDate, r.date) > 0 && diffDays(raceDate, r.date) <= 7);
    expect(finalWeek.reduce((a, r) => a + r.distanceM!, 0)).toBeLessThanOrEqual(base * 0.6);
  });
  it('no hard sessions in the last 3 days, no strength in the last 2, no leg work in the last 7', () => {
    for (const i of plan.items) {
      const d = diffDays(raceDate, i.date);
      if (d > 0 && d <= 3) expect(i.kind === 'run' && i.isHard).toBe(false);
      if (d >= 0 && d <= 2) expect(i.kind).not.toBe('strength');
      if (d >= 0 && d <= 7 && i.kind === 'strength') expect(i.legsLoad).toBe('none');
      if (d > 7 && i.kind === 'strength' && i.legsLoad !== 'none') expect(i.legsLoad).toBe('light');
    }
  });
  it('the race exceeding the longest completed run is an informational alert that never blocks it', () => {
    const v = validatePlan(plan, { ...input });
    const alert = v.infos.find((x) => x.ruleId === 'SAFE-002' && x.date === raceDate)!;
    expect(alert.severity).toBe('info');
    expect(alert.message).toContain('+30–100 %');
    expect(v.ok).toBe(true);
  });
  it('after the race: two rest days, then recovery only', () => {
    expect(on(plan, addDays(raceDate, 1)).map((i) => i.kind)).toEqual(['rest']);
    expect(on(plan, addDays(raceDate, 2)).map((i) => i.kind)).toEqual(['rest']);
    const after = plan.items.filter((i) => i.date > addDays(raceDate, 2));
    expect(after.every((i) => i.phase === 'post_race')).toBe(true);
    expect(after.some((i) => i.isHard)).toBe(false);
    for (const r of after.filter((i) => i.kind === 'run')) expect(r.sessionType).toBe('recovery');
  });
  it('race tomorrow and race today', () => {
    for (const offset of [0, 1]) {
      const inp = planInput({ goal: { raceDate: addDays(TODAY, offset), distanceM: 21097.5 } });
      const p = generatePlan(inp);
      expect(on(p, addDays(TODAY, offset)).map((i) => i.kind)).toEqual(['race']);
      noErrors(p, inp);
    }
  });
  it('race already passed: post-race phase, no hard sessions, no race item', () => {
    const inp = planInput({ goal: { raceDate: addDays(TODAY, -10), distanceM: 21097.5 } });
    const p = generatePlan(inp);
    expect(p.items.some((i) => i.kind === 'race')).toBe(false);
    expect(p.items.every((i) => i.phase === 'post_race')).toBe(true);
    expect(p.items.some((i) => i.isHard)).toBe(false);
    expect(p.summary.daysToRace).toBe(-10);
    expect(p.summary.weeks[0]!.runDistanceM).toBeLessThanOrEqual(inp.load.weeklyAvgRunDistanceM * 0.4 + 1);
    noErrors(p, inp);
  });
});

describe('training: safety holds and stop/return paths (rules v0.2.0)', () => {
  const base = generatePlan(planInput());
  const lockedLong: PlanItem = { ...base.items.find((i) => i.sessionType === 'long')!, locked: true };
  const lockedEasy: PlanItem = { ...base.items.find((i) => i.sessionType === 'easy')!, locked: true };

  it('SAFE-001 tier R suspends easy and locked sessions', () => {
    const raceDate = addDays(TODAY, 9);
    const input = planInput({ checkIns: [{ date: addDays(TODAY, -3), symptoms: ['chest_pain'] }], lockedItems: [lockedLong, lockedEasy], goal: { raceDate, distanceM: 21097.5 } });
    const plan = generatePlan(input);
    const live = plan.items.filter((i) => i.blockedBySafety !== true);
    expect(live.every((i) => i.kind === 'rest')).toBe(true);
    // locked sessions and the locked race are shown as suspended, never as recommendations
    const suspended = plan.items.filter((i) => i.blockedBySafety === true).map((i) => i.id).sort();
    expect(suspended).toEqual([lockedEasy.id, lockedLong.id, `${raceDate}:race`].sort());
    expect(plan.advisories[0]!.key).toBe('stop_and_seek_urgent_evaluation');
    expect(plan.advisories[0]!.text).toContain('112');
    expect(plan.summary.notes.some((n) => n.key === 'locked_suspended_for_safety')).toBe(true);
    expect(plan.summary.weeks.every((w) => w.runCount === 0 && w.runDistanceM === 0 && w.strengthCount === 0)).toBe(true);
    const v = validatePlan(plan, { ...input });
    expect(v.errors).toEqual([]);
    expect(v.blockedBySafety).toEqual(suspended);
  });
  it('SAFE-001 acknowledgement and lock acceptance do not clear tier R', () => {
    const flag = { date: addDays(TODAY, -3), symptoms: ['chest_pain' as const] };
    // later check-ins without attested clearance, config changes and locks change nothing
    const input = planInput({ checkIns: [flag, { date: addDays(TODAY, -1), fatigue: 1, sleepHours: 9, notes: 'OK' }], lockedItems: [lockedEasy] });
    const rules = mergeRules({ load: { pain: { acutePainNrs: 5 }, checkInLookbackDays: 3 } });
    expect(runs(generatePlan(input, rules)).every((r) => r.blockedBySafety === true)).toBe(true);
    // a hand-made plan that keeps the locked session as recommended is blocked, not acceptable
    const forced: PlanVersion = { ...base, items: base.items.map((i) => (i.id === lockedEasy.id ? lockedEasy : i)) };
    const v = validatePlan(forced, { ...input });
    expect(v.ok).toBe(false);
    expect(v.errors.every((e) => e.ruleId === 'SAFE-001')).toBe(true);
    expect(v.blockedBySafety).toContain(lockedEasy.id);
    // only attested medical clearance lifts the hold
    const cleared = planInput({ checkIns: [flag, { date: TODAY, medicalClearance: true }] });
    expect(runs(generatePlan(cleared)).length).toBeGreaterThan(0);
  });
  it('SAFE-008 confusion suppresses fluid advice and suspends exercise', () => {
    const input = planInput({ checkIns: [{ date: TODAY, symptoms: ['confusion'] }] });
    const plan = generatePlan(input);
    expect(plan.items.every((i) => i.kind === 'rest')).toBe(true);
    expect(plan.advisories.map((a) => a.key)).toEqual(expect.arrayContaining(['stop_and_seek_urgent_evaluation', 'no_fluid_advice']));
    noErrors(plan, input);
  });
  it('SAFE-008 fever requires 24h symptom-free before return', () => {
    const fever = { date: addDays(TODAY, -1), illnessSymptoms: ['fever' as const] };
    const held = planInput({ checkIns: [fever, { date: TODAY, fatigue: 1 }] });
    const heldPlan = generatePlan(held);
    expect(heldPlan.items.every((i) => i.kind === 'rest')).toBe(true);
    expect(heldPlan.items[0]!.reasons[0]!.ruleId).toBe('SAFE-008');
    expect(heldPlan.advisories.some((a) => a.key === 'illness_rest')).toBe(true);
    noErrors(heldPlan, held);
    // symptom-free attested ≥ 24 h later → easy-only, shortened return of 3 days
    const back = planInput({ checkIns: [{ date: addDays(TODAY, -2), illnessSymptoms: ['fever'] }, { date: TODAY, symptomFree: true }] });
    const plan = generatePlan(back);
    const usual = back.load.last28.runMinutes / back.load.last28.runCount;
    const early = runs(plan).filter((r) => r.date <= addDays(TODAY, 2));
    expect(early.length).toBeGreaterThan(0);
    for (const r of early) {
      expect(r.isHard).toBe(false);
      expect(r.durationMin).toBeLessThanOrEqual(usual * 0.5);
    }
    // the missed quality session is not compensated in the return week
    expect(quality(week(plan, 0))).toEqual([]);
    noErrors(plan, back);
  });
  it('SAFE-008 no same-day return after heat exhaustion', () => {
    const input = planInput({ checkIns: [{ date: TODAY, heatSymptoms: true }], lockedItems: [{ ...lockedEasy, id: `${TODAY}:run`, date: TODAY, weekday: 'mon' }] });
    const plan = generatePlan(input);
    expect(on(plan, TODAY).filter((i) => i.blockedBySafety !== true).map((i) => i.kind)).toEqual([]);
    expect(on(plan, TODAY).every((i) => i.blockedBySafety === true)).toBe(true);
    expect(on(plan, addDays(TODAY, 1)).some((i) => i.isHard)).toBe(false);
    noErrors(plan, input);
    // the pause waits for the runner; with both answers the next day, the week is there again
    expect(runs(plan).filter((r) => r.date > TODAY && r.blockedBySafety !== true)).toEqual([]);
    const next = addDays(TODAY, 1);
    const back = planInput({ startDate: next, checkIns: [{ date: TODAY, heatSymptoms: true }, { date: next, heatReturn: { symptomFree: true, conditionsOk: true } }] });
    expect(runs(generatePlan(back)).length).toBeGreaterThan(0);
    // a plan that still trains that day is an error
    const v = validatePlan(base, { ...input });
    expect(v.errors.some((e) => e.ruleId === 'SAFE-008' && e.date === TODAY)).toBe(true);
  });
  it('SAFE-001 tier S: no running at all until the re-check; strength continues with light legs', () => {
    const input = planInput({ checkIns: [{ date: TODAY, pain: { location: 'genoll', severity: 2, altersGait: true } }] });
    const plan = generatePlan(input);
    expect(runs(plan)).toEqual([]);
    expect(strengths(plan).length).toBeGreaterThan(0);
    expect(strengths(plan).find((s) => s.legsLoad !== 'none')!.legsLoad).toBe('light');
    expect(plan.advisories.some((a) => a.key === 'stop_session_acute_pain')).toBe(true);
    noErrors(plan, input);
    expect(validatePlan(base, { ...input }).errors.some((e) => e.ruleId === 'SAFE-001')).toBe(true);
  });
  it('SAFE-001 return path: easy test runs of at most 20 min, quality and tests paused', () => {
    const input = planInput({ checkIns: [{ date: addDays(TODAY, -3), pain: { location: 'genoll', severity: 5 } }, { date: TODAY, walkingPainFree: true }] });
    const plan = generatePlan(input);
    expect(runs(plan).length).toBeGreaterThan(0);
    for (const r of runs(plan)) {
      expect(r.durationMin).toBeLessThanOrEqual(20);
      expect(r.isHard).toBe(false);
      expect(r.sessionType).toBe('easy');
    }
    noErrors(plan, input);
  });
  it('SAFE-001 tier P: evaluation advice, no hard sessions, no progression; easy running allowed', () => {
    const checkIns = [-4, -2, 0].map((d) => ({ date: addDays(TODAY, d), pain: { location: 'genoll', severity: 3 } }));
    const input = planInput({ checkIns });
    const plan = generatePlan(input);
    expect(plan.advisories.some((a) => a.key === 'seek_professional_evaluation')).toBe(true);
    expect(week(plan, 0).some((i) => i.isHard)).toBe(false);
    expect(runs(plan).length).toBeGreaterThan(0);
    expect(plan.summary.weeks[1]!.runDistanceM).toBeLessThanOrEqual(input.load.weeklyAvgRunDistanceM);
    for (const r of runs(plan)) expect(r.distanceM!).toBeLessThanOrEqual(input.load.longestRun30d!.distanceM);
    expect(plan.summary.notes.some((n) => n.key === 'progression_frozen')).toBe(true);
    noErrors(plan, input);
  });
});

describe('training: fatigue, unexpected efforts and breaks', () => {
  it('leg fatigue: hard sessions postponed and leg strength lightened', () => {
    const input = planInput({ checkIns: [{ date: TODAY, legFatigue: 5 }] });
    const plan = generatePlan(input);
    for (const i of plan.items.filter((x) => x.date <= addDays(TODAY, 2))) expect(i.isHard).toBe(false);
    // leg work inside the fatigue window is either moved out of it or done light
    for (const s of strengths(plan).filter((x) => x.legsLoad !== 'none' && x.date <= addDays(TODAY, 3))) expect(s.legsLoad).toBe('light');
    expect(strengths(plan).some((x) => x.legsLoad !== 'none')).toBe(true);
    expect(week(plan, 1).filter((i) => i.isHard).length).toBe(2); // the second week is back to normal
    noErrors(plan, input);
  });
  it('missing check-ins never change the plan', () => {
    const a = generatePlan(planInput({ checkIns: [] }));
    expect(generatePlan(planInput({ checkIns: undefined })).items).toEqual(a.items);
    expect(generatePlan(planInput({ checkIns: [{ date: addDays(TODAY, -1), fatigue: 2, sleepHours: 8 }] })).items).toEqual(a.items);
  });
  it('unexpected max test yesterday: nothing hard for the next days, and no new test', () => {
    const history = [
      ...levelHistory('intermediate', addDays(TODAY, -1)).filter((r) => r.declaredKind !== 'test'),
      run(addDays(TODAY, -1), 5, '0:00', { avgPace: null, movingTime: '22:10', declaredKind: 'test', declaredEffort: 'max_test', rpe: 10 }),
    ];
    const load = computeLoad(classify(history, TODAY), addDays(TODAY, -1));
    expect(load.lastMaxTestDate).toBe(addDays(TODAY, -1));
    const input = planInput({ load });
    const plan = generatePlan(input);
    for (const i of plan.items.filter((x) => x.date <= addDays(TODAY, 1))) expect(i.isHard).toBe(false);
    expect(plan.items.some((i) => i.sessionType === 'test')).toBe(false);
    noErrors(plan, input);
  });
  it('max test is scheduled only when due, replaces the quality session, and HEUR-013 test cannot displace rest', () => {
    const history = levelHistory('intermediate', addDays(TODAY, -1)).filter((r) => r.declaredKind !== 'test');
    const load = computeLoad(classify(history, TODAY), addDays(TODAY, -1));
    const input = planInput({ load, goal: null });
    const plan = generatePlan(input);
    const tests = plan.items.filter((i) => i.sessionType === 'test');
    expect(tests).toHaveLength(1);
    const test = tests[0]!;
    const w = Math.floor(diffDays(test.date, TODAY) / 7);
    expect(quality(week(plan, w))).toEqual([test]);
    expect(test.run!.blocks[0]).toMatchObject({ workDistanceM: 5000, zone: 'test' });
    expect(on(plan, test.date).some((i) => i.kind === 'strength')).toBe(false);
    for (const back of [1, 2]) expect(on(plan, addDays(test.date, -back)).some((i) => i.kind === 'strength' && i.legsLoad === 'heavy')).toBe(false);
    expect(plan.summary.weeks[w]!.restDays).toBeGreaterThanOrEqual(1);
    noErrors(plan, input);
    const noTests = generatePlan({ ...input, preferences: { ...PREFS_A, allowTests: false } });
    expect(noTests.items.some((i) => i.sessionType === 'test')).toBe(false);
  });
  it('heavy legs logged yesterday: the planner does not start with a hard run', () => {
    const history = [...levelHistory('intermediate', addDays(TODAY, -1)), strength(addDays(TODAY, -1), { muscleGroups: ['legs'], legsLoad: 'heavy' })];
    const load = computeLoad(classify(history, TODAY), addDays(TODAY, -1));
    expect(load.lastHardDate).toBe(addDays(TODAY, -1));
    const input = planInput({ load });
    const plan = generatePlan(input);
    expect(on(plan, TODAY).some((i) => i.isHard)).toBe(false);
    noErrors(plan, input);
  });
  it('HEUR-022 requires confirmed inactivity; HEUR-022 unknown gap downgrades next session', () => {
    const asOf = addDays(TODAY, -11);
    const load = computeLoad(classify(syntheticHistory(asOf, { weeks: 6, weeklyKm: 30, runsPerWeek: 3 }), TODAY), addDays(TODAY, -1));
    expect(load.unknownGap).toBe(true);
    expect(load.restDays7).toBe(0); // a gap is never assumed to be rest
    const input = planInput({ load });
    const plan = generatePlan(input);
    expect(plan.summary.notes.some((n) => n.key === 'unknown_gap')).toBe(true);
    expect(plan.summary.notes.some((n) => n.key === 'rebaseline')).toBe(false);
    expect(week(plan, 0).some((i) => i.isHard)).toBe(false);
    for (const r of runs(plan)) expect(r.distanceM!).toBeLessThanOrEqual(load.longestRun30d?.distanceM ?? 5000);
    expect(plan.summary.runDaysPerWeek).toBe(3);
    noErrors(plan, input);
  });
  it('HEUR-022 confirmed break: return week ≤ 70 % of pre-break volume and longest run; HEUR-015 post-break ceiling ignores pre-break runs', () => {
    // catalog example: pre-break mean 30 km/week, longest 16 km, 10 confirmed days off
    const input = planInput({ confirmedInactivity: [{ from: addDays(TODAY, -10), to: addDays(TODAY, -1), preBreakWeeklyM: 30000, preBreakLongestM: 16000 }] });
    const plan = generatePlan(input);
    expect(plan.summary.notes.some((n) => n.key === 'rebaseline')).toBe(true);
    expect(plan.summary.weeks[0]!.runDistanceM).toBeLessThanOrEqual(21000);
    expect(quality(week(plan, 0))).toEqual([]);
    for (const r of runs(plan)) expect(r.distanceM!).toBeLessThanOrEqual(11200); // 0.7 × 16 km, not 16 km × 1.10
    expect(plan.summary.notes.some((n) => n.key === 'run_days_up')).toBe(false);
    noErrors(plan, input);
    // a confirmed break shorter than disruptionDays → normal planning
    const short = generatePlan(planInput({ confirmedInactivity: [{ from: addDays(TODAY, -4), to: addDays(TODAY, -1) }] }));
    expect(short.items).toEqual(generatePlan(planInput()).items);
  });
});

describe('training: availability and preferences', () => {
  it('user B: no session on unavailable days, no gym at weekends, no doubles, long run on Sunday', () => {
    const input = planInput({ availability: AVAIL_B, preferences: PREFS_B, goal: null }, 'novice');
    const plan = generatePlan(input);
    for (const i of plan.items) {
      if (i.weekday === 'wed') expect(i.kind).toBe('rest');
      if (i.weekday === 'sat' || i.weekday === 'sun') expect(i.kind).not.toBe('strength');
      if (i.kind === 'run' && i.weekday === 'fri') expect(i.durationMin).toBeLessThanOrEqual(60);
    }
    for (let d = 0; d < 14; d++) {
      const kinds = on(plan, addDays(TODAY, d)).map((i) => i.kind);
      expect(kinds.includes('run') && kinds.includes('strength')).toBe(false);
    }
    expect(runs(plan).filter((r) => r.sessionType === 'long').every((r) => r.weekday === 'sun')).toBe(true);
    expect(plan.items.every((i) => i.phase === 'base')).toBe(true);
    for (const w of plan.summary.weeks) expect(w.strengthCount).toBeLessThanOrEqual(3);
    noErrors(plan, input);
  });
  it('strength windows are the intersection of personal time and gym hours', () => {
    expect(strengthWindows(AVAIL_A.sat)).toEqual([{ startMin: 540, endMin: 840 }]);
    expect(strengthWindows(AVAIL_A.sun)).toEqual([]);
    expect(strengthWindows({ windows: [{ startMin: 600, endMin: 900 }], gymOpen: true, gymWindows: [{ startMin: 420, endMin: 660 }, { startMin: 840, endMin: 1320 }] })).toEqual([
      { startMin: 600, endMin: 660 },
      { startMin: 840, endMin: 900 },
    ]);
  });
  it('date-specific availability override: a closed day becomes rest and the long run moves or is skipped', () => {
    const friday = addDays(TODAY, 4);
    const input = planInput({ availabilityOverrides: { [friday]: { windows: [], gymOpen: false } } });
    const plan = generatePlan(input);
    expect(on(plan, friday).map((i) => i.kind)).toEqual(['rest']);
    expect(week(plan, 0).filter((i) => i.sessionType === 'long').every((i) => i.weekday !== 'fri')).toBe(true);
    expect(week(plan, 1).find((i) => i.sessionType === 'long')!.weekday).toBe('fri');
    noErrors(plan, input);
  });
  it('short windows shorten sessions instead of overflowing', () => {
    const short = { windows: [{ startMin: 420, endMin: 455 }], gymOpen: true };
    const input = planInput({ availability: { ...AVAIL_A, mon: short, tue: short, wed: short, thu: short, fri: short } });
    const plan = generatePlan(input);
    for (const i of plan.items.filter((x) => ['mon', 'tue', 'wed', 'thu', 'fri'].includes(x.weekday) && x.kind !== 'rest')) expect(i.durationMin).toBeLessThanOrEqual(35);
    noErrors(plan, input);
  });
  it('PREF-002 locked sessions are kept verbatim and the rest is planned around them', () => {
    const base = generatePlan(planInput());
    const thursday = addDays(TODAY, 3);
    const locked: PlanItem = { ...base.items.find((i) => i.sessionType === 'long')!, id: `${thursday}:run`, date: thursday, weekday: 'thu', locked: true };
    const input = planInput({ lockedItems: [locked] });
    const plan = generatePlan(input);
    expect(on(plan, thursday)).toEqual([locked]);
    expect(week(plan, 0).filter((i) => i.sessionType === 'long')).toHaveLength(1);
    for (const off of [-2, -1, 1, 2]) expect(on(plan, addDays(thursday, off)).some((i) => i.isHard)).toBe(false);
    noErrors(plan, input);
  });
  it('incomplete weeks: a 10-day horizon and a partial history still give a valid plan', () => {
    const load = computeLoad(classify([run(addDays(TODAY, -3), 6, '6:10'), run(addDays(TODAY, -6), 5, '6:10')], TODAY), addDays(TODAY, -1));
    const input = planInput({ horizonDays: 10, load });
    const plan = generatePlan(input);
    expect(plan.endDate).toBe(addDays(TODAY, 9));
    expect(plan.summary.weeks).toHaveLength(2);
    expect(plan.summary.weeks[1]!.endDate).toBe(addDays(TODAY, 9));
    expect(plan.summary.weeks[1]!.runCount).toBeLessThanOrEqual(2);
    expect(load.dataNotes.some((n) => n.key === 'partial_history')).toBe(true);
    for (const r of runs(plan)) expect(r.distanceM!).toBeLessThanOrEqual(6600);
    noErrors(plan, input);
  });
  it('gym preference 0 → no strength; custom split is honoured', () => {
    expect(strengths(generatePlan(planInput({ preferences: { ...PREFS_A, gymSessionsPerWeek: { min: 0, max: 0 } } })))).toEqual([]);
    const split = [{ ...DEFAULT_STRENGTH_SPLIT[3]!, preferredWeekday: 'tue' as const }, { ...DEFAULT_STRENGTH_SPLIT[0]!, preferredWeekday: 'thu' as const }];
    const custom = generatePlan(planInput({ preferences: { ...PREFS_A, gymSessionsPerWeek: { min: 2, max: 2 }, strengthSplit: split } }));
    expect(week(custom, 0).filter((i) => i.kind === 'strength')).toHaveLength(2);
    expect(week(custom, 0).filter((i) => i.kind === 'strength').map((i) => i.strength!.templateKey).sort()).toEqual([split[1]!.key, split[0]!.key].sort());
  });
});

describe('training: session library', () => {
  const types: RunSessionType[] = ['easy', 'goal_pace', 'recovery', 'long', 'tempo', 'intervals', 'progressive', 'hm_specific', 'test', 'taper'];
  it('has every session type with purpose, shortening criteria and adaptations', () => {
    expect(Object.keys(SESSION_LIBRARY).sort()).toEqual([...types].sort());
    for (const t of types) {
      const tpl = SESSION_LIBRARY[t];
      expect(tpl.purpose.text.length).toBeGreaterThan(10);
      expect(tpl.shortening.text.length).toBeGreaterThan(10);
      expect(tpl.adaptations.length).toBeGreaterThan(0);
      expect(tpl.rpe.min).toBeLessThanOrEqual(tpl.rpe.max);
    }
    expect(SESSION_LIBRARY.long.isHard).toBe(true);
    expect(SESSION_LIBRARY.taper.isHard).toBe(false);
    expect(SESSION_LIBRARY.easy.isHard).toBe(false);
  });
  it('builds every type with blocks and estimates; intensity minutes add up', () => {
    for (const t of types) {
      const s = buildRunSession(t, { easyPaceSPerKm: 360, targetDistanceM: 8000 })!;
      expect(s).not.toBeNull();
      expect(s.type).toBe(t);
      expect(s.estDistanceM).toBeGreaterThan(0);
      expect(s.estDurationMin).toBeGreaterThan(0);
      expect(s.blocks.length).toBeGreaterThan(0);
      const im = s.intensityMinutes;
      expect(Math.abs(im.low + im.moderate + im.high - s.estDurationMin)).toBeLessThanOrEqual(1);
    }
    const tempo = buildRunSession('tempo', { easyPaceSPerKm: 360 })!;
    expect(tempo.warmupMin).toBeGreaterThanOrEqual(10);
    expect(tempo.cooldownMin).toBeGreaterThan(0);
    expect(tempo.blocks[0]).toMatchObject({ zone: 'threshold', recoveryType: 'jog' });
    expect(tempo.intensityMinutes.moderate).toBeGreaterThan(0);
    const easy = buildRunSession('easy', { easyPaceSPerKm: 360, targetDistanceM: 8000 })!;
    expect(easy).toMatchObject({ estDistanceM: 8000, estDurationMin: 48, intensityMinutes: { low: 48, moderate: 0, high: 0 } });
  });
  it('respects time, distance and intensity limits by choosing a shorter variant, or none', () => {
    const full = buildRunSession('tempo', { easyPaceSPerKm: 360 })!;
    const short = buildRunSession('tempo', { easyPaceSPerKm: 360, maxMinutes: 45 })!;
    expect(short.estDurationMin).toBeLessThanOrEqual(45);
    expect(short.intensityMinutes.moderate).toBeLessThan(full.intensityMinutes.moderate);
    expect(buildRunSession('intervals', { easyPaceSPerKm: 360, maxNonLowMinutes: 10 })!.intensityMinutes.high).toBeLessThanOrEqual(10);
    expect(buildRunSession('tempo', { easyPaceSPerKm: 360, maxMinutes: 20 })).toBeNull();
    expect(buildRunSession('tempo', { easyPaceSPerKm: 360, maxDistanceM: 3000 })).toBeNull();
    expect(buildRunSession('easy', { easyPaceSPerKm: 360, targetDistanceM: 10000, maxMinutes: 30 })!.estDistanceM).toBe(5000);
    expect(buildRunSession('easy', { easyPaceSPerKm: 360, targetDistanceM: 1000 })).toBeNull();
  });
  it('uses fitness pace ranges when given, RPE-only otherwise', () => {
    const paces = { easy: { min: 340, max: 380 }, threshold: { min: 270, max: 285 } };
    const withPaces = buildRunSession('tempo', { easyPaceSPerKm: 360, paces })!;
    expect(withPaces.blocks[0]!.paceSPerKm).toEqual({ min: 270, max: 285 });
    expect(withPaces.paceSPerKm).toEqual({ min: 340, max: 380 });
    const rpeOnly = buildRunSession('tempo', { easyPaceSPerKm: 360 })!;
    expect(rpeOnly.blocks[0]!.paceSPerKm).toBeNull();
    expect(rpeOnly.blocks[0]!.rpe.min).toBeLessThanOrEqual(rpeOnly.blocks[0]!.rpe.max);
  });
  it('default strength split: chest twice, every group present, controlled legs, sets/reps/RIR defined', () => {
    const count = (g: string) => DEFAULT_STRENGTH_SPLIT.slice(0, 4).filter((t) => t.muscleGroups.includes(g as never)).length;
    expect(count('chest')).toBe(2);
    for (const g of ['legs', 'back', 'shoulders', 'arms', 'core']) expect(count(g)).toBeGreaterThanOrEqual(1);
    for (const tpl of DEFAULT_STRENGTH_SPLIT) {
      expect(tpl.exercises.length).toBeGreaterThanOrEqual(4);
      for (const e of tpl.exercises) {
        expect(e.sets).toBeGreaterThan(0);
        expect(e.rir).toBeGreaterThanOrEqual(1);
        // §1.4 classifier: no heavy marker on lower-body work (RIR ≥ 3, more than 6 reps)
        if (e.muscleGroup === 'legs') {
          expect(e.rir).toBeGreaterThanOrEqual(3);
          expect(e.reps.min).toBeGreaterThan(6);
        }
      }
    }
    expect(DEFAULT_STRENGTH_SPLIT.find((t) => t.key === 'legs_core')!.legsLoad).toBe('moderate');
  });
});

describe('race week with three runs a week', () => {
  it('keeps its short session at race pace: the race is one of the runs, it does not take the session away', () => {
    for (const ahead of [6, 13]) {
      const p = generatePlan(planInput({ goal: { raceDate: addDays(TODAY, ahead), distanceM: 21097.5, targetTimeS: 6300 }, preferences: { ...planInput().preferences, runDaysPerWeek: { min: 3, max: 3 } } }));
      const last = p.items.filter((i) => i.kind === 'run' && i.date > addDays(TODAY, ahead - 7) && i.date < addDays(TODAY, ahead));
      expect(last.filter((i) => i.isHard || i.sessionType === 'taper').length, `${ahead}`).toBe(1);
      expect(last.length, `${ahead}`).toBeGreaterThanOrEqual(2);
    }
  });
});

describe('gym templates after a rebuild in the middle of a week (engine 0.6.1)', () => {
  // Fictional user: three gym sessions a week, built-in split, gym open Monday to Saturday.
  const prefs = { ...PREFS_B, gymSessionsPerWeek: { min: 3, max: 3 } };
  const thu = addDays(TODAY, 3);
  const tue = addDays(TODAY, 1);
  const at = (startDate: string, priorItems: PlanItem[] = []) => generatePlan(planInput({ startDate, createdAt: `${startDate}T06:00:00Z`, preferences: prefs, priorItems }));
  const bare = at(thu);
  const firstKey = strengths(bare)[0]!.strength!.templateKey;
  /** The same session done on Tuesday, as an earlier version of the plan had it. */
  const done = (date: string, key: string): PlanItem => ({ ...strengths(bare).find((i) => i.strength!.templateKey === key)!, id: `${date}:strength`, date, weekday: weekdayOf(date) });
  const keysOf = (p: PlanVersion, from: string, to: string) => strengths(p).filter((i) => i.date >= from && i.date <= to).map((i) => i.strength!.templateKey);

  it('without what came before, Thursday starts with the template that was done on Tuesday', () => {
    expect(strengths(bare)[0]!.date < addDays(tue, 7)).toBe(true);
    expect(new Set(keysOf(bare, thu, addDays(thu, 6))).size).toBe(3);
  });

  it('with Tuesday in the prior items, that template is not repeated before the others', () => {
    const plan = at(thu, [done(tue, firstKey)]);
    const week0 = keysOf(plan, thu, addDays(thu, 6));
    expect(week0.length).toBe(keysOf(bare, thu, addDays(thu, 6)).length);
    expect(new Set(week0).size).toBe(week0.length);
    // Every other template comes first: Tuesday's one is the last of the week, a week later at the earliest.
    expect(week0[week0.length - 1]).toBe(firstKey);
    expect(strengths(plan).find((i) => i.strength!.templateKey === firstKey)!.date >= addDays(tue, 7)).toBe(true);
    // Strength is placed after the runs: not a metre of running changes.
    expect(runs(plan).map((i) => [i.date, i.distanceM, i.sessionType])).toEqual(runs(bare).map((i) => [i.date, i.distanceM, i.sessionType]));
  });

  it('the sessions done earlier in the week count: no seven days hold more than the week asks for', () => {
    const keys = [...new Set(strengths(bare).map((i) => i.strength!.templateKey))];
    const prior = [done(TODAY, keys[0]!), done(tue, keys[1]!), done(addDays(TODAY, 2), keys[2]!)];
    const plan = at(thu, prior);
    const all = [...prior, ...strengths(plan)].map((i) => i.date);
    for (let k = -6; k <= 6; k++) {
      const from = addDays(thu, k);
      expect(all.filter((d) => d >= from && d <= addDays(from, 6)).length, from).toBeLessThanOrEqual(3);
    }
    // Before 0.6.1 the plan put three more in Thursday to Sunday's window.
    expect(strengths(plan).filter((i) => i.date <= addDays(TODAY, 6)).length).toBe(0);
    expect(strengths(plan).length).toBeGreaterThan(0);
  });

  it('plans without strength in the seven days before them are laid out as before (output of 0.6.0)', () => {
    const brief = (p: PlanVersion) => [strengths(p).map((i) => `${i.date} ${i.strength!.templateKey}`), runs(p).map((i) => `${i.date} ${i.distanceM}`)];
    expect(brief(at(TODAY))).toEqual([
      ['2031-03-06 chest_back', '2031-03-07 legs_core_light', '2031-03-08 chest_shoulders_arms', '2031-03-13 chest_back', '2031-03-14 legs_core_light', '2031-03-15 chest_shoulders_arms'],
      ['2031-03-03 9800', '2031-03-05 8339', '2031-03-09 12300', '2031-03-10 8700', '2031-03-12 10479', '2031-03-16 12800'],
    ]);
    expect(brief(bare)).toEqual([
      ['2031-03-07 chest_back', '2031-03-08 chest_shoulders_arms', '2031-03-10 legs_core_light', '2031-03-14 chest_back', '2031-03-15 chest_shoulders_arms', '2031-03-17 legs_core_light'],
      ['2031-03-06 8339', '2031-03-09 12300', '2031-03-12 9800', '2031-03-13 10479', '2031-03-16 12800', '2031-03-19 8700'],
    ]);
  });
});
