import { average, maximum, trackRules } from './shared.js';
import { DEFAULT_IMPORT_RULES } from './types.js';
import type { ActivityLap } from './types.js';

type TrackRules = ReturnType<typeof trackRules>;

export interface TrackPoint {
  position: { lat: number; lon: number } | null;
  time: number | null;
  elevation: number | null;
  hr: number | null;
  cadence: number | null;
  distance?: number | null;
}

interface Edge {
  distance: number | null;
  elapsed: number | null;
  moving: number | null;
}

function haversine(a: NonNullable<TrackPoint['position']>, b: NonNullable<TrackPoint['position']>): number {
  const radians = Math.PI / 180;
  const hav = Math.sin((b.lat - a.lat) * radians / 2) ** 2 +
    Math.cos(a.lat * radians) * Math.cos(b.lat * radians) * Math.sin((b.lon - a.lon) * radians / 2) ** 2;
  return 2 * 6_371_008.8 * Math.asin(Math.sqrt(Math.min(1, hav)));
}

function measureEdge(a: TrackPoint, b: TrackPoint, rules: TrackRules): Edge {
  const measuredDistance = a.distance != null && b.distance != null && b.distance >= a.distance
    ? b.distance - a.distance : null;
  const distance = measuredDistance ?? (a.position && b.position ? haversine(a.position, b.position) : null);
  const elapsed = a.time !== null && b.time !== null && b.time >= a.time ? (b.time - a.time) / 1000 : null;
  const moving = elapsed !== null && distance !== null && (elapsed > 0 || distance === 0)
    ? (distance > 0 && distance / elapsed >= rules.movingSpeedThresholdMps ? elapsed : 0)
    : null;
  return { distance, elapsed, moving };
}

export function sumKnown(values: readonly (number | null)[]): number | null {
  let total = 0;
  for (const value of values) {
    if (value === null) return null;
    total += value;
  }
  return values.length ? total : null;
}

function smoothedGain(series: readonly number[], rules: TrackRules): number {
  const radius = (rules.elevationSmoothingWindow - 1) / 2;
  let low = series[0]!;
  let high = low;
  let climbing = false;
  let total = 0;
  for (let index = 1; index < series.length; index++) {
    const height = index >= radius && index + radius < series.length && radius > 0
      ? series.slice(index - radius, index + radius + 1).sort((a, b) => a - b)[radius]!
      : series[index]!;
    if (climbing) {
      high = Math.max(high, height);
      if (height < high && high - height >= rules.elevationThresholdM) {
        total += high - low;
        low = height;
        climbing = false;
      }
    } else {
      low = Math.min(low, height);
      if (height > low && height - low >= rules.elevationThresholdM) {
        high = height;
        climbing = true;
      }
    }
  }
  return total + (climbing ? high - low : 0);
}

function elevationGain(segments: readonly TrackPoint[][], rules: TrackRules): number | null {
  const gains: number[] = [];
  for (const segment of segments) {
    let series: number[] = [];
    for (const point of segment) {
      if (point.elevation === null) {
        if (series.length >= 2) gains.push(smoothedGain(series, rules));
        series = [];
      } else {
        series.push(point.elevation);
      }
    }
    if (series.length >= 2) gains.push(smoothedGain(series, rules));
  }
  return sumKnown(gains);
}

export function measureTrack(segments: readonly TrackPoint[][], rules: TrackRules) {
  const edges: Edge[] = [];
  const splitEdges: Edge[] = [];
  const hr: number[] = [];
  const cadence: number[] = [];
  let start: number | null = null;
  let end: number | null = null;
  let latest: number | null = null;
  let seenSegment = false;
  let completeBounds = true;
  for (const segment of segments) {
    if (!segment.length) continue;
    const first = segment[0]!.time;
    if (seenSegment) {
      const gap = end !== null && first !== null && first >= end ? (first - end) / 1000 : null;
      splitEdges.push({ distance: 0, elapsed: gap, moving: 0 });
    }
    seenSegment = true;
    end = segment.at(-1)!.time;
    completeBounds &&= first !== null && end !== null;
    let previous: TrackPoint | undefined;
    for (const point of segment) {
      if (point.time !== null) {
        start = start === null ? point.time : Math.min(start, point.time);
        completeBounds &&= latest === null || point.time >= latest;
        latest = point.time;
      }
      if (point.hr !== null) hr.push(point.hr);
      if (point.cadence !== null) cadence.push(point.cadence);
      if (previous) {
        const edge = measureEdge(previous, point, rules);
        edges.push(edge);
        splitEdges.push(edge);
      }
      previous = point;
    }
  }
  return {
    splitEdges,
    start,
    end: completeBounds ? end : null,
    distanceM: sumKnown(edges.map(edge => edge.distance)),
    movingTimeS: sumKnown(edges.map(edge => edge.moving)),
    elapsedTimeS: start !== null && end !== null && completeBounds && (edges.length > 0 || splitEdges.length > 0)
      ? (end - start) / 1000 : null,
    elevationGainM: elevationGain(segments, rules),
    avgHr: average(hr),
    maxHr: maximum(hr),
    avgCadenceRpm: average(cadence),
  };
}

export function kilometreSplits(
  edges: readonly Edge[],
  distance: number | null,
  maxSplits: number = DEFAULT_IMPORT_RULES.maxKilometreSplits,
): ActivityLap[] | null {
  // Bound the loop below: a few points alternating across the globe would otherwise
  // allocate millions of laps (each edge can be ~20,000 km).
  if (distance === null || !Number.isFinite(distance) || distance / 1000 > maxSplits) return null;
  const laps: ActivityLap[] = [];
  const kilometre = 1000;
  const epsilon = 1e-8;
  let metres = 0;
  let elapsed: number | null = 0;
  let moving: number | null = 0;

  function accumulate(edge: Edge, fraction: number) {
    elapsed = elapsed === null || edge.elapsed === null ? null : elapsed + edge.elapsed * fraction;
    moving = moving === null || edge.moving === null ? null : moving + edge.moving * fraction;
  }

  function finishLap() {
    laps.push({ distanceM: metres, elapsedTimeS: elapsed, movingTimeS: moving, avgHr: null, maxHr: null });
    metres = 0;
    elapsed = 0;
    moving = 0;
  }

  for (const edge of edges) {
    const length = edge.distance!;
    if (length === 0) {
      accumulate(edge, 1);
      continue;
    }
    let remaining = length;
    while (remaining > 0) {
      if (metres >= kilometre - epsilon) finishLap();
      const step = Math.min(remaining, kilometre - metres);
      accumulate(edge, step / length);
      metres += step;
      remaining -= step;
    }
  }
  if (metres > 0) finishLap();
  return laps;
}
