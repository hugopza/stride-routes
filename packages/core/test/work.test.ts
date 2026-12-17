import { describe, expect, it } from 'vitest';
import { addDays } from '../src/dates';
import { classifyActivities, deriveFitnessProfile, normalizeActivities } from '../src/fitness';
import { formEstimate } from '../src/estimate';
import { computeLoad } from '../src/load';
import { buildRunSession } from '../src/library';
import { withPaces } from '../src/rolling';
import type { RunSection } from '../src/splits';
import type { PaceZone, Range, RawActivity, RunSessionSpec } from '../src/types';
import { TODAY } from './fixtures';

/* What was really run inside a session decides what it was, not the average of the whole. Synthetic data. */
const THR = 271;
const ASOF = TODAY;
/** [seconds, pace] one after another. */
const sections = (...parts: Array<[number, number]>): RunSection[] => {
  let t = 0;
  return parts.map(([s, pace]) => {
    const x = { startS: t, durationS: s, distanceM: (s / pace) * 1000, avgHrBpm: null };
    t += s;
    return x;
  });
};
const run = (id: string, date: string, s: RunSection[], extra: Partial<RawActivity> = {}): RawActivity => {
  const time = s.reduce((a, x) => a + x.durationS, 0);
  return { id, source: 'demo', sport: 'run', start: `${date}T17:00:00Z`, distance: { value: s.reduce((a, x) => a + x.distanceM, 0), unit: 'm' }, movingTime: time, elapsedTime: time, avgHr: 150, maxHr: 178, ...extra };
};
const paces: Partial<Record<PaceZone, Range | null>> = { easy: { min: 296, max: 345 }, threshold: { min: THR * 0.98, max: THR * 1.04 }, hm: { min: THR * 1.01, max: THR * 1.05 } };
const twoBySix: Pick<RunSessionSpec, 'type' | 'blocks' | 'estDistanceM' | 'estDurationMin'> = {
  ...buildRunSession('tempo', { paces, easyPaceSPerKm: 318, maxMinutes: 60, maxWorkMin: 12 })!,
};
/** The planned blocks, as long as planned, with their rests; `pace` for the work. */
const asPlanned = (pace: number, jog = 305): RunSection[] => {
  const parts: Array<[number, number]> = [[720, jog]];
  for (const b of twoBySix.blocks) for (let k = 0; k < b.reps; k++) parts.push([(b.workMin ?? 0) * 60, pace], [Math.max(60, b.recoveryMin * 60), 360]);
  return sections(...parts, [900, jog]);
};
const opts = (id: string, s: RunSection[] | null, planned = true) => ({
  asOf: ASOF, thresholdPaceSPerKm: THR,
  ...(s ? { details: { [id]: { sections: s } } } : {}),
  ...(planned ? { planned: { [addDays(ASOF, -1)]: twoBySix } } : {}),
});
const before = [3, 5, 8, 10, 12].map((ago, k) => run(`e${k}`, addDays(ASOF, -ago), sections([2700, 320]), { rpe: 3, avgHr: 138 }));
const classify = (r: RawActivity, o: object) => classifyActivities(normalizeActivities([...before, r]), o);
const of = (r: RawActivity, o: object) => classify(r, o).find((a) => a.id === r.id)!.classification;
const YESTERDAY = addDays(ASOF, -1);

describe('HEUR-001/021 a run is what was run inside it', () => {
  const key = asPlanned(271);
  const r = run('k', YESTERDAY, key, { rpe: 4 });

  it('planned blocks that came out: quality and hard, although the average and the effort look easy', () => {
    expect(of(r, { asOf: ASOF, thresholdPaceSPerKm: THR }).kind).toBe('easy'); // without any detail or plan it cannot be known
    expect(of(r, opts('k', key))).toMatchObject({ kind: 'quality', isHard: true, mixedPace: true, effortKind: null });
    // The same without a plan for that day: the stretches speak for themselves.
    expect(of(r, opts('k', key, false))).toMatchObject({ kind: 'quality', isHard: true, mixedPace: true });
  });

  it('easy pace, form and load do not move with its average', () => {
    const basis = run('t', addDays(ASOF, -20), sections([2650, 265]), { declaredEffort: 'controlled', declaredKind: 'quality' });
    const all = (with_: boolean) => classifyActivities(normalizeActivities([...before, basis, ...(with_ ? [r] : [])]), opts('k', key));
    const easy = (xs: ReturnType<typeof all>) => deriveFitnessProfile(xs, ASOF).paceRanges.find((p) => p.zone === 'easy')!.paceSPerKm;
    expect(easy(all(true))).toEqual(easy(all(false)));
    expect(formEstimate(all(true), ASOF)).toEqual(formEstimate(all(false), ASOF));
    expect(computeLoad(all(true), ASOF).easyRunPaceSPerKm28).toBe(computeLoad(all(false), ASOF).easyRunPaceSPerKm28);
    expect(computeLoad(all(true), ASOF).lastHardDate).toBe(YESTERDAY);
    // A plan that had already taken the faster pace gets the right one back.
    const right = easy(all(true))!;
    const spec = buildRunSession('easy', { paces: { easy: { min: right.min * 0.983, max: right.max * 0.983 } }, easyPaceSPerKm: 310, targetDistanceM: 8000 })!;
    expect(withPaces(spec, { easy: right })?.paceSPerKm).toEqual(right);
  });

  it('no detail: the average tells whether the planned work fits in it', () => {
    expect(of(r, opts('k', null))).toMatchObject({ kind: 'quality', isHard: true, mixedPace: true, effortKind: null });
    // Almost no effort, or as slow as any easy run: it was a jog, or nobody knows.
    const jog = run('k', YESTERDAY, sections([3000, 325]), { rpe: 3, avgHr: 138 });
    expect(of(jog, opts('k', null)).isHard).toBe(false);
    expect(['easy', 'unknown']).toContain(of(jog, opts('k', null)).kind);
    // Nor is it proof of easy pace when the session was another one.
    expect(of(jog, opts('k', null)).mixedPace).toBe(true);
    // Half of it only: not enough to say that the work was done.
    expect(of(run('k', YESTERDAY, sections([1200, 290]), { rpe: 4 }), opts('k', null)).kind).not.toBe('quality');
  });

  it('a key session run as a jog stays easy, and counts as an easy run', () => {
    const s = sections([1500, 322], [1500, 318]);
    expect(of(run('k', YESTERDAY, s, { rpe: 3, avgHr: 138 }), opts('k', s))).toMatchObject({ kind: 'easy', isHard: false });
    expect(of(run('k', YESTERDAY, s, { rpe: 3, avgHr: 138 }), opts('k', s)).mixedPace).toBeUndefined();
  });

  it('a fast finish nobody planned', () => {
    const long = sections([2400, 320], [600, 268]);
    expect(of(run('k', YESTERDAY, long, { rpe: 4 }), opts('k', long, false))).toMatchObject({ kind: 'quality', isHard: true, mixedPace: true });
    // A short one does not make a hard day, but the average is no longer an easy pace.
    const short = sections([2700, 320], [240, 268]);
    expect(of(run('k', YESTERDAY, short, { rpe: 4 }), opts('k', short, false))).toMatchObject({ kind: 'easy', isHard: false, mixedPace: true });
    // In a long run: still the long run, hard as always, and no proof of easy pace.
    const l = sections([4800, 320], [900, 268]);
    expect(of(run('k', YESTERDAY, l, { rpe: 4 }), opts('k', l, false))).toMatchObject({ kind: 'long', isHard: true, mixedPace: true });
  });

  it('strides, a downhill and one quick kilometre do not make an easy run hard', () => {
    const strides = sections([2100, 320], ...Array.from({ length: 6 }, () => [[20, 215], [70, 340]] as Array<[number, number]>).flat());
    const c = of(run('k', YESTERDAY, strides, { rpe: 3, avgHr: 138 }), opts('k', strides, false));
    expect(c).toMatchObject({ kind: 'easy', isHard: false });
    expect(c.mixedPace).toBeUndefined();
    // A quicker easy run, all of it alike: nothing stands out.
    const even = sections([900, 300], [900, 287], [900, 297]);
    expect(of(run('k', YESTERDAY, even, { rpe: 3, avgHr: 138 }), opts('k', even, false)).isHard).toBe(false);
  });

  it('what the runner says still rules', () => {
    expect(of({ ...r, declaredKind: 'easy' }, opts('k', key)).kind).toBe('easy');
    expect(of({ ...r, declaredEffort: 'max_test' }, opts('k', key))).toMatchObject({ kind: 'test', effortKind: 'max_test' });
    expect(of({ ...r, rpe: 10 }, opts('k', key)).needsConfirmation).toBe(true);
  });

  it('two runs on the day: without detail only the one that looks like the session can be it', () => {
    const jog = run('j', YESTERDAY, sections([900, 300]), { rpe: 4, start: `${YESTERDAY}T07:00:00Z` });
    const xs = classifyActivities(normalizeActivities([...before, jog, r]), opts('k', null));
    expect(xs.find((a) => a.id === 'k')!.classification.kind).toBe('quality');
    expect(xs.find((a) => a.id === 'j')!.classification.isHard).toBe(false);
  });

  it('its average is not a pace to run easy at, and it still counts whole in the load', () => {
    const only = classifyActivities(normalizeActivities([r]), opts('k', key));
    const load = computeLoad(only, ASOF);
    expect(load.avgRunPaceSPerKm28).toBeNull();
    expect(load.last28.runDistanceM).toBeGreaterThan(5000);
  });

  it('blocks without a target pace are hard work unless the runner says it was a jog', () => {
    const blind = { ...twoBySix, blocks: twoBySix.blocks.map((b) => ({ ...b, paceSPerKm: null })) };
    const slow = asPlanned(370, 440);
    const o = { asOf: ASOF, details: { k: { sections: slow } }, planned: { [YESTERDAY]: blind } };
    const kind = (rpe?: number) => classifyActivities(normalizeActivities([run('k', YESTERDAY, slow, { avgHr: null, maxHr: null, ...(rpe ? { rpe } : {}) })]), o)[0]!.classification;
    expect(kind(7).isHard).toBe(true);
    expect(kind(2).isHard).toBe(false);
  });

  it('paces go when nothing supports them any more; the goal pace stays', () => {
    const spec = buildRunSession('tempo', { paces, easyPaceSPerKm: 318, maxMinutes: 60, maxWorkMin: 12 })!;
    expect(withPaces(spec, {})).toBeNull();
    const bare = withPaces(spec, {}, true)!;
    expect(bare.blocks.every((b) => b.paceSPerKm === null || b.zone === 'goal')).toBe(true);
    expect(bare.paceSPerKm).toBeNull();
    const moved = withPaces(spec, { ...paces, easy: { min: 320, max: 360 } })!;
    expect(moved.paceSPerKm).toEqual({ min: 320, max: 360 });
    expect(bare.estDistanceM).toBe(spec.estDistanceM);
    expect(withPaces(bare, {}, true)).toBeNull();
  });
});
