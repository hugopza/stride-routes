import { describe, expect, it } from 'vitest';
import type { RunBlock } from '../src/types';
import { analyzeRun, evaluateWorkBlocks, SPLITS_VERSION, type RunStreams } from '../src/splits';

/** Synthetic 1 Hz recording. `speed` in m/s; `gapS` = the watch was paused that long. */
type Part = { s: number; speed: number; hr?: number | null; climb?: number; gapS?: number };

/** Repeatable noise: every test sees the same recording. */
function noise(seed: number) {
  let x = seed;
  return () => ((x = (x * 16807) % 2147483647) / 2147483647) * 2 - 1;
}

function record(parts: Part[], gps = 0): Required<RunStreams> & { time: number[]; distance: number[] } {
  const rnd = noise(7);
  const out = { time: [0], distance: [0], heartRate: [parts[0]?.hr ?? null] as (number | null)[], altitude: [100] as (number | null)[], cadence: [170] as (number | null)[] };
  let drift = 0;
  for (const p of parts) {
    if (p.gapS) {
      out.time.push((out.time.at(-1) as number) + p.gapS);
      out.distance.push(out.distance.at(-1) as number);
      out.heartRate.push(p.hr ?? null);
      out.altitude.push(out.altitude.at(-1) as number);
      out.cadence.push(170);
    }
    for (let i = 0; i < p.s; i++) {
      // GPS error moves slowly, it is not white.
      drift = drift * 0.9 + rnd() * gps;
      out.time.push((out.time.at(-1) as number) + 1);
      out.distance.push((out.distance.at(-1) as number) + (p.speed > 0 ? Math.max(0, p.speed + drift) : 0));
      out.heartRate.push(p.hr === undefined ? 150 : p.hr);
      out.altitude.push((out.altitude.at(-1) as number) + (p.climb ?? 0) / p.s);
      out.cadence.push(170);
    }
  }
  return out;
}

const pace = (sPerKm: number) => 1000 / sPerKm;
const sum = (v: number[]) => v.reduce((a, b) => a + b, 0);

function block(o: Partial<RunBlock>): RunBlock {
  return { reps: 1, workMin: null, workDistanceM: null, zone: 'threshold', paceSPerKm: { min: 253, max: 259 }, rpe: { min: 6, max: 7 }, recoveryMin: 0, recoveryType: 'none', ...o } as RunBlock;
}
const REPS = [block({ reps: 4, workMin: 3, recoveryMin: 2, recoveryType: 'jog' })];

/** Warm-up, `n` blocks with jogs between them, cool-down. */
function session(n: number, work: Part, rest: Part, easy = pace(330)): Part[] {
  const parts: Part[] = [{ s: 720, speed: easy, hr: 135 }];
  for (let i = 0; i < n; i++) parts.push(work, ...(i < n - 1 ? [rest] : []));
  return [...parts, { s: 600, speed: easy, hr: 140 }];
}

describe('splits per km', () => {
  it('cuts every km and keeps the real length of the last one', () => {
    const d = analyzeRun(record([{ s: 1000, speed: 2.5, hr: 140 }, { s: 200, speed: 4, hr: 170 }]))!;
    expect(d.version).toBe(SPLITS_VERSION);
    expect(d.splits.map((s) => s.distanceM)).toEqual([1000, 1000, 1000, 300]);
    expect(d.splits.map((s) => s.timeS)).toEqual([400, 400, 325, 75]);
    expect(d.splits[0]?.avgHrBpm).toBe(140);
    // 200 s at 140 and 125 s at 170.
    expect(d.splits[2]?.avgHrBpm).toBe(152);
    expect(d.splits[3]?.avgHrBpm).toBe(170);
  });

  it('interpolates when one sample covers more than a km boundary', () => {
    const d = analyzeRun({ time: [0, 300, 900], distance: [0, 900, 3100] })!;
    expect(d.splits.map((s) => s.distanceM)).toEqual([1000, 1000, 1000, 100]);
    expect(sum(d.splits.map((s) => s.timeS))).toBeCloseTo(900, 0);
  });

  it('missing heart rate, altitude and cadence are null, never 0', () => {
    const d = analyzeRun({ time: [0, 500, 1000], distance: [0, 1000, 2000], heartRate: [null, null, 0], altitude: [null, null, null], cadence: [0, 0, 0] })!;
    expect(d.splits[0]).toMatchObject({ avgHrBpm: null, gainM: null, lossM: null, cadenceSpm: null });
    expect(d).toMatchObject({ gainM: null, lossM: null, cadenceSpm: null, drift: null });
  });

  it('a km whose heart rate is mostly missing has none; a short dropout is ignored', () => {
    const d = analyzeRun(record([{ s: 300, speed: 2.5, hr: null }, { s: 100, speed: 2.5, hr: 150 }, { s: 60, speed: 2.5, hr: null }, { s: 340, speed: 2.5, hr: 150 }]))!;
    expect(d.splits.map((s) => s.avgHrBpm)).toEqual([null, 150]);
  });

  it('takes pauses out of the time and reports them, whether the watch stopped or the runner did', () => {
    const stopped = analyzeRun(record([{ s: 200, speed: 2.5 }, { s: 200, speed: 2.5, gapS: 90 }]))!;
    const standing = analyzeRun(record([{ s: 200, speed: 2.5 }, { s: 90, speed: 0 }, { s: 200, speed: 2.5 }]))!;
    for (const d of [stopped, standing]) {
      expect(d.splits).toHaveLength(1);
      expect(d.splits[0]).toMatchObject({ distanceM: 1000, timeS: 400, pausedS: 90 });
      expect(d.pausedS).toBe(90);
    }
  });

  it('a recording gap with normal progress is running, not a pause', () => {
    const d = analyzeRun({ time: [0, 100, 160, 400], distance: [0, 250, 400, 1000] })!;
    expect(d.splits[0]).toMatchObject({ timeS: 400, pausedS: 0 });
  });

  it('distance never goes back and bad samples are skipped', () => {
    const d = analyzeRun({ time: [0, 100, null, 200, 200, 400], distance: [0, 260, 300, 250, 900, 1000] })!;
    expect(sum(d.splits.map((s) => s.distanceM))).toBe(1000);
    expect(d.splits.every((s) => s.timeS > 0)).toBe(true);
  });

  it('climb ignores the sensor noise and is given per km', () => {
    const r = record([{ s: 400, speed: 2.5, climb: 0 }, { s: 400, speed: 2.5, climb: 30 }]);
    const rnd = noise(3);
    const d = analyzeRun({ ...r, altitude: r.altitude!.map((a) => (a as number) + rnd() * 0.3) })!;
    expect(d.splits[0]?.gainM).toBe(0);
    expect(d.splits[1]?.gainM).toBeGreaterThanOrEqual(28);
    expect(d.splits[1]?.gainM).toBeLessThanOrEqual(31);
  });

  it('nothing usable gives null', () => {
    expect(analyzeRun({ time: [], distance: [] })).toBeNull();
    expect(analyzeRun({ time: [0, 10], distance: [null, null] })).toBeNull();
    expect(analyzeRun({ time: [0, 600], distance: [0, 0] })).toBeNull();
  });
});

describe('heart rate drift', () => {
  const flat = (a: number, b: number): Part[] => [{ s: 1800, speed: 2.9, hr: a }, { s: 1800, speed: 2.9, hr: b }];
  it('measures a long steady flat run', () => {
    expect(analyzeRun(record(flat(140, 140), 0.1))!.drift?.pct).toBeCloseTo(0, 0);
    expect(analyzeRun(record(flat(140, 155), 0.1))!.drift!.pct).toBeGreaterThan(5);
  });
  it('says nothing when the halves cannot be compared', () => {
    const short = [{ s: 1500, speed: 2.9 }];
    const faster = [{ s: 1800, speed: 2.7 }, { s: 1800, speed: 3.2 }];
    const uphill = [{ s: 1800, speed: 2.9, climb: 0 }, { s: 1800, speed: 2.9, climb: 60 }];
    const paused = [{ s: 1800, speed: 2.9 }, { s: 1800, speed: 2.9, gapS: 120 }];
    for (const parts of [short, faster, uphill, paused]) expect(analyzeRun(record(parts))!.drift).toBeNull();
    const noAltitude = record(flat(140, 150));
    expect(analyzeRun({ ...noAltitude, altitude: null })!.drift).toBeNull();
  });
});

describe('planned versus done', () => {
  const evaluate = (parts: Part[], blocks = REPS, gps = 0.08) => evaluateWorkBlocks({ blocks }, analyzeRun(record(parts, gps))!);
  const jog: Part = { s: 120, speed: pace(380), hr: 150 };

  it('finds each repetition among warm-up, recoveries and GPS noise', () => {
    const r = evaluate(session(4, { s: 180, speed: pace(256), hr: 172 }, jog));
    expect(r).toMatchObject({ status: 'matched', planned: 4 });
    expect(r!.blocks).toHaveLength(4);
    for (const [i, b] of r!.blocks.entries()) {
      expect(Math.abs(b.startS - (720 + i * 300))).toBeLessThanOrEqual(15);
      expect(Math.abs(b.paceSPerKm - 256)).toBeLessThan(6);
      expect(b.avgHrBpm).toBeGreaterThan(165);
      expect(b.targetPaceSPerKm).toEqual({ min: 253, max: 259 });
    }
  });

  it('says in which direction each block missed the target', () => {
    const work = (p: number): Part => ({ s: 180, speed: pace(p) });
    const r = evaluate([{ s: 720, speed: pace(340) }, work(244), jog, work(256), jog, work(256), jog, work(270), { s: 600, speed: pace(340) }], REPS, 0);
    expect(r!.blocks.map((b) => b.verdict)).toEqual(['faster', 'in', 'in', 'slower']);
  });

  it('walking or standing recoveries work too, and a short stop does not cut a block', () => {
    const work: Part = { s: 180, speed: pace(256) };
    expect(evaluate(session(4, work, { s: 120, speed: 0 }))!.blocks).toHaveLength(4);
    expect(evaluate(session(4, work, { s: 110, speed: pace(380), gapS: 60 }))!.blocks).toHaveLength(4);
    const parts = session(4, work, jog);
    parts.splice(1, 1, { s: 90, speed: pace(256) }, { s: 90, speed: pace(256), gapS: 12 });
    expect(evaluate(parts)!.blocks.map((b) => Math.round(b.durationS / 30))).toEqual([6, 6, 6, 6]);
  });

  it('fewer or more repetitions are counted as they are', () => {
    const work: Part = { s: 180, speed: pace(256) };
    expect(evaluate(session(3, work, jog))).toMatchObject({ status: 'matched', planned: 4, blocks: { length: 3 } });
    expect(evaluate(session(5, work, jog))).toMatchObject({ status: 'matched', planned: 4, blocks: { length: 5 } });
  });

  it('a steady run, or blocks of another length, are not forced to fit', () => {
    expect(evaluate([{ s: 2400, speed: pace(300) }])).toMatchObject({ status: 'unclear', blocks: [] });
    expect(evaluate(session(2, { s: 480, speed: pace(256) }, jog))).toMatchObject({ status: 'unclear' });
    // Hardly faster than the rest of the run.
    expect(evaluate(session(4, { s: 180, speed: pace(320) }, { s: 120, speed: pace(330) }))).toMatchObject({ status: 'unclear' });
  });

  it('two stretches that fit one planned block equally well are ambiguous', () => {
    const tempo: Part = { s: 900, speed: pace(256) };
    const one = [block({ workMin: 15 })];
    expect(evaluate(session(1, tempo, jog), one)).toMatchObject({ status: 'matched', blocks: { length: 1 } });
    expect(evaluate(session(2, tempo, { s: 400, speed: pace(330) }), one, 0)).toMatchObject({ status: 'unclear', reason: 'ambiguous' });
  });

  it('a timed distance is measured in metres', () => {
    const r = evaluate([{ s: 720, speed: pace(340) }, { s: 1200, speed: pace(240) }, { s: 300, speed: pace(380) }], [block({ workDistanceM: 5000, paceSPerKm: null })]);
    expect(r!.status).toBe('matched');
    expect(Math.abs(r!.blocks[0]!.distanceM - 5000)).toBeLessThan(150);
    expect(r!.blocks[0]!.verdict).toBeNull();
  });

  it('goal pace inside a long run, with easy blocks around it', () => {
    const plan = [block({ zone: 'easy', workMin: 60 }), block({ workMin: 20 }), block({ zone: 'easy', workMin: 10 })];
    const r = evaluate([{ s: 3600, speed: pace(335) }, { s: 1200, speed: pace(256) }, { s: 600, speed: pace(340) }], plan);
    expect(r).toMatchObject({ status: 'matched', planned: 1 });
    expect(Math.abs(r!.blocks[0]!.paceSPerKm - 256)).toBeLessThan(4);
  });

  it('a progressive run has no edges to look for, and an easy one nothing to compare', () => {
    const parts = [{ s: 2400, speed: pace(300) }];
    expect(evaluate(parts, [block({ zone: 'easy', workMin: 20 }), block({ zone: 'steady', workMin: 15 }), block({ workMin: 10 })])).toMatchObject({ status: 'unclear', reason: 'continuous_change' });
    expect(evaluate(parts, [block({ zone: 'easy', workMin: 40 })])).toBeNull();
  });
});
