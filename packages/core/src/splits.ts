/**
 * Per-kilometre splits and work blocks from the per-second recording of a run.
 *
 * No pace measured here feeds form, load or predictions, so it has its own version. Two things are
 * read from it: whether the planned blocks came out (`assessSessions`, HEUR-021) and whether a run
 * held fast work (`fastWorkS`, for the classification).
 *
 * Pauses: a stop of at least `pauseMinS` (the watch stopped recording, or it did not move) is
 * taken OUT of every time used for pace and reported apart (`pausedS`). Shorter stops stay in:
 * they cannot be told from GPS noise. So split times are moving times, like the pace shown for
 * the activity, and never hide that there was a stop.
 *
 * Missing is `null`, never 0: a split whose heart rate is known for less than half of its time
 * has no heart rate. All parameters are heuristics of the app, not findings of a study.
 */
import type { Range, RunBlock, RunSessionSpec } from './types';

export const SPLITS_VERSION = 1;

export const SPLIT_RULES = {
  /** Stops at least this long are pauses. */
  pauseMinS: 10,
  /** Below this speed (m/s) the runner is standing. */
  stillMps: 0.5,
  /** Share of a stretch's time with a valid reading needed to average HR or cadence. */
  minCoverage: 0.5,
  /** Change of direction (m) that counts as climbing: less is sensor noise. */
  climbStepM: 1,
  sections: { binS: 5, minBins: 4, maxMps: 8, /** Cost of one more section, in (m/s)² × bins. */ penalty: 0.6 },
  blocks: {
    /** A block may last this much more or less than planned. */
    toleranceShare: 0.2,
    toleranceMinS: 20,
    /** Distance blocks (tests). */
    toleranceDistanceShare: 0.06,
    /** A block must be at least this much faster than what comes right before and after it. */
    minContrast: 0.07,
    /** How far before and after it is compared (s). */
    contextS: 120,
    /** Only this small part of a block may be slower than this share of its speed (GPS dips). */
    minInnerShare: 0.85,
    maxSlowTimeShare: 0.12,
    /** Nor may the blocks of one series differ more than this from their mean. */
    maxSpread: 0.1,
    /** Stops inside a block (traffic light) that do not cut it. */
    bridgePauseS: 20,
    /** Rest between blocks, against the planned one. */
    minRestShare: 0.4,
    maxRestFactor: 2.5,
    maxRestExtraS: 60,
    /** Weight of a wrong duration against contrast. */
    offWeight: 0.2,
    /** Another reading this close to the best one makes it ambiguous. */
    ambiguousShare: 0.85,
    /** A stretch this much slower than the planned pace is not taken for the block. */
    maxSlowerShare: 0.12,
    /** Margin around the target range (s/km): GPS is not better than this. */
    paceMarginS: 2,
  },
  drift: {
    skipFirstS: 600,
    minMovingS: 2700,
    maxPausedS: 60,
    /** Speed of the halves, and of most of the run, must be this similar. */
    maxHalfSpeedDiff: 0.05,
    steadyBand: 0.1,
    steadyShare: 0.85,
    /** Average slope of the halves may differ this much (m per m). */
    maxSlopeDiff: 0.005,
    /** From here on the rise is mentioned. */
    notablePct: 5,
  },
} as const;

export interface RunStreams {
  /** Seconds since the start, increasing. */
  time: readonly (number | null)[];
  /** Cumulative metres. */
  distance: readonly (number | null)[];
  heartRate?: readonly (number | null)[] | null;
  altitude?: readonly (number | null)[] | null;
  /** Steps per minute, both feet. */
  cadence?: readonly (number | null)[] | null;
}

export interface KmSplit {
  /** Real length: 1000 m except the last one. */
  distanceM: number;
  /** Moving time (pauses out). */
  timeS: number;
  pausedS: number;
  avgHrBpm: number | null;
  gainM: number | null;
  lossM: number | null;
  cadenceSpm: number | null;
}

/** Stretch of fairly constant speed without pauses. The gap to the next one is a pause. */
export interface RunSection {
  /** Seconds since the start, on the clock (pauses included). */
  startS: number;
  durationS: number;
  distanceM: number;
  avgHrBpm: number | null;
}

export interface HrDrift {
  /** Loss of speed per heartbeat in the second half, in %. Negative = it improved. */
  pct: number;
}

export interface RunDetail {
  version: number;
  splits: KmSplit[];
  sections: RunSection[];
  pausedS: number;
  gainM: number | null;
  lossM: number | null;
  cadenceSpm: number | null;
  /** null = the run is not long, steady or flat enough to say anything. */
  drift: HrDrift | null;
}

interface Step {
  t: number;
  dt: number;
  dd: number;
  hr: number | null;
  cad: number | null;
  up: number | null;
  down: number | null;
  paused: boolean;
}

const known = (v: number | null | undefined): v is number => typeof v === 'number' && Number.isFinite(v);

function toSteps(s: RunStreams): Step[] {
  const R = SPLIT_RULES;
  const within = (v: number | null | undefined, lo: number, hi: number) => (known(v) && v >= lo && v <= hi ? v : null);
  const steps: Step[] = [];
  let t: number | null = null;
  let d = 0;
  let ref: number | null = null;
  const hasAltitude = !!s.altitude?.some(known);
  for (let i = 0; i < Math.min(s.time.length, s.distance.length); i++) {
    const ti = s.time[i];
    const di = s.distance[i];
    if (!known(ti) || !known(di)) continue;
    const alt = s.altitude?.[i];
    if (t === null) {
      t = ti;
      d = di;
      ref = known(alt) ? alt : null;
      continue;
    }
    if (ti <= t) continue;
    let up = 0;
    let down = 0;
    if (known(alt)) {
      if (ref === null) ref = alt;
      else if (Math.abs(alt - ref) >= R.climbStepM) {
        if (alt > ref) up = alt - ref;
        else down = ref - alt;
        ref = alt;
      }
    }
    // Distance never goes back.
    const dd = Math.max(0, di - d);
    steps.push({
      t, dt: ti - t, dd,
      hr: within(s.heartRate?.[i], 25, 250), cad: within(s.cadence?.[i], 60, 300),
      up: hasAltitude ? up : null, down: hasAltitude ? down : null, paused: false,
    });
    t = ti;
    d = Math.max(d, di);
  }
  for (let i = 0; i < steps.length; ) {
    let j = i;
    let still = 0;
    while (j < steps.length && (steps[j] as Step).dd / (steps[j] as Step).dt < R.stillMps) still += (steps[j++] as Step).dt;
    if (still >= R.pauseMinS) for (let k = i; k < j; k++) (steps[k] as Step).paused = true;
    i = Math.max(j, i + 1);
  }
  return steps;
}

/** Time-weighted averages of a stretch. */
class Tally {
  time = 0;
  distance = 0;
  paused = 0;
  private hr = 0;
  private hrT = 0;
  private cad = 0;
  private cadT = 0;
  private up = 0;
  private down = 0;
  private climb = false;
  add(s: Step, share = 1) {
    const dt = s.dt * share;
    this.distance += s.dd * share;
    if (s.up !== null && s.down !== null) {
      this.climb = true;
      this.up += s.up * share;
      this.down += s.down * share;
    }
    if (s.paused) {
      this.paused += dt;
      return;
    }
    this.time += dt;
    if (s.hr !== null) {
      this.hr += s.hr * dt;
      this.hrT += dt;
    }
    if (s.cad !== null) {
      this.cad += s.cad * dt;
      this.cadT += dt;
    }
  }
  private mean(sum: number, t: number): number | null {
    return t > 0 && t >= this.time * SPLIT_RULES.minCoverage ? sum / t : null;
  }
  get avgHr() { return this.mean(this.hr, this.hrT); }
  get cadence() { return this.mean(this.cad, this.cadT); }
  get gain() { return this.climb ? this.up : null; }
  get loss() { return this.climb ? this.down : null; }
}

const round = (v: number | null) => (v === null ? null : Math.round(v));
const tenth = (v: number) => Math.round(v * 10) / 10;

function kmSplits(steps: Step[]): KmSplit[] {
  const out: KmSplit[] = [];
  let acc = new Tally();
  const close = () => {
    out.push({
      distanceM: Math.round(acc.distance), timeS: tenth(acc.time), pausedS: Math.round(acc.paused), avgHrBpm: round(acc.avgHr),
      gainM: round(acc.gain), lossM: round(acc.loss), cadenceSpm: round(acc.cadence),
    });
    acc = new Tally();
  };
  for (const s of steps) {
    let left = 1;
    while (left > 0 && acc.distance + s.dd * left >= 1000 - 1e-6) {
      const share = Math.min(left, (1000 - acc.distance) / s.dd);
      acc.add(s, share);
      left -= share;
      close();
      if (left < 1e-9) left = 0;
    }
    if (left > 0) acc.add(s, left);
  }
  if (acc.distance >= 1 && acc.time > 0) close();
  return out;
}

/** Least-squares split of a speed series into constant pieces (exact, by dynamic programming). */
function breakpoints(speed: number[]): number[] {
  const { minBins, penalty } = SPLIT_RULES.sections;
  const n = speed.length;
  const S = new Float64Array(n + 1);
  const Q = new Float64Array(n + 1);
  speed.forEach((v, i) => {
    S[i + 1] = (S[i] as number) + v;
    Q[i + 1] = (Q[i] as number) + v * v;
  });
  const cost = (i: number, j: number) => (Q[j] as number) - (Q[i] as number) - ((S[j] as number) - (S[i] as number)) ** 2 / (j - i);
  const best = new Float64Array(n + 1).fill(Infinity);
  const from = new Int32Array(n + 1);
  best[0] = -penalty;
  for (let j = Math.min(minBins, n); j <= n; j++) {
    for (let i = 0; i <= j - Math.min(minBins, n); i++) {
      const c = (best[i] as number) + cost(i, j) + penalty;
      if (c < (best[j] as number)) {
        best[j] = c;
        from[j] = i;
      }
    }
  }
  const cuts = [n];
  for (let j = n; j > 0; j = from[j] as number) cuts.push(from[j] as number);
  return cuts.reverse();
}

function runSections(steps: Step[]): RunSection[] {
  const { binS, maxMps } = SPLIT_RULES.sections;
  const out: RunSection[] = [];
  for (let i = 0; i < steps.length; ) {
    if ((steps[i] as Step).paused) {
      i++;
      continue;
    }
    const bins: Tally[] = [];
    let bin = new Tally();
    const start = (steps[i] as Step).t;
    for (; i < steps.length && !(steps[i] as Step).paused; i++) {
      bin.add(steps[i] as Step);
      if (bin.time >= binS) {
        bins.push(bin);
        bin = new Tally();
      }
    }
    if (bin.time > 0) bins.push(bin);
    const cuts = breakpoints(bins.map((b) => Math.min(maxMps, b.distance / b.time)));
    let at = start;
    for (let c = 1; c < cuts.length; c++) {
      const part = bins.slice(cuts[c - 1], cuts[c]);
      const time = part.reduce((s, b) => s + b.time, 0);
      const withHr = part.filter((b) => b.avgHr !== null);
      const hrTime = withHr.reduce((s, b) => s + b.time, 0);
      out.push({
        startS: Math.round(at), durationS: Math.round(time), distanceM: Math.round(part.reduce((s, b) => s + b.distance, 0)),
        avgHrBpm: hrTime >= time * SPLIT_RULES.minCoverage ? Math.round(withHr.reduce((s, b) => s + (b.avgHr as number) * b.time, 0) / hrTime) : null,
      });
      at += time;
    }
  }
  return out.filter((s) => s.durationS > 0 && s.distanceM > 0);
}

/** Pace-to-HR ratio of the second half against the first, only when both halves are comparable. */
function hrDrift(steps: Step[], sections: RunSection[], altitude: boolean): HrDrift | null {
  const R = SPLIT_RULES.drift;
  const all = new Tally();
  for (const s of steps) all.add(s);
  if (all.time < R.minMovingS || all.paused > R.maxPausedS || !altitude) return null;
  const mean = all.distance / all.time;
  const steady = sections.filter((s) => Math.abs(s.distanceM / s.durationS / mean - 1) <= R.steadyBand).reduce((t, s) => t + s.durationS, 0);
  if (steady < all.time * R.steadyShare) return null;
  const rest = steps.filter((s) => s.t >= R.skipFirstS);
  const half = rest.reduce((d, s) => d + s.dd, 0) / 2;
  const a = new Tally();
  const b = new Tally();
  for (const s of rest) (a.distance < half ? a : b).add(s);
  const slope = (x: Tally) => ((x.gain ?? 0) - (x.loss ?? 0)) / x.distance;
  if (a.avgHr === null || b.avgHr === null || a.time <= 0 || b.time <= 0) return null;
  const [va, vb] = [a.distance / a.time, b.distance / b.time];
  if (Math.abs(vb / va - 1) > R.maxHalfSpeedDiff || Math.abs(slope(a) - slope(b)) > R.maxSlopeDiff) return null;
  return { pct: tenth((1 - vb / b.avgHr / (va / a.avgHr)) * 100) };
}

/** Everything kept from a recording. null = it has no usable time and distance. */
export function analyzeRun(streams: RunStreams): RunDetail | null {
  const steps = toSteps(streams);
  const splits = kmSplits(steps);
  if (splits.length === 0) return null;
  const all = new Tally();
  for (const s of steps) all.add(s);
  const sections = runSections(steps);
  return {
    version: SPLITS_VERSION, splits, sections, pausedS: Math.round(all.paused), gainM: round(all.gain), lossM: round(all.loss),
    cadenceSpm: round(all.cadence), drift: hrDrift(steps, sections, all.gain !== null),
  };
}

// ───────────────────────────── planned versus done ─────────────────────────────

export interface DoneBlock {
  startS: number;
  durationS: number;
  distanceM: number;
  paceSPerKm: number;
  avgHrBpm: number | null;
  targetPaceSPerKm: Range | null;
  /** null = the plan gives no pace. */
  verdict: 'in' | 'faster' | 'slower' | null;
}

export type WorkBlocksResult =
  /** `blocks` may be more or fewer than planned: what was recognised, in order. */
  | { status: 'matched'; planned: number; blocks: DoneBlock[] }
  | { status: 'unclear'; planned: number; reason: 'no_match' | 'ambiguous' | 'continuous_change'; blocks: [] };

interface Expected {
  seconds: number | null;
  metres: number | null;
  pace: Range | null;
  /** Planned rest until the next block. */
  restS: number;
}

/** A stretch of the run that could be one of the planned blocks. */
interface Candidate {
  startS: number;
  endS: number;
  durationS: number;
  distanceM: number;
  avgHrBpm: number | null;
  speed: number;
  score: number;
}

type Reading = { blocks: Candidate[]; score: number };

function expectedBlocks(blocks: readonly RunBlock[]): Expected[] {
  const out: Expected[] = [];
  for (const b of blocks) {
    const last = out[out.length - 1];
    if (b.zone === 'easy') {
      if (last) last.restS += (b.workMin ?? 0) * 60 * b.reps;
      continue;
    }
    for (let i = 0; i < b.reps; i++) {
      out.push({ seconds: b.workDistanceM === null && b.workMin !== null ? b.workMin * 60 : null, metres: b.workDistanceM, pace: b.paceSPerKm, restS: b.recoveryMin * 60 });
    }
  }
  return out;
}

/** How far a stretch is from what was planned (0 = exact); null when it does not fit. */
function misfit(durationS: number, distanceM: number, e: Expected): number | null {
  const R = SPLIT_RULES.blocks;
  if (e.metres !== null) {
    const off = Math.abs(distanceM / e.metres - 1);
    return off <= R.toleranceDistanceShare ? off : null;
  }
  if (e.seconds === null) return null;
  const off = Math.abs(durationS - e.seconds);
  return off <= Math.max(R.toleranceMinS, e.seconds * R.toleranceShare) ? off / e.seconds : null;
}

/** Speed on the clock between two instants (standing still counts as 0). null = outside the run. */
function speedBetween(sections: readonly RunSection[], from: number, to: number): number | null {
  if (to - from < SPLIT_RULES.sections.binS) return null;
  let d = 0;
  for (const s of sections) {
    const inside = Math.min(to, s.startS + s.durationS) - Math.max(from, s.startS);
    if (inside > 0) d += (s.distanceM * inside) / s.durationS;
  }
  return d / (to - from);
}

/** Every stretch that fits one planned block and is clearly faster than its surroundings. */
function candidatesFor(sections: readonly RunSection[], e: Expected): Candidate[] {
  const R = SPLIT_RULES.blocks;
  const first = sections[0] as RunSection;
  const last = sections[sections.length - 1] as RunSection;
  const runEnd = last.startS + last.durationS;
  // The rest right next to the block, without reaching the neighbouring one.
  const context = e.restS > 0 ? Math.min(R.contextS, e.restS * 0.8) : R.contextS;
  const out: Candidate[] = [];
  for (let i = 0; i < sections.length; i++) {
    let durationS = 0;
    let distanceM = 0;
    let hr = 0;
    let hrT = 0;
    let stopped = 0;
    for (let j = i; j < sections.length; j++) {
      const s = sections[j] as RunSection;
      const prev = sections[j - 1];
      if (j > i && prev) stopped += s.startS - prev.startS - prev.durationS;
      if (stopped > R.bridgePauseS) break;
      durationS += s.durationS;
      distanceM += s.distanceM;
      if (s.avgHrBpm !== null) {
        hr += s.avgHrBpm * s.durationS;
        hrT += s.durationS;
      }
      const off = misfit(durationS, distanceM, e);
      const speed = distanceM / durationS;
      if (off === null) continue;
      const slow = sections.slice(i, j + 1).filter((x) => x.distanceM / x.durationS < speed * R.minInnerShare);
      if (slow.reduce((t, x) => t + x.durationS, 0) > durationS * R.maxSlowTimeShare) continue;
      const startS = (sections[i] as RunSection).startS;
      const endS = s.startS + s.durationS;
      const before = speedBetween(sections, Math.max(first.startS, startS - context), startS);
      const after = speedBetween(sections, endS, Math.min(runEnd, endS + context));
      const around = [before, after].filter((v): v is number => v !== null);
      if (e.pace !== null && 1000 / speed > e.pace.max * (1 + R.maxSlowerShare)) continue;
      // The whole run as one block has nothing to stand out from.
      if (around.length === 0) continue;
      const contrast = Math.min(...around.map((v) => 1 - v / speed));
      if (contrast < R.minContrast) continue;
      out.push({ startS, endS, durationS, distanceM, speed, avgHrBpm: hrT >= durationS * SPLIT_RULES.minCoverage ? Math.round(hr / hrT) : null, score: contrast - R.offWeight * off });
    }
  }
  return out;
}

/** Best series of `expected.length` blocks in order with believable rests, and the runner-up elsewhere. */
function bestSeries(options: Candidate[][], expected: Expected[]): { best: Reading; ambiguous: boolean } | null {
  const R = SPLIT_RULES.blocks;
  const even = (blocks: Candidate[]) => {
    const mean = blocks.reduce((s, b) => s + b.speed, 0) / blocks.length;
    return blocks.every((b) => Math.abs(b.speed / mean - 1) <= R.maxSpread);
  };
  // For every candidate as the last block: the best series that ends there.
  let layer: Reading[] = (options[0] as Candidate[]).map((c) => ({ blocks: [c], score: c.score }));
  for (let k = 1; k < expected.length; k++) {
    const rest = (expected[k - 1] as Expected).restS;
    const next: Reading[] = [];
    for (const c of options[k] as Candidate[]) {
      let best: Reading | null = null;
      for (const r of layer) {
        const gap = c.startS - (r.blocks[k - 1] as Candidate).endS;
        if (gap < Math.max(20, rest * R.minRestShare) || gap > rest * R.maxRestFactor + R.maxRestExtraS) continue;
        const score = r.score + c.score;
        if ((best === null || score > best.score) && even([...r.blocks, c])) best = { blocks: [...r.blocks, c], score };
      }
      if (best) next.push(best);
    }
    layer = next;
  }
  if (layer.length === 0) return null;
  const best = layer.reduce((a, b) => (b.score > a.score ? b : a));
  const elsewhere = (r: Reading) =>
    r.blocks.some((c, k) => {
      const b = best.blocks[k] as Candidate;
      return Math.min(c.endS, b.endS) - Math.max(c.startS, b.startS) < b.durationS / 2;
    });
  return { best, ambiguous: layer.some((r) => r.score >= best.score * R.ambiguousShare && elsewhere(r)) };
}

/**
 * Seconds run at `maxPace` or faster in stretches of at least `minBoutS`, clearly faster than the
 * rest of the run. Strides are too short to count, and an even run has nothing that stands out: 0.
 */
export function fastWorkS(sections: readonly RunSection[], maxPaceSPerKm: number, o: { minBoutS: number; minContrast: number; minRestShare: number }): number {
  const fast = (s: RunSection) => s.distanceM > 0 && (s.durationS / s.distanceM) * 1000 <= maxPaceSPerKm;
  const bouts: Array<{ t: number; d: number; end: number }> = [];
  for (const s of sections.filter(fast)) {
    const last = bouts[bouts.length - 1];
    if (last && s.startS - last.end <= SPLIT_RULES.blocks.bridgePauseS) {
      last.t += s.durationS;
      last.d += s.distanceM;
      last.end = s.startS + s.durationS;
    } else bouts.push({ t: s.durationS, d: s.distanceM, end: s.startS + s.durationS });
  }
  const total = sections.reduce((a, s) => ({ t: a.t + s.durationS, d: a.d + s.distanceM }), { t: 0, d: 0 });
  const quick = bouts.reduce((a, b) => ({ t: a.t + b.t, d: a.d + b.d }), { t: 0, d: 0 });
  const rest = { t: total.t - quick.t, d: total.d - quick.d };
  if (rest.t < total.t * o.minRestShare || rest.d <= 0) return 0;
  return bouts.filter((b) => b.t >= o.minBoutS && (b.d / b.t) * (1 - o.minContrast) >= rest.d / rest.t).reduce((a, b) => a + b.t, 0);
}

/**
 * Finds the planned work blocks in what was run. It needs stretches that fit the planned time
 * (or distance), in order, clearly faster than what separates them. When that is not the case,
 * or more than one reading fits, it says so instead of guessing. null = nothing to compare.
 */
export function evaluateWorkBlocks(run: Pick<RunSessionSpec, 'blocks'>, detail: Pick<RunDetail, 'sections'>): WorkBlocksResult | null {
  const R = SPLIT_RULES.blocks;
  const expected = expectedBlocks(run.blocks);
  const planned = expected.length;
  if (planned === 0) return null;
  const unclear = (reason: Extract<WorkBlocksResult, { status: 'unclear' }>['reason']): WorkBlocksResult => ({ status: 'unclear', planned, reason, blocks: [] });
  // Progressive runs: the pace rises without rests, there is no edge to look for.
  if (run.blocks.some((b, i) => b.zone !== 'easy' && b.recoveryMin === 0 && (b.reps > 1 || (run.blocks[i + 1] !== undefined && run.blocks[i + 1]?.zone !== 'easy')))) return unclear('continuous_change');
  const { sections } = detail;
  if (sections.length === 0) return unclear('no_match');
  const series = (wanted: Expected[]) => {
    const cache = new Map<string, Candidate[]>();
    const options = wanted.map((e) => {
      const key = `${e.seconds}|${e.metres}|${e.restS}`;
      if (!cache.has(key)) cache.set(key, candidatesFor(sections, e));
      return cache.get(key) as Candidate[];
    });
    return bestSeries(options, wanted);
  };
  let found = series(expected);
  // Equal repetitions can also be counted: one more than planned, or fewer.
  const [one] = expected as [Expected];
  const equal = planned > 1 && expected.every((e, i) => e.seconds === one.seconds && e.metres === one.metres && (i === planned - 1 || e.restS === one.restS));
  if (equal) {
    const average = (r: { best: Reading } | null) => (r ? r.best.score / r.best.blocks.length : 0);
    const times = (n: number) => series(Array.from({ length: n }, () => one));
    if (found) {
      for (let n = planned + 1; n <= planned + 2; n++) {
        const more = times(n);
        if (!more || average(more) < average(found) * R.ambiguousShare) break;
        found = more;
      }
    } else {
      for (let n = planned - 1; n >= Math.max(2, Math.ceil(planned / 2)) && !found; n--) found = times(n);
    }
  }
  if (!found) return unclear('no_match');
  if (found.ambiguous) return unclear('ambiguous');
  return {
    status: 'matched',
    planned,
    blocks: found.best.blocks.map((c, k) => {
      const target = (expected[Math.min(k, planned - 1)] as Expected).pace;
      const pace = 1000 / c.speed;
      return {
        startS: c.startS, durationS: c.durationS, distanceM: c.distanceM, paceSPerKm: tenth(pace), avgHrBpm: c.avgHrBpm, targetPaceSPerKm: target,
        verdict: target === null ? null : pace < target.min - R.paceMarginS ? 'faster' : pace > target.max + R.paceMarginS ? 'slower' : 'in',
      };
    }),
  };
}
