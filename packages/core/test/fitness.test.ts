import { describe, expect, it } from 'vitest';
import { classifyActivity, classifyActivities, dedupeActivities, deriveFitnessProfile, normalizeActivities, normalizeActivity } from '../src/fitness';
import { riegel } from '../src/prediction';
import type { RawActivity } from '../src/types';
import { classify, run, strength } from './fixtures';

const base: RawActivity = { id: 'x', source: 'manual', sport: 'Run', start: '2031-02-10T18:30:00+01:00', distance: { value: 10, unit: 'km' }, movingTime: '50:00' };

describe('fitness: normalization', () => {
  it('normalizes units, timezone date and provenance', () => {
    const a = normalizeActivity({ ...base, elapsedTime: '52:30', avgHr: 150, maxHr: 171, rpe: { min: 5, max: 6 }, elevationGainM: 80 });
    expect(a.source).toBe('manual');
    expect(a.sport).toBe('run');
    expect(a.distanceM).toBe(10000);
    expect(a.movingTimeS).toBe(3000);
    expect(a.elapsedTimeS).toBe(3150);
    expect(a.pausedTimeS).toBe(150);
    expect(a.paceSPerKm).toBe(300);
    expect(a.avgSpeedMps).toBeCloseTo(3.3333, 4);
    expect(a.startInstant).toBe('2031-02-10T17:30:00.000Z');
    expect(a.timezone).toBe('Europe/Madrid');
    expect(a.localDate).toBe('2031-02-10');
    expect(a.weekday).toBe('mon');
    expect(a.rpe).toEqual({ min: 5, max: 6 });
    expect(a.flags.filter((f) => f.severity !== 'info')).toEqual([]);
  });
  it('accepts miles, pace input and the three sources', () => {
    const mi = normalizeActivity({ ...base, source: 'strava', distance: { value: 6.2, unit: 'mi' }, movingTime: null, avgPace: { value: '8:00', per: 'mi' } });
    expect(mi.source).toBe('strava');
    expect(mi.distanceM).toBeCloseTo(9977.93, 1);
    expect(mi.movingTimeS).toBeCloseTo(6.2 * 480, 3);
    expect(normalizeActivity({ ...base, source: 'demo' }).source).toBe('demo');
  });
  it('missing fields stay null and are flagged, never zero', () => {
    const a = normalizeActivity({ id: 'm', source: 'manual', sport: 'Run', start: '2031-02-10' });
    expect(a.distanceM).toBeNull();
    expect(a.movingTimeS).toBeNull();
    expect(a.paceSPerKm).toBeNull();
    expect(a.avgHrBpm).toBeNull();
    expect(a.rpe).toBeNull();
    expect(a.elevationGainM).toBeNull();
    expect(a.flags.map((f) => f.code).sort()).toEqual(['missing_distance', 'missing_duration', 'missing_hr', 'missing_rpe']);
    expect(a.flags.every((f) => f.severity === 'info')).toBe(true);
  });
  it('flags implausible pace and heart rate', () => {
    const fast = normalizeActivity({ ...base, movingTime: '20:00' }); // 2:00/km
    expect(fast.flags.some((f) => f.code === 'implausible_pace')).toBe(true);
    const slow = normalizeActivity({ ...base, movingTime: '3:00:00' }); // 18:00/km
    expect(slow.flags.some((f) => f.code === 'implausible_pace')).toBe(true);
    const hr = normalizeActivity({ ...base, avgHr: 260, maxHr: 20 });
    expect(hr.avgHrBpm).toBeNull();
    expect(hr.maxHrBpm).toBeNull();
    expect(hr.flags.filter((f) => f.code === 'implausible_hr')).toHaveLength(2);
    const inverted = normalizeActivity({ ...base, avgHr: 180, maxHr: 170 });
    expect(inverted.flags.some((f) => f.code === 'avg_hr_above_max_hr')).toBe(true);
  });
  it('flags invalid values, dates without timezone, future dates, long pauses', () => {
    expect(normalizeActivity({ ...base, rpe: 0 }).rpe).toBeNull();
    expect(normalizeActivity({ ...base, rpe: 0 }).flags.some((f) => f.code === 'invalid_rpe')).toBe(true);
    expect(normalizeActivity({ ...base, distance: { value: -3, unit: 'km' } }).flags.some((f) => f.code === 'invalid_distance')).toBe(true);
    expect(normalizeActivity({ ...base, movingTime: 'abc' }).flags.some((f) => f.code === 'invalid_duration')).toBe(true);
    const noTz = normalizeActivity({ ...base, start: '2031-02-10T18:30:00' });
    expect(noTz.localDate).toBeNull();
    expect(noTz.flags.some((f) => f.code === 'invalid_date')).toBe(true);
    expect(normalizeActivity(base, undefined, '2031-01-01T00:00:00Z').flags.some((f) => f.code === 'future_date')).toBe(true);
    expect(normalizeActivity({ ...base, elapsedTime: '1:20:00' }).flags.some((f) => f.code === 'long_pauses')).toBe(true);
    expect(normalizeActivity({ ...base, movingTime: '55:00', elapsedTime: '50:00' }).flags.some((f) => f.code === 'moving_exceeds_elapsed')).toBe(true);
  });
  it('maps sport labels', () => {
    const sports = ['Run', 'TrailRun', 'Ride', 'Walk', 'Hike', 'WeightTraining', 'Yoga'].map((sport) => normalizeActivity({ ...base, sport }).sport);
    expect(sports).toEqual(['run', 'trail_run', 'ride', 'walk', 'hike', 'strength', 'other']);
  });
});

describe('fitness: classification', () => {
  const ctx = { asOf: '2031-02-12', thresholdPaceSPerKm: 270, observedHrMaxBpm: 190, longestRecentRunM: 14000 };
  const n = (extra: Partial<RawActivity>) => normalizeActivity({ ...base, ...extra });

  it('declared kind wins with full confidence and no question', () => {
    const c = classifyActivity(n({ declaredKind: 'test', declaredEffort: 'max_test' }), ctx);
    expect(c).toMatchObject({ kind: 'test', confidence: 1, effortKind: 'max_test', needsConfirmation: false, isHard: true });
  });
  it('non-running sports', () => {
    expect(classifyActivity(n({ sport: 'Ride' }), ctx).kind).toBe('bike');
    expect(classifyActivity(n({ sport: 'WeightTraining', distance: null }), ctx).kind).toBe('strength');
    expect(classifyActivity(n({ sport: 'Walk' }), ctx).kind).toBe('walk');
    expect(classifyActivity(n({ sport: 'TrailRun' }), ctx).kind).toBe('trail');
    // synthetic mountain hike: 8 km, +900 m
    expect(classifyActivity(n({ sport: 'Hike', distance: { value: 8, unit: 'km' }, movingTime: '2:30:00', elevationGainM: 900 }), ctx).kind).toBe('trail');
    expect(classifyActivity(n({ elevationGainM: 600 }), ctx).kind).toBe('trail');
  });
  it('easy: slow pace and low HR relative to the observed max', () => {
    const c = classifyActivity(n({ movingTime: '56:00', avgHr: 140 }), ctx);
    expect(c.kind).toBe('easy');
    expect(c.isHard).toBe(false);
    expect(c.needsConfirmation).toBe(false);
    expect(c.confidence).toBeGreaterThanOrEqual(0.8);
  });
  it('quality: near-threshold pace with high HR is a controlled effort, not a max test', () => {
    const c = classifyActivity(n({ movingTime: '45:00', avgHr: 172 }), ctx);
    expect(c.kind).toBe('quality');
    expect(c.effortKind).toBe('controlled');
    expect(c.isHard).toBe(true);
  });
  it('long: long duration at easy intensity', () => {
    const c = classifyActivity(n({ distance: { value: 16, unit: 'km' }, movingTime: '1:36:00', avgHr: 145 }), ctx);
    expect(c.kind).toBe('long');
    expect(c.isHard).toBe(true);
  });
  it('a long run at high HR is not assumed easy', () => {
    const c = classifyActivity(n({ distance: { value: 15, unit: 'km' }, movingTime: '1:12:00', avgHr: 172 }), ctx);
    expect(c.kind).toBe('quality');
    expect(c.reasons.some((r) => r.key === 'long_but_hard')).toBe(true);
  });
  it('a fast "easy" run is not counted as easy: ambiguous and material → asks', () => {
    const c = classifyActivity(n({ movingTime: '50:00' }), ctx); // 5:00/km vs threshold 4:30 → in between
    expect(c.kind).toBe('unknown');
    expect(c.needsConfirmation).toBe(true);
    expect(c.question).not.toBeNull();
  });
  it('the same ambiguity on an old activity is not material → no question', () => {
    const c = classifyActivity(n({ movingTime: '50:00', start: '2030-06-10' }), ctx);
    expect(c.kind).toBe('unknown');
    expect(c.needsConfirmation).toBe(false);
  });
  it('very high RPE without declaration asks whether it was a max test, without assuming it', () => {
    const c = classifyActivity(n({ movingTime: '44:00', rpe: 9 }), ctx);
    expect(c.kind).toBe('quality');
    expect(c.effortKind).toBe('controlled');
    expect(c.needsConfirmation).toBe(true);
    expect(c.question?.key).toBe('confirm.max_test');
  });
  it('missing HR and RPE and no reference → unknown; RPE stays null', () => {
    const a = n({});
    const c = classifyActivity(a, { asOf: '2031-02-12' });
    expect(a.rpe).toBeNull();
    expect(c.kind).toBe('unknown');
    expect(c.confidenceLevel).toBe('low');
    expect(c.isHard).toBe(false);
  });
  it('RPE range uses its lower bound for hardness', () => {
    expect(classifyActivity(n({ rpe: { min: 7, max: 8 } }), ctx).isHard).toBe(true);
    expect(classifyActivity(n({ rpe: { min: 3, max: 4 } }), ctx).kind).toBe('easy');
  });
  it('provider estimates and official races', () => {
    expect(classifyActivity(n({ isEstimate: true, declaredKind: 'test' }), ctx).effortKind).toBe('estimate');
    expect(classifyActivity(n({ isOfficialRace: true }), ctx)).toMatchObject({ kind: 'test', effortKind: 'max_test' });
  });
  it('classifyActivities uses only earlier activities for context (no look-ahead)', () => {
    const raws = [
      run('2031-02-01', 8, '6:00', { id: 'first', avgHr: 150 }),
      run('2031-02-05', 5, '4:10', { id: 'hard', avgHr: 185, maxHr: 192 }),
      run('2031-02-08', 8, '6:00', { id: 'later', avgHr: 150 }),
    ];
    const out = classifyActivities(normalizeActivities(raws), { asOf: '2031-02-10', thresholdPaceSPerKm: 270 });
    // 'first' had no observed HR max available yet → only pace evidence
    expect(out[0]!.classification.reasons.some((r) => r.key.startsWith('hr_'))).toBe(false);
    expect(out[2]!.classification.reasons.some((r) => r.key === 'hr_low')).toBe(true);
    expect(out[2]!.classification.kind).toBe('easy');
  });
});

describe('fitness: profile, ranges, dedupe', () => {
  const acts = classify(
    [
      run('2031-01-20', 8, '6:00', { id: 'e1', avgHr: 141 }),
      run('2031-02-01', 10, '0:00', { id: 'ctrl', avgPace: null, movingTime: '46:00', declaredKind: 'quality', avgHr: 171 }),
      run('2031-02-20', 5, '0:00', { id: 'test5k', avgPace: null, movingTime: '21:00', elapsedTime: '21:00', declaredKind: 'test', declaredEffort: 'max_test', rpe: 10, avgHr: 182, maxHr: 191 }),
      strength('2031-02-21', { id: 's1', muscleGroups: ['legs'], legsLoad: 'heavy' }),
    ],
    '2031-03-01',
  );

  it('observed HR max is labelled observed', () => {
    const p = deriveFitnessProfile(acts, '2031-03-01');
    expect(p.observedHrMax).toEqual({ bpm: 191, kind: 'observed', activityId: 'test5k', localDate: '2031-02-20' });
    expect(p.notes.some((x) => x.key === 'hrmax_observed')).toBe(true);
  });
  it('pace ranges come from the best recent max test and are revisable', () => {
    const p = deriveFitnessProfile(acts, '2031-03-01');
    expect(p.basis?.activityId).toBe('test5k');
    expect(p.confidence).toBe('high');
    // threshold pace = pace of the Riegel-equivalent 60-minute effort
    const d60 = 5000 * Math.pow(3600 / 1260, 1 / 1.07);
    expect(p.thresholdPaceSPerKm).toBeCloseTo(3600 / (d60 / 1000), 6);
    const zone = (z: string) => p.paceRanges.find((r) => r.zone === z)!;
    expect(zone('easy').paceSPerKm!.min).toBeCloseTo(p.thresholdPaceSPerKm! * 1.16, 6);
    expect(zone('hm').paceSPerKm!.min).toBeCloseTo((riegel(1260, 5000, 21097.5) / 21.0975) * 0.99, 6);
    expect(zone('easy').paceSPerKm!.min).toBeGreaterThan(zone('threshold').paceSPerKm!.max);
    expect(zone('threshold').paceSPerKm!.min).toBeGreaterThan(zone('interval').paceSPerKm!.max);
    expect(p.paceRanges.every((r) => r.revisable === true)).toBe(true);
    expect(zone('easy').rpe).toEqual({ min: 2, max: 4 });
  });
  it('no look-ahead: before the test the basis is the controlled session, with low confidence', () => {
    const p = deriveFitnessProfile(acts, '2031-02-10');
    expect(p.basis?.activityId).toBe('ctrl');
    expect(p.confidence).toBe('low');
    expect(p.notes.some((x) => x.key === 'basis_controlled')).toBe(true);
    expect(p.observedHrMax?.bpm).toBe(171);
  });
  it('without reference efforts: RPE-only ranges, no invented paces', () => {
    const p = deriveFitnessProfile(classify([run('2031-02-01', 8, '6:00')], '2031-03-01'), '2031-03-01');
    expect(p.basis).toBeNull();
    expect(p.thresholdPaceSPerKm).toBeNull();
    expect(p.paceRanges.every((r) => r.paceSPerKm === null)).toBe(true);
    expect(p.paceRanges.find((r) => r.zone === 'interval')!.rpe).toEqual({ min: 8, max: 9 });
  });
  it('dedupes an imported activity against a manual record, keeping the manual one', () => {
    const list = normalizeActivities([
      { ...base, id: 'strava-1', source: 'strava', distance: { value: 10.05, unit: 'km' }, movingTime: '50:20' },
      { ...base, id: 'manual-1', source: 'manual' },
      { ...base, id: 'manual-2', source: 'manual', start: '2031-02-11' },
    ]);
    const { kept, duplicates } = dedupeActivities(list);
    expect(kept.map((a) => a.id)).toEqual(['manual-1', 'manual-2']);
    expect(duplicates).toEqual([{ keptId: 'manual-1', droppedId: 'strava-1' }]);
  });
});
