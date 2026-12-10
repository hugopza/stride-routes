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
