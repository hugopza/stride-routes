/**
 * Elevation profile and gain/loss.
 * Adapted from legacy deriveAscentFromCoordinates: that summed every positive delta (noise
 * inflates gain) and returned only ascent. Here: hysteresis threshold, ascent + descent,
 * min/max, and `null` (never 0) when any vertex lacks elevation.
 */
import { haversineM } from "./geo";
import type { GeoPoint } from "./types";

export interface GainLoss {
  ascentM: number;
  descentM: number;
  minM: number;
  maxM: number;
}

export interface ElevationSample {
  distanceM: number;
  elevationM: number;
}

export function hasFullElevation(geometry: readonly GeoPoint[]): boolean {
  return geometry.length >= 2 && geometry.every((p) => typeof p.ele === "number" && Number.isFinite(p.ele));
}

/**
 * Cumulative gain/loss with a hysteresis threshold (default 3 m) so DEM noise does not count.
 * Returns null if elevation is missing on any vertex.
 */
export function computeGainLoss(geometry: readonly GeoPoint[], thresholdM = 3): GainLoss | null {
  if (!hasFullElevation(geometry)) return null;
  const eles = geometry.map((p) => p.ele as number);
  let ascent = 0;
  let descent = 0;
  let ref = eles[0]!;
  let min = ref;
  let max = ref;
  for (const e of eles) {
    if (e < min) min = e;
    if (e > max) max = e;
    const d = e - ref;
    if (d >= thresholdM) { ascent += d; ref = e; }
    else if (d <= -thresholdM) { descent -= d; ref = e; }
  }
  return { ascentM: Math.round(ascent), descentM: Math.round(descent), minM: Math.round(min), maxM: Math.round(max) };
}

export const CLIMB_RULES = {
  version: "climb-1.0.0",
  /** The surface model counts roofs and bridges: single points jump 5-30 m in flat cities. */
  stepM: 20,
  medianHalfWindow: 7,
  meanHalfWindow: 4,
  thresholdM: 5,
} as const;

export interface ClimbSeries {
  stepM: number;
  /** Smoothed elevation and cumulative climb / descent every `stepM` metres. */
  ele: number[];
  up: number[];
  down: number[];
}

/**
 * Smoothed elevation along the route: median over ~300 m (drops roofs, bridges and spikes), then a
 * moving average, then 5 m hysteresis. An ESTIMATE: short steep ramps are flattened by design.
 * Calibrated on public places (flat coast cities vs a hill town), see README. Null without elevation.
 */
export function climbSeries(geometry: readonly GeoPoint[]): ClimbSeries | null {
  if (!hasFullElevation(geometry)) return null;
  const R = CLIMB_RULES;
  let total = 0;
  for (let i = 1; i < geometry.length; i += 1) total += haversineM(geometry[i - 1]!, geometry[i]!);
  if (!(total > 0)) return null;
  const stepM = Math.max(R.stepM, total / 10_000);
  const raw: number[] = [geometry[0]!.ele as number];
  let walked = 0;
  let next = stepM;
  for (let i = 1; i < geometry.length; i += 1) {
    const a = geometry[i - 1]!;
    const b = geometry[i]!;
    const seg = haversineM(a, b);
    while (seg > 0 && next <= walked + seg) {
      raw.push((a.ele as number) + ((b.ele as number) - (a.ele as number)) * ((next - walked) / seg));
      next += stepM;
    }
    walked += seg;
  }
  raw.push(geometry[geometry.length - 1]!.ele as number);
  const roll = (xs: number[], half: number, f: (w: number[]) => number) => xs.map((_, i) => f(xs.slice(Math.max(0, i - half), i + half + 1)));
  const median = (w: number[]) => { const s = [...w].sort((x, y) => x - y); return s[s.length >> 1]!; };
  const mean = (w: number[]) => w.reduce((x, y) => x + y, 0) / w.length;
  const ele = roll(roll(raw, R.medianHalfWindow, median), R.meanHalfWindow, mean);
  const up = [0];
  const down = [0];
  let ref = ele[0]!;
  for (let i = 1; i < ele.length; i += 1) {
    const d = ele[i]! - ref;
    up.push(up[i - 1]! + (d >= R.thresholdM ? d : 0));
    down.push(down[i - 1]! + (d <= -R.thresholdM ? -d : 0));
    if (Math.abs(d) >= R.thresholdM) ref = ele[i]!;
  }
  return { stepM, ele, up, down };
}

/** Estimated climb and descent from the smoothed profile (see `climbSeries`). */
export function estimateClimb(geometry: readonly GeoPoint[]): GainLoss | null {
  const s = climbSeries(geometry);
  if (!s) return null;
  return {
    ascentM: Math.round(s.up[s.up.length - 1]!),
    descentM: Math.round(s.down[s.down.length - 1]!),
    minM: Math.round(s.ele.reduce((a, b) => Math.min(a, b), Infinity)),
    maxM: Math.round(s.ele.reduce((a, b) => Math.max(a, b), -Infinity)),
  };
}

/** Distance/elevation series for a chart, downsampled to at most `maxSamples` points. Null without elevation. */
export function elevationProfile(geometry: readonly GeoPoint[], maxSamples = 200): ElevationSample[] | null {
  if (!hasFullElevation(geometry)) return null;
  const all: ElevationSample[] = [];
  let cum = 0;
  geometry.forEach((p, i) => {
    if (i > 0) cum += haversineM(geometry[i - 1]!, p);
    all.push({ distanceM: Math.round(cum), elevationM: p.ele as number });
  });
  if (all.length <= maxSamples) return all;
  const out: ElevationSample[] = [];
  const step = (all.length - 1) / (maxSamples - 1);
  for (let i = 0; i < maxSamples; i += 1) out.push(all[Math.round(i * step)]!);
  return out;
}
