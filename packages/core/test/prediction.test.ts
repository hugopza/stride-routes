import { describe, expect, it } from 'vitest';
import { backtest, createPredictionSnapshot, predict, riegel, riegelOrNull, riegelRequiredTime } from '../src/prediction';
import { computeLoad } from '../src/load';
import { mergeRules } from '../src/rules';
import { ENGINE_VERSION } from '../src/version';
import { formatDuration, HALF_MARATHON_M } from '../src/units';
import type { PredictionInput, RawActivity } from '../src/types';
import { classify, run, syntheticHistory } from './fixtures';

const AS_OF = '2031-03-01';
const effort = (id: string, date: string, km: number, time: string, extra: Partial<RawActivity> = {}): RawActivity =>
  run(date, km, '0:00', { id, avgPace: null, movingTime: time, elapsedTime: time, declaredKind: 'test', declaredEffort: 'max_test', ...extra });

describe('HEUR-001 Riegel', () => {
  it('HEUR-001 5K 20:00 -> 10K = 2501.92s (k=1.06)', () => {
    const t = riegel(1200, 5000, 10000, 1.06);
    expect(t).toBeCloseTo(2501.9178, 3);
    expect(Number(t.toFixed(2))).toBe(2501.92);
    expect(formatDuration(t)).toBe('41:42');
  });
  it('HEUR-001 5K 20:00 -> HM = 5520.24s', () => {
    const t = riegel(1200, 5000, HALF_MARATHON_M, 1.06);
    expect(t).toBeCloseTo(5520.2392, 3);
    expect(Number(t.toFixed(2))).toBe(5520.24);
    expect(formatDuration(t)).toBe('1:32:00');
  });
  it('HEUR-001 HM 1:30:00 -> 10K = 2447.42s (required 10K for a 1:30:00 half)', () => {
    const t = riegelRequiredTime(5400, HALF_MARATHON_M, 10000, 1.06);
    expect(t).toBeCloseTo(2447.4223, 3);
    expect(Number(t.toFixed(2))).toBe(2447.42);
    expect(formatDuration(t, { round: 'down' })).toBe('40:47');
    // and the inverse: that 10K maps back to exactly 1:30:00
    expect(riegel(t, 10000, HALF_MARATHON_M, 1.06)).toBeCloseTo(5400, 6);
  });
  it('default exponent is 1.07; same distance is the identity', () => {
    expect(riegel(1200, 5000, 10000)).toBeCloseTo(2519.32, 2);
    expect(riegel(1234, 5000, 5000)).toBe(1234);
  });
  it('sensitivity: k = 1.07 and k = 1.08', () => {
    expect(formatDuration(riegel(1200, 5000, HALF_MARATHON_M, 1.07))).toBe('1:33:20');
    expect(formatDuration(riegel(1200, 5000, HALF_MARATHON_M, 1.08))).toBe('1:34:42');
    expect(riegel(1200, 5000, HALF_MARATHON_M, 1.08)).toBeCloseTo(5681.5014, 3);
  });
  it('HEUR-001 k configurable and range-validated', () => {
    expect(() => riegel(1200, 5000, 10000, 1.0)).toThrow();
    expect(() => riegel(1200, 5000, 10000, 1.2)).toThrow();
    expect(riegel(1200, 5000, 10000, 1.15)).toBeGreaterThan(riegel(1200, 5000, 10000, 1.01));
    expect(() => predict({ efforts: [], targetDistanceM: 10000, asOf: AS_OF }, mergeRules({ prediction: { riegelK: 1.3 } }))).toThrow();
  });
  it('HEUR-001 null on invalid input', () => {
    expect(riegelOrNull(0, 5000, 10000)).toBeNull();
    expect(riegelOrNull(null, 5000, 10000)).toBeNull();
    expect(riegelOrNull(1200, -1, 10000)).toBeNull();
    expect(() => riegel(1200, 0, 10000)).toThrow();
  });
});

describe('prediction: sources, scenarios, confidence', () => {
  const fiveK = classify([effort('t5', '2031-02-25', 5, '20:00')], AS_OF);

  it('5K 20:00 → half marathon: exact expected time and scenario exponents', () => {
    const p = predict({ efforts: fiveK, targetDistanceM: HALF_MARATHON_M, asOf: AS_OF, goalTimeS: 5400 });
    expect(p.status).toBe('ok');
    expect(p.kind).toBe('current_form_estimate');
    expect(p.exponent).toBe(1.07);
    expect(p.expectedTimeS).toBeCloseTo(5600.2899, 3);
    const s = Object.fromEntries(p.scenarios.map((x) => [x.name, x]));
    expect(s.expected!.timeS).toBeCloseTo(5600.2899, 3);
    expect(s.conservative!.exponent).toBe(1.1);
    expect(s.conservative!.timeS).toBeCloseTo(5600.2899 * 1.05, 3); // the fixed margin is wider than the exponent
    expect(s.optimistic!.exponent).toBe(1.05);
    expect(s.optimistic!.timeS).toBeCloseTo(5441.3328, 3); // the exponent is wider than the margin
    expect(p.range).toEqual({ fastS: s.optimistic!.timeS, slowS: s.conservative!.timeS });
    expect(p.goalGapS).toBeCloseTo(200.2899, 3);
    expect(p.measured).toBeNull();
    expect(p.contributions[0]).toMatchObject({ activityId: 't5', kind: 'theoretical_equivalent', primary: true, extrapolationExceeded: false });
  });
  it('HEUR-004 scenarios ordered optimistic<expected<conservative, with stated assumptions', () => {
    const p = predict({ efforts: fiveK, targetDistanceM: HALF_MARATHON_M, asOf: AS_OF });
    const s = Object.fromEntries(p.scenarios.map((x) => [x.name, x.timeS]));
    expect(s.optimistic!).toBeLessThan(s.expected!);
    expect(s.expected!).toBeLessThan(s.conservative!);
    for (const sc of p.scenarios) expect(sc.assumptions.length).toBeGreaterThanOrEqual(3);
    // ordering also holds when predicting a shorter distance
    const down = predict({ efforts: classify([effort('t10', '2031-02-25', 10, '42:00')], AS_OF), targetDistanceM: 5000, asOf: AS_OF });
    const d = Object.fromEntries(down.scenarios.map((x) => [x.name, x.timeS]));
    expect(d.optimistic!).toBeLessThan(d.expected!);
    expect(d.expected!).toBeLessThan(d.conservative!);
  });
  it('HEUR-004 output contains no probability field', () => {
    const p = predict({ efforts: fiveK, targetDistanceM: HALF_MARATHON_M, asOf: AS_OF });
    const keys = JSON.stringify(p).match(/"[a-zA-Z_]+":/g) ?? [];
    expect(keys.some((k) => /probab|likelihood|chance|percentile/i.test(k))).toBe(false);
    expect(p.assumptions.some((a) => a.key === 'no_probabilities')).toBe(true);
  });
  it('intermediate targets: required 5K and 10K for a 1:30:00 half', () => {
    const p = predict({ efforts: fiveK, targetDistanceM: HALF_MARATHON_M, asOf: AS_OF, goalTimeS: 5400 });
    const t10 = p.intermediateTargets.find((t) => t.distanceM === 10000)!;
    const t5 = p.intermediateTargets.find((t) => t.distanceM === 5000)!;
    expect(t10.timeS).toBeCloseTo(2429.2186, 3);
    expect(t5.timeS).toBeCloseTo(1157.0826, 3);
    expect(t10.text).toContain('40:29');
  });
  it('distinguishes a measured mark from a theoretical equivalent', () => {
    const efforts = classify([effort('hm', '2031-02-10', 21.0975, '1:35:00', { isOfficialRace: true }), effort('t5', '2031-02-25', 5, '20:00')], AS_OF);
    const p = predict({ efforts, targetDistanceM: HALF_MARATHON_M, asOf: AS_OF });
    expect(p.kind).toBe('measured');
    expect(p.measured).toEqual({ activityId: 'hm', timeS: 5700, localDate: '2031-02-10' });
    expect(p.expectedTimeS).toBe(5700);
    expect(p.contributions.find((c) => c.activityId === 't5')!.kind).toBe('theoretical_equivalent');
    expect(p.contributions.find((c) => c.activityId === 't5')!.equivalentTimeS).toBeCloseTo(5600.2899, 3);
  });
  it('a future race date makes the scenarios conditional projections (no assumed improvement)', () => {
    const p = predict({ efforts: fiveK, targetDistanceM: HALF_MARATHON_M, asOf: AS_OF, raceDate: '2031-05-18' });
    expect(p.kind).toBe('conditional_projection');
    expect(p.scenarios.every((s) => s.kind === 'conditional_projection')).toBe(true);
    expect(p.expectedTimeS).toBeCloseTo(5600.2899, 3);
  });
  it('HEUR-002 prefers closest distance (catalog worked example)', () => {
    const efforts = classify([effort('r5', '2030-12-31', 5, '20:00', { isOfficialRace: true }), effort('r10', '2031-02-09', 10, '41:00', { isOfficialRace: true })], AS_OF);
    const p = predict({ efforts, targetDistanceM: HALF_MARATHON_M, asOf: AS_OF });
    expect(p.contributions[0]!.activityId).toBe('r10');
    expect(p.expectedTimeS).toBeCloseTo(5468.4252, 3);
    expect(formatDuration(p.expectedTimeS)).toBe('1:31:08');
    expect(p.contributions).toHaveLength(2);
    expect(p.contributions[1]!.equivalentTimeS).toBeCloseTo(5600.2899, 3);
  });
  it('HEUR-002 race beats GPS best effort; quality beats recency', () => {
    const efforts = classify(
      [
        effort('race', '2031-01-10', 10, '42:00', { isOfficialRace: true }),
        effort('gps', '2031-02-27', 10, '40:00', { isEstimate: true }),
        run('2031-02-26', 10, '0:00', { id: 'ctrl', avgPace: null, movingTime: '43:00', declaredKind: 'quality' }),
      ],
      AS_OF,
    );
    const p = predict({ efforts, targetDistanceM: HALF_MARATHON_M, asOf: AS_OF });
    expect(p.contributions.map((c) => c.activityId)).toEqual(['race', 'ctrl', 'gps']);
    expect(p.contributions.map((c) => c.effortKind)).toEqual(['max_test', 'controlled', 'estimate']);
  });
  it('HEUR-002 ratio-excluded effort shown as exploratory only; too-short or too-old efforts ignored', () => {
    const three = classify([effort('t3', '2031-02-25', 3, '11:30')], AS_OF);
    const p = predict({ efforts: three, targetDistanceM: HALF_MARATHON_M, asOf: AS_OF });
    expect(p.status).toBe('insufficient');
    expect(p.expectedTimeS).toBeNull();
    expect(p.extrapolationExceeded).toBe(true);
    expect(p.contributions).toHaveLength(1);
    expect(p.contributions[0]).toMatchObject({ activityId: 't3', exploratory: true, primary: false });
    expect(p.insufficiency[0]!.key).toBe('only_exploratory_efforts');
    // with an eligible effort too, the exploratory one is listed but never used
    const both = classify([effort('t3', '2031-02-25', 3, '11:30'), effort('t10', '2031-02-20', 10, '42:00')], AS_OF);
    const q = predict({ efforts: both, targetDistanceM: HALF_MARATHON_M, asOf: AS_OF });
    expect(q.expectedTimeS).toBeCloseTo(riegel(2520, 10000, HALF_MARATHON_M), 6);
    expect(q.contributions.find((c) => c.primary)!.activityId).toBe('t10');
    expect(q.contributions.find((c) => c.activityId === 't3')!.exploratory).toBe(true);
    expect(q.assumptions.some((a) => a.key === 'exploratory_excluded')).toBe(true);
    const tooShort = classify([effort('t1', '2031-02-25', 1.5, '5:00')], AS_OF);
    expect(predict({ efforts: tooShort, targetDistanceM: 5000, asOf: AS_OF }).status).toBe('insufficient');
    const old = classify([effort('old', '2030-10-01', 5, '20:00')], AS_OF);
    expect(predict({ efforts: old, targetDistanceM: 5000, asOf: AS_OF }).status).toBe('insufficient');
  });
  it('HEUR-002 a mark at the distance rules; a worse one at another distance counts in part until confirmed', () => {
    const efforts = classify([effort('fast', '2031-02-01', 10, '40:00'), effort('slow', '2031-02-22', 5, '20:30')], AS_OF);
    const p = predict({ efforts, targetDistanceM: 10000, asOf: AS_OF });
    expect(p.contributions.find((c) => c.primary)!.activityId).toBe('fast');
    expect(p.expectedTimeS).toBe(2400);
    expect(p.contributions.map((c) => c.activityId).sort()).toEqual(['fast', 'slow']);
    expect(p.measured!.activityId).toBe('fast');
    // For a half neither is at the distance: the 5K is 7.6 % worse, so 2 % and half of the rest.
    const half = predict({ efforts, targetDistanceM: HALF_MARATHON_M, asOf: AS_OF });
    const from10 = riegel(2400, 10000, HALF_MARATHON_M);
    const from5 = riegel(1230, 5000, HALF_MARATHON_M);
    expect(half.expectedTimeS).toBeCloseTo((from10 * 1.02 + from5) / 2, 6);
    expect(half.assumptions.some((a) => a.key === 'worse_mark_part')).toBe(true);
    // 2.4 % better is simply a better mark
    const close = classify([effort('five', '2031-01-01', 5, '20:00'), effort('ten', '2031-02-10', 10, '41:00')], AS_OF);
    const c = predict({ efforts: close, targetDistanceM: HALF_MARATHON_M, asOf: AS_OF });
    expect(c.expectedTimeS).toBeCloseTo(2460 * Math.pow(2.10975, 1.07), 6);
    expect(c.assumptions.some((a) => a.key === 'worse_mark_part')).toBe(false);
  });
  it('never uses efforts dated after asOf', () => {
    const efforts = classify([effort('past', '2031-02-01', 5, '21:00'), effort('future', '2031-03-05', 5, '19:00')], '2031-03-10');
    const p = predict({ efforts, targetDistanceM: 10000, asOf: AS_OF });
    expect(p.contributions.map((c) => c.activityId)).toEqual(['past']);
  });
  it('HEUR-003 insufficient returns no time, with intermediate goals', () => {
    const easyOnly = classify(syntheticHistory(AS_OF, { weeks: 4, weeklyKm: 20, runsPerWeek: 3 }), AS_OF);
    const p = predict({ efforts: easyOnly, targetDistanceM: HALF_MARATHON_M, asOf: AS_OF, goalTimeS: 5400 });
    expect(p.status).toBe('insufficient');
    expect(p.expectedTimeS).toBeNull();
    expect(p.range).toBeNull();
    expect(p.scenarios).toEqual([]);
    expect(p.insufficiency[0]!.key).toBe('no_qualifying_effort');
    expect(p.intermediateTargets[0]!.key).toBe('do_reference_effort');
    expect(p.intermediateTargets.find((t) => t.distanceM === 10000)!.timeS).toBeCloseTo(2429.2186, 3);
  });
  it('HEUR-003 high requires all criteria; reasons are returned', () => {
    const history = [...syntheticHistory(AS_OF, { weeks: 8, weeklyKm: 42, runsPerWeek: 4 }), effort('r10', '2031-02-01', 10, '41:00', { isOfficialRace: true })];
    const acts = classify(history, AS_OF);
    const load = computeLoad(acts, AS_OF);
    expect(load.weeksWithRuns8).toBe(8);
    expect(load.longestRun42dM).toBeGreaterThanOrEqual(0.75 * HALF_MARATHON_M);
    const input: PredictionInput = { efforts: acts, targetDistanceM: HALF_MARATHON_M, asOf: AS_OF, load };
    const high = predict(input);
    expect(high.confidence.level).toBe('high');
    expect(high.confidence.criteria.every((c) => c.met)).toBe(true);
    expect(high.confidence.reasons[0]).toContain('no una probabilitat');
    // unresolved safety flag → not high
    expect(predict({ ...input, safetyHoldActive: true }).confidence.level).toBe('medium');
    // short long run → medium (catalog example)
    const shortLong = { ...load, longestRun42dM: 12000 };
    const medium = predict({ ...input, load: shortLong });
    expect(medium.confidence.level).toBe('medium');
    expect(medium.confidence.criteria.find((c) => c.id === 'high.long_run')!.met).toBe(false);
    // no load summary → cannot verify data continuity → low
    expect(predict({ ...input, load: null }).confidence.level).toBe('low');
  });
  it('HEUR-003 GPS-only caps at low', () => {
    const history = [...syntheticHistory(AS_OF, { weeks: 8, weeklyKm: 42, runsPerWeek: 4 }), effort('gps', '2031-02-20', 10, '41:00', { isEstimate: true })];
    const acts = classify(history, AS_OF);
    const p = predict({ efforts: acts, targetDistanceM: HALF_MARATHON_M, asOf: AS_OF, load: computeLoad(acts, AS_OF) });
    expect(p.status).toBe('ok');
    expect(p.confidence.level).toBe('low');
  });
  it('controlled effort gives at most medium confidence', () => {
    const history = [...syntheticHistory(AS_OF, { weeks: 8, weeklyKm: 42, runsPerWeek: 4 }), run('2031-02-20', 10, '0:00', { id: 'ctrl', avgPace: null, movingTime: '44:00', declaredKind: 'quality' })];
    const acts = classify(history, AS_OF);
    const p = predict({ efforts: acts, targetDistanceM: HALF_MARATHON_M, asOf: AS_OF, load: computeLoad(acts, AS_OF) });
    expect(p.contributions.find((c) => c.primary)!.effortKind).toBe('controlled');
    expect(p.confidence.level).toBe('medium');
  });
  it('tests are timed on the clock: elapsed time is used, not moving time', () => {
    const acts = classify([run('2031-02-25', 5, '0:00', { id: 'paused', avgPace: null, movingTime: '20:00', elapsedTime: '21:00', declaredKind: 'test', declaredEffort: 'max_test' })], AS_OF);
    expect(predict({ efforts: acts, targetDistanceM: 5000, asOf: AS_OF }).expectedTimeS).toBe(1260);
  });
});

describe('prediction: immutable snapshots', () => {
  const efforts = classify([effort('t5', '2031-02-25', 5, '20:00')], AS_OF);
  const input: PredictionInput = { efforts, targetDistanceM: HALF_MARATHON_M, asOf: AS_OF, goalTimeS: 5400 };
  const meta = { createdAt: '2031-03-01T08:00:00Z', reason: 'new_max_test' };

  it('contains id, createdAt, inputHash, inputsSummary, versions and reason', () => {
    const snap = createPredictionSnapshot(predict(input), input, meta);
    expect(snap.id).toMatch(/^pred_[0-9a-f]{16}$/);
    expect(snap.createdAt).toBe(meta.createdAt);
    expect(snap.inputHash).toMatch(/^[0-9a-f]{16}$/);
    expect(snap.inputsSummary).toEqual({
      targetDistanceM: HALF_MARATHON_M,
      asOf: AS_OF,
      raceDate: null,
      goalTimeS: 5400,
      effortCount: 1,
      effortIds: ['t5'],
      primaryEffortId: 't5',
      exponent: 1.07,
    });
    expect(snap.engineVersion).toBe(ENGINE_VERSION);
    expect(snap.rulesVersion).toBe('0.5.0');
    expect(snap.reason).toBe('new_max_test');
    expect(snap.prediction.expectedTimeS).toBeCloseTo(5600.2899, 3);
  });
  it('is deeply frozen and detached from the live prediction', () => {
    const prediction = predict(input);
    const snap = createPredictionSnapshot(prediction, input, meta);
    expect(Object.isFrozen(snap)).toBe(true);
    expect(Object.isFrozen(snap.prediction.scenarios[0])).toBe(true);
    expect(() => {
      (snap as { reason: string }).reason = 'x';
    }).toThrow();
    expect(() => {
      (snap.prediction.scenarios as unknown[]).push({});
    }).toThrow();
    prediction.scenarios.length = 0;
    expect(snap.prediction.scenarios).toHaveLength(3);
  });
  it('hash is deterministic and sensitive to inputs', () => {
    const a = createPredictionSnapshot(predict(input), input, meta);
    const b = createPredictionSnapshot(predict(input), { ...input, efforts: [...efforts] }, meta);
    expect(b.inputHash).toBe(a.inputHash);
    expect(b.id).toBe(a.id);
    const later = createPredictionSnapshot(predict(input), input, { ...meta, createdAt: '2031-03-02T08:00:00Z' });
    expect(later.inputHash).toBe(a.inputHash);
    expect(later.id).not.toBe(a.id);
    const other = { ...input, efforts: classify([effort('t5', '2031-02-25', 5, '19:59')], AS_OF) };
    expect(createPredictionSnapshot(predict(other), other, meta).inputHash).not.toBe(a.inputHash);
  });
});

describe('prediction: backtest without temporal leakage (synthetic series)', () => {
  // Synthetic runner improving steadily; each race is a ground-truth case.
  const series = classify(
    [
      effort('s1', '2030-11-02', 5, '22:00'),
      effort('s2', '2030-12-07', 10, '45:20'),
      effort('s3', '2031-01-11', 5, '21:20'),
      effort('s4', '2031-02-15', 10, '43:50'),
    ],
    AS_OF,
  );
  it('each case is predicted only from strictly earlier efforts', () => {
    const r = backtest(series);
    expect(r.cases.map((c) => c.activityId)).toEqual(['s1', 's2', 's3', 's4']);
    expect(r.cases[0]!.usedEffortIds).toEqual([]);
    expect(r.cases[0]!.predictedTimeS).toBeNull();
    for (const c of r.cases) {
      for (const id of c.usedEffortIds) {
        const used = series.find((a) => a.id === id)!;
        expect(used.localDate! < c.localDate).toBe(true);
      }
      expect(c.usedEffortIds).not.toContain(c.activityId);
    }
    expect(r.n).toBe(3);
    expect(r.skipped).toBe(1);
  });
  it('MAE and bias match a hand computation', () => {
    const r = backtest(series);
    // s2: from s1 (5K 22:00) → 10K = 1320 × 2^1.06
    const p2 = riegel(1320, 5000, 10000);
    // s3: sources s2 (10K, ratio 2) and s1 (5K, same distance) → s1 is closest: measured 1320
    const p3 = 1320;
    // s4: sources s2 (same distance, 2720), s1, s3 → closest is s2: 2720
    const p4 = 2720;
    const errors = [p2 - 2720, p3 - 1280, p4 - 2630];
    expect(r.cases[1]!.predictedTimeS).toBeCloseTo(p2, 6);
    expect(r.cases[2]!.predictedTimeS).toBe(p3);
    expect(r.cases[3]!.predictedTimeS).toBe(p4);
    expect(r.biasS).toBeCloseTo(errors.reduce((a, b) => a + b, 0) / 3, 6);
    expect(r.maeS).toBeCloseTo(errors.reduce((a, b) => a + Math.abs(b), 0) / 3, 6);
    expect(r.biasS!).toBeGreaterThan(0); // improving runner → past marks predict too slow
    expect(r.mapePct).toBeGreaterThan(0);
    expect(r.rangeCoverage).toBeGreaterThanOrEqual(0);
  });
  it('adding later efforts never changes earlier cases', () => {
    const short = backtest(series.slice(0, 3));
    const full = backtest(series);
    expect(full.cases.slice(0, 3)).toEqual(short.cases);
  });
  it('a perfectly Riegel-consistent synthetic series has zero error', () => {
    const t10 = formatDuration(riegel(1200, 5000, 10000), { round: 'nearest' });
    const consistent = classify([effort('c1', '2031-01-05', 5, '20:00'), effort('c2', '2031-02-05', 10, t10)], AS_OF);
    const r = backtest(consistent);
    expect(r.n).toBe(1);
    expect(r.maeS!).toBeLessThan(0.5);
    expect(r.rangeCoverage).toBe(1);
  });
  it('no ground truth → null metrics, not zeros', () => {
    const r = backtest(classify(syntheticHistory(AS_OF, { weeks: 3, weeklyKm: 20, runsPerWeek: 3 }), AS_OF));
    expect(r).toMatchObject({ n: 0, maeS: null, biasS: null, mapePct: null, rangeCoverage: null });
  });
});
