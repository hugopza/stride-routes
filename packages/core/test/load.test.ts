import { describe, expect, it } from 'vitest';
import { checkSessionSpike, computeLoad, evaluateRecovery, sessionDistanceCap } from '../src/load';
import { mergeRules } from '../src/rules';
import { addDays } from '../src/dates';
import type { CheckIn } from '../src/types';
import { classify, run, strength, syntheticHistory } from './fixtures';

const AS_OF = '2031-03-02'; // Sunday

// Synthetic user A, last 4 weeks.
const HISTORY = [
  run('2031-02-03', 6, '6:00', { id: 'w1a', rpe: 3 }),
  run('2031-02-06', 8, '6:00', { id: 'w1b' }),
  run('2031-02-08', 12, '6:10', { id: 'w1c', declaredKind: 'long', rpe: { min: 4, max: 5 } }),
  run('2031-02-11', 7, '5:00', { id: 'w2a', declaredKind: 'quality', rpe: 7 }),
  run('2031-02-15', 14, '6:10', { id: 'w2b', declaredKind: 'long' }),
  strength('2031-02-19', { id: 's-legs', muscleGroups: ['legs', 'core'], legsLoad: 'heavy', rpe: 7 }),
  run('2031-02-24', 6, '6:00', { id: 'w4a', rpe: 3 }),
  run('2031-02-26', 8, '5:00', { id: 'w4b', declaredKind: 'quality', rpe: 8 }),
  strength('2031-02-27', { id: 's-chest', muscleGroups: ['chest', 'arms'], legsLoad: 'none' }),
  run('2031-03-01', 15, '6:10', { id: 'w4c', declaredKind: 'long', rpe: 5 }),
  { id: 'bike', source: 'demo' as const, sport: 'Ride', start: '2031-02-28', distance: { value: 30, unit: 'km' as const }, movingTime: 4500 },
  run('2031-03-05', 10, '6:00', { id: 'future' }),
];

describe('load: windows and descriptive metrics', () => {
  const load = computeLoad(classify(HISTORY, AS_OF), AS_OF);

  it('7/28-day distance, minutes and frequency', () => {
    expect(load.last7.runDistanceM).toBe(29000);
    expect(load.last7.runCount).toBe(3);
    expect(load.last7.runMinutes).toBeCloseTo(36 + 40 + 92.5, 6);
    expect(load.last7.sessionCount).toBe(5);
    expect(load.last7.totalMinutes).toBeCloseTo(36 + 40 + 92.5 + 60 + 75, 6);
    expect(load.last28.runDistanceM).toBe(76000);
    expect(load.last28.runCount).toBe(8);
    expect(load.weeklyAvgRunDistanceM).toBe(19000);
    expect(load.lastRunDate).toBe('2031-03-01');
  });
  it('ignores activities after asOf', () => {
    expect(load.last7.runDistanceM).toBe(29000);
    const later = computeLoad(classify(HISTORY, '2031-03-05'), '2031-03-05');
    expect(later.last7.runCount).toBe(2);
    expect(later.last7.runDistanceM).toBe(25000);
  });
  it('longest run of the last 30 days; rides and walks excluded', () => {
    expect(load.longestRun30d).toEqual({ distanceM: 15000, activityId: 'w4c', localDate: '2031-03-01' });
    expect(load.longestRun42dM).toBe(15000);
  });
  it('SAFE-002 excludes walks and flagged GPS from reference', () => {
    const acts = classify(
      [
        run('2031-02-20', 8, '6:00', { id: 'ok' }),
        run('2031-02-22', 30, '1:30', { id: 'gps-jump' }),
        { id: 'walk', source: 'demo', sport: 'Walk', start: '2031-02-23', distance: { value: 20, unit: 'km' }, movingTime: 14400 },
      ],
      AS_OF,
    );
    expect(computeLoad(acts, AS_OF).longestRun30d?.activityId).toBe('ok');
  });
  it('hard days, days without activity, strength counts', () => {
    expect(load.hardDays7).toBe(2); // quality 26/02 + long 01/03
    expect(load.hardDays28).toBe(6); // 2 quality, 3 long, 1 heavy lower-body strength
    expect(load.daysWithoutActivity7).toBe(2);
    // SAFE-007 noData day is not rest
    expect(load.restDays7).toBe(0);
    expect(load.noDataDays7).toBe(2);
    expect(load.strengthSessions7).toBe(1);
    expect(load.legStrengthSessions7).toBe(0);
    expect(load.legStrengthSessions28).toBe(1);
    expect(load.lastHardDate).toBe('2031-03-01');
    expect(load.lastHeavyLegsDate).toBe('2031-02-19');
    expect(load.lastMaxTestDate).toBeNull();
    expect(load.dataNotes.some((n) => n.key === 'rest_not_confirmed')).toBe(true);
  });
  it('HEUR-030 computes duration x RPE only when RPE is present, and reports coverage', () => {
    // last 7 days: w4a 36 min × 3, w4b 40 × 8, w4c 92.5 × 5; chest session and ride have no RPE
    expect(load.sessionRpe.load7).toBeCloseTo(36 * 3 + 40 * 8 + 92.5 * 5, 6);
    expect(load.sessionRpe.coverage7).toBeCloseTo(3 / 5, 9);
    expect(load.sessionRpe.coverage28).toBeCloseTo(7 / 11, 9);
    expect(load.dataNotes.some((n) => n.key === 'rpe_coverage')).toBe(true);
  });
  it('HEUR-030 null when RPE unknown (SAFE-007 unknown RPE is not zero)', () => {
    const l = computeLoad(classify([run('2031-03-01', 8, '6:00')], AS_OF), AS_OF);
    expect(l.sessionRpe.load7).toBeNull();
    expect(l.sessionRpe.coverage7).toBe(0);
    expect(l.last7.runMinutes).toBeCloseTo(48, 9);
  });
  it('RPE range uses the midpoint', () => {
    const l = computeLoad(classify([run('2031-03-01', 10, '6:00', { rpe: { min: 4, max: 6 } })], AS_OF), AS_OF);
    expect(l.sessionRpe.load7).toBeCloseTo(60 * 5, 9);
  });
  it('SAFE-003 no ACWR field in load engine output', () => {
    const text = JSON.stringify(load).toLowerCase();
    expect(text).not.toMatch(/acwr|acute.?chronic|workload.?ratio|injury|lesi/);
  });
  it('no data: zero totals are labelled as missing data, not confirmed rest', () => {
    const empty = computeLoad([], AS_OF);
    expect(empty.last28.runCount).toBe(0);
    expect(empty.longestRun30d).toBeNull();
    expect(empty.lastRunDate).toBeNull();
    expect(empty.avgRunPaceSPerKm28).toBeNull();
    expect(empty.sessionRpe.coverage28).toBeNull();
    expect(empty.weeksWithRuns8).toBe(0);
    expect(empty.dataNotes.some((n) => n.key === 'no_data_28d')).toBe(true);
    expect(empty.alerts.some((a) => a.code === 'no_recent_data')).toBe(true);
  });
  it('incomplete weeks: partial history and missing durations are flagged, not filled', () => {
    const acts = classify([run('2031-02-25', 6, '6:00', { id: 'a' }), { id: 'nodur', source: 'manual', sport: 'Run', start: '2031-02-27', distance: { value: 5, unit: 'km' } }], AS_OF);
    const l = computeLoad(acts, AS_OF);
    expect(l.last7.runCount).toBe(2);
    expect(l.last7.runDistanceM).toBe(11000);
    expect(l.last7.runMinutes).toBeCloseTo(36, 9);
    expect(l.weeklyAvgRunDistanceM).toBe(2750);
    expect(l.dataNotes.map((n) => n.key)).toEqual(expect.arrayContaining(['partial_history', 'missing_duration']));
    expect(l.weeksWithRuns8).toBe(1);
  });
  it('weeks with data and gaps', () => {
    const acts = classify(syntheticHistory(AS_OF, { weeks: 6, weeklyKm: 30, runsPerWeek: 3 }), AS_OF);
    expect(computeLoad(acts, AS_OF).weeksWithRuns8).toBe(6);
    const later = computeLoad(acts, addDays(AS_OF, 12));
    expect(later.dataNotes.some((n) => n.key === 'gap')).toBe(true);
    expect(later.last7.runCount).toBe(0);
  });
});

describe('SAFE-002 session-distance spike alert', () => {
  const longest = (m: number | null) => ({ longestRun30d: m === null ? null : { distanceM: m, activityId: 'x', localDate: '2031-02-20' } });
  it('SAFE-002 flags 16.0 km after 14.0 km longest (L1)', () => {
    const alert = checkSessionSpike(16000, longest(14000))!;
    expect(alert).toMatchObject({ code: 'session_distance_spike', ruleId: 'SAFE-002', level: 1, heuristic: true, severity: 'warning' });
    expect(alert.params!.overPct).toBe(14.3);
    expect(alert.text).toContain('no una prohibició');
  });
  it('SAFE-002 no alert at exactly +10%', () => {
    expect(checkSessionSpike(15400, longest(14000))).toBeNull();
    expect(checkSessionSpike(15401, longest(14000))).not.toBeNull();
    expect(sessionDistanceCap(14000)).toBeCloseTo(15400, 6);
  });
  it('levels L2 and L3', () => {
    expect(checkSessionSpike(19000, longest(14000))!.level).toBe(2);
    expect(checkSessionSpike(30000, longest(14000))!.level).toBe(3);
  });
  it('SAFE-002 null reference when no runs in window (never treated as 0)', () => {
    const alert = checkSessionSpike(8000, longest(null))!;
    expect(alert.code).toBe('no_recent_data');
    expect(alert.severity).toBe('info');
    expect(alert.level).toBeUndefined();
    expect(sessionDistanceCap(null)).toBe(5000);
  });
  it('threshold is configurable; the planning ceiling (HEUR-015) is a separate parameter', () => {
    const rules = mergeRules({ load: { sessionSpike: { thresholdPct: 20 } } });
    expect(checkSessionSpike(16000, longest(14000), rules)).toBeNull();
    expect(sessionDistanceCap(14000, rules)).toBeCloseTo(15400, 6);
    expect(sessionDistanceCap(14000, mergeRules({ training: { longRun: { stepPct: 20 } } }))).toBeCloseTo(16800, 6);
  });
});

describe('SAFE-001 recovery status from check-ins', () => {
  const T = '2031-03-03';
  const ci = (date: string, extra: Partial<CheckIn>): CheckIn => ({ date, ...extra });

  it('no check-ins: ok, counted as missing, never penalized (SAFE-007 skipped check-in has no effect)', () => {
    const r = evaluateRecovery([], T);
    expect(r).toMatchObject({ status: 'ok', volumeFactor: 1, noHardUntil: null, restUntil: null, missingCheckInDays: 7, penalizedForMissing: false });
    expect(evaluateRecovery(undefined, T).status).toBe('ok');
    const sparse = evaluateRecovery([ci(addDays(T, -5), { fatigue: 2, sleepHours: 8 })], T);
    expect(sparse.status).toBe('ok');
    expect(sparse.missingCheckInDays).toBe(6);
  });
  it('SAFE-001 red flag suspends everything and shows urgent message', () => {
    for (const symptom of ['chest_pain', 'dizziness', 'fainting', 'palpitations', 'unusual_breathlessness'] as const) {
      const r = evaluateRecovery([ci(addDays(T, -1), { symptoms: [symptom] })], T);
      expect(r.status).toBe('stop');
      expect(r.clearanceRequired).toBe(true);
      expect(r.volumeFactor).toBe(0);
      expect(r.advice[0]!.key).toBe('stop_and_seek_urgent_evaluation');
      expect(r.advice[0]!.text).toContain('no és un diagnòstic');
    }
  });
  it('a red flag reported long ago still applies until medical clearance is confirmed', () => {
    const old = [ci(addDays(T, -40), { symptoms: ['chest_pain'] })];
    expect(evaluateRecovery(old, T).status).toBe('stop');
    const cleared = [...old, ci(addDays(T, -10), { medicalClearance: true })];
    expect(evaluateRecovery(cleared, T).status).toBe('ok');
    const again = [...cleared, ci(addDays(T, -2), { symptoms: ['dizziness'] })];
    expect(evaluateRecovery(again, T).status).toBe('stop');
  });
  it('SAFE-001 tier S: acute pain with altered gait suspends all running until the re-check', () => {
    const r = evaluateRecovery([ci(addDays(T, -1), { pain: { location: 'genoll', severity: 5, altersGait: true } })], T);
    expect(r.status).toBe('caution');
    expect(r.hold.active).toBe(false);
    expect(r.runningSuspended).toBe(true);
    expect(r.freezeProgression).toBe(true);
    expect(r.volumeFactor).toBe(0.8);
    expect(r.advice.some((a) => a.key === 'stop_session_acute_pain')).toBe(true);
    // still suspended a week later with no re-check: absence of a report is not recovery
    expect(evaluateRecovery([ci(addDays(T, -7), { pain: { location: 'genoll', severity: 5, altersGait: true } })], T).runningSuspended).toBe(true);
  });
  it('SAFE-001 altered gait triggers tier S at NRS 1', () => {
    expect(evaluateRecovery([ci(T, { pain: { location: 'turmell', severity: 1, altersGait: true } })], T).runningSuspended).toBe(true);
    for (const extra of [{ cannotBearWeight: true }, { swelling: true }, { numbness: true }, { risesDuringRun: true }]) {
      expect(evaluateRecovery([ci(T, { pain: { location: 'turmell', severity: 1, ...extra } })], T).runningSuspended).toBe(true);
    }
    const prompt = evaluateRecovery([ci(T, { pain: { location: 'turmell', severity: 1, swelling: true } })], T);
    expect(prompt.advice.some((a) => a.key === 'seek_prompt_assessment')).toBe(true);
  });
  it('pain at/above the threshold is one tier S trigger among others', () => {
    expect(evaluateRecovery([ci(T, { pain: { location: 'turmell', severity: 4 } })], T).runningSuspended).toBe(true);
    expect(evaluateRecovery([ci(T, { pain: { location: 'turmell', severity: 3 } })], T).runningSuspended).toBe(false);
  });
  it('SAFE-001 return path requires pain-free walking then test run', () => {
    const stop = ci(addDays(T, -4), { pain: { location: 'genoll', severity: 5, altersGait: true } });
    // a re-check before stopReviewHours does not open the return path
    expect(evaluateRecovery([stop, ci(addDays(T, -3), { walkingPainFree: true })], T).runningSuspended).toBe(true);
    const recheck = ci(addDays(T, -2), { walkingPainFree: true });
    const back = evaluateRecovery([stop, recheck], T);
    expect(back.runningSuspended).toBe(false);
    expect(back.maxRunMinutes).toBe(20);
    expect(back.qualityPaused).toBe(true);
    expect(back.reasons.some((x) => x.key === 'pain.return')).toBe(true);
    const twoRuns = evaluateRecovery([stop, recheck, ci(addDays(T, -1), { painFreeRun: true }), ci(T, { painFreeRun: true })], T);
    expect(twoRuns.qualityPaused).toBe(true);
    const three = [stop, ci(addDays(T, -3), {}), recheck, ci(addDays(T, -2), { walkingPainFree: true, painFreeRun: true }), ci(addDays(T, -1), { painFreeRun: true }), ci(T, { painFreeRun: true })];
    const done = evaluateRecovery(three.filter((c) => c !== recheck), T);
    expect(done.qualityPaused).toBe(false);
    expect(done.maxRunMinutes).toBeNull();
    expect(done.status).toBe('ok');
  });
  it('mild pain below the threshold only holds new intensity back (0.5.0)', () => {
    const r = evaluateRecovery([ci(T, { pain: { location: 'turmell', severity: 2 } })], T);
    expect(r).toMatchObject({ status: 'caution', intensityPaused: true, runningSuspended: false, qualityPaused: false, noHardUntil: null, volumeFactor: 1, evaluationRecommended: false });
  });
  it('SAFE-001 missing NRS is treated conservatively', () => {
    const r = evaluateRecovery([ci(T, { pain: { location: 'maluc' } })], T);
    expect(r.status).toBe('caution');
    expect(r.runningSuspended).toBe(true);
  });
  it('SAFE-001 pain in 3 consecutive check-ins triggers evaluation advice (catalog example: knee 3/10)', () => {
    const list = [-4, -2, 0].map((d) => ci(addDays(T, d), { pain: { location: 'Genoll', severity: 3 } }));
    const r = evaluateRecovery(list, T);
    expect(r.status).toBe('caution');
    expect(r.evaluationRecommended).toBe(true);
    expect(r.freezeProgression).toBe(true);
    expect(r.noHardUntil).toBe(addDays(T, 5));
    expect(r.runningSuspended).toBe(false); // easy running allowed when tier S is not met
    expect(r.advice.some((a) => a.key === 'seek_professional_evaluation')).toBe(true);
    // two reports are not yet persistent
    expect(evaluateRecovery(list.slice(1), T).evaluationRecommended).toBe(false);
  });
  it('worsening or user-flagged persistent pain triggers evaluation advice', () => {
    const rising = [-4, -2, 0].map((d, i) => ci(addDays(T, d), { pain: { location: 'tíbia', severity: 1 + i } }));
    expect(evaluateRecovery(rising.slice(0, 2), T).evaluationRecommended).toBe(false);
    expect(evaluateRecovery(rising, T).evaluationRecommended).toBe(true);
    expect(evaluateRecovery([ci(T, { pain: { location: 'tíbia', severity: 2, persistent: true } })], T).evaluationRecommended).toBe(true);
    expect(evaluateRecovery([ci(T, { pain: { location: 'tíbia', severity: 2, worsening: true } })], T).evaluationRecommended).toBe(true);
  });
  it('SAFE-001 tier P freezes progression after 5 days', () => {
    const list = [ci(addDays(T, -5), { pain: { location: 'peu', severity: 2 } }), ci(addDays(T, -1), { fatigue: 2 }), ci(T, { pain: { location: 'peu', severity: 2 } })];
    const r = evaluateRecovery(list, T);
    expect(r.evaluationRecommended).toBe(true);
    expect(r.freezeProgression).toBe(true);
    const short = [ci(addDays(T, -4), { pain: { location: 'peu', severity: 2 } }), ci(T, { pain: { location: 'peu', severity: 2 } })];
    expect(evaluateRecovery(short, T).evaluationRecommended).toBe(false);
  });
  it('leg fatigue: postpones hard sessions and lightens leg strength', () => {
    const r = evaluateRecovery([ci(T, { legFatigue: 5 })], T);
    expect(r.status).toBe('caution');
    expect(r.noHardUntil).toBe(addDays(T, 2));
    expect(r.reduceLegsUntil).toBe(addDays(T, 3));
    expect(r.reasons[0]!.key).toBe('recovery.legs');
  });
  it('poor recovery expires; later check-ins are ignored (no look-ahead)', () => {
    expect(evaluateRecovery([ci(addDays(T, -3), { fatigue: 5 })], T).status).toBe('ok');
    expect(evaluateRecovery([ci(addDays(T, 1), { symptoms: ['chest_pain'] })], T).status).toBe('ok');
    expect(evaluateRecovery([ci(T, { sleepHours: 4, fatigue: 3 })], T).status).toBe('caution');
    expect(evaluateRecovery([ci(T, { sleepHours: 4 })], T).status).toBe('ok');
  });
});
