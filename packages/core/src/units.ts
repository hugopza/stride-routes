import type { DistanceUnit, PauseStats, Range, RoundingMode, RpeValue, TimeBasis } from './types';

export const METERS_PER_KM = 1000;
export const METERS_PER_MILE = 1609.344;
export const HALF_MARATHON_M = 21097.5;
export const MARATHON_M = 42195;

/** Round with an explicit mode. A tiny epsilon avoids 2499.9999999 → down artefacts. */
export function roundTo(value: number, step = 1, mode: RoundingMode = 'nearest'): number {
  const q = value / step;
  const eps = 1e-9;
  const r = mode === 'down' ? Math.floor(q + eps) : mode === 'up' ? Math.ceil(q - eps) : Math.floor(q + 0.5 + eps);
  return r * step;
}

/**
 * Parse `ss`, `mm:ss`, `h:mm:ss` (also `1h30m05s`, `45'30"`) into seconds.
 * Returns `null` for anything that is not a valid non-negative duration.
 */
export function parseDuration(input: string | number | null | undefined): number | null {
  if (input === null || input === undefined) return null;
  if (typeof input === 'number') return Number.isFinite(input) && input >= 0 ? input : null;
  const s = input.trim().toLowerCase();
  if (s === '') return null;

  const hms = /^(?:(\d+)\s*h)?\s*(?:(\d+)\s*m(?:in)?)?\s*(?:(\d+(?:[.,]\d+)?)\s*s)?$/.exec(s);
  if (hms && (hms[1] !== undefined || hms[2] !== undefined || hms[3] !== undefined)) {
    return Number(hms[1] ?? 0) * 3600 + Number(hms[2] ?? 0) * 60 + Number((hms[3] ?? '0').replace(',', '.'));
  }
  const quote = /^(\d+)'\s*(?:(\d{1,2})(?:"|'')?)?$/.exec(s);
  if (quote) {
    const sec = Number(quote[2] ?? 0);
    return sec < 60 ? Number(quote[1]) * 60 + sec : null;
  }
  const parts = s.split(':');
  if (parts.length < 1 || parts.length > 3) return null;
  if (!parts.every((p, i) => (i === parts.length - 1 ? /^\d+(?:[.,]\d+)?$/.test(p) : /^\d+$/.test(p)))) return null;
  const nums = parts.map((p) => Number(p.replace(',', '.')));
  if (parts.length === 1) return nums[0] as number;
  const sec = nums[nums.length - 1] as number;
  const min = nums[nums.length - 2] as number;
  if (sec >= 60) return null;
  if (parts.length === 3) {
    if (min >= 60) return null;
    return (nums[0] as number) * 3600 + min * 60 + sec;
  }
  return min * 60 + sec;
}

/**
 * Format seconds as `m:ss` (< 1 h) or `h:mm:ss`.
 * Rounding rule: predictions/records → 'nearest' (default); required/goal times → 'down'
 * (never show a requirement that is slower than the real one).
 */
export function formatDuration(
  seconds: number | null | undefined,
  opts: { round?: RoundingMode; forceHours?: boolean } = {},
): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return '–';
  const total = roundTo(seconds, 1, opts.round ?? 'nearest');
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, '0');
  if (h > 0 || opts.forceHours) return `${h}:${String(m).padStart(2, '0')}:${ss}`;
  return `${m}:${ss}`;
}

/** Parse a pace like `4:15`, `4:15/km`, `6:52/mi`, `4'15"` into seconds per km. */
export function parsePace(input: string | number | null | undefined, per: 'km' | 'mi' = 'km'): number | null {
  if (input === null || input === undefined) return null;
  if (typeof input === 'number') {
    if (!Number.isFinite(input) || input <= 0) return null;
    return per === 'mi' ? (input * METERS_PER_KM) / METERS_PER_MILE : input;
  }
  let s = input.trim().toLowerCase();
  let unit: 'km' | 'mi' = per;
  const m = /^(.*?)\s*(?:min)?\s*\/\s*(km|mi)$/.exec(s);
  if (m) {
    s = (m[1] as string).trim();
    unit = m[2] as 'km' | 'mi';
  }
  const sec = parseDuration(s);
  if (sec === null || sec <= 0) return null;
  return unit === 'mi' ? (sec * METERS_PER_KM) / METERS_PER_MILE : sec;
}

/** Format s/km as `m:ss/km` (or per mile). Paces round to the nearest second. */
export function formatPace(
  sPerKm: number | null | undefined,
  opts: { per?: 'km' | 'mi'; round?: RoundingMode; suffix?: boolean } = {},
): string {
  if (sPerKm === null || sPerKm === undefined || !Number.isFinite(sPerKm) || sPerKm <= 0) return '–';
  const per = opts.per ?? 'km';
  const value = per === 'mi' ? (sPerKm * METERS_PER_MILE) / METERS_PER_KM : sPerKm;
  const text = formatDuration(value, { round: opts.round ?? 'nearest' });
  return opts.suffix === false ? text : `${text}/${per}`;
}

export function toMeters(value: number, unit: DistanceUnit): number {
  return unit === 'km' ? value * METERS_PER_KM : unit === 'mi' ? value * METERS_PER_MILE : value;
}

export function fromMeters(meters: number, unit: DistanceUnit): number {
  return unit === 'km' ? meters / METERS_PER_KM : unit === 'mi' ? meters / METERS_PER_MILE : meters;
}

/** `10.0 km`, `21.1 km`, `800 m`. */
export function formatDistance(
  meters: number | null | undefined,
  opts: { unit?: DistanceUnit; decimals?: number } = {},
): string {
  if (meters === null || meters === undefined || !Number.isFinite(meters)) return '–';
  const unit = opts.unit ?? (meters < 1000 ? 'm' : 'km');
  if (unit === 'm') return `${Math.round(meters)} m`;
  return `${fromMeters(meters, unit).toFixed(opts.decimals ?? 1)} ${unit}`;
}

/** s/km → m/s */
export function paceToSpeed(sPerKm: number): number {
  return METERS_PER_KM / sPerKm;
}

/** m/s → s/km */
export function speedToPace(mps: number): number {
  return METERS_PER_KM / mps;
}

/** Pace (s/km) from distance and time; `null` when either is missing or non-positive. */
export function paceFrom(distanceM: number | null | undefined, timeS: number | null | undefined): number | null {
  if (!distanceM || !timeS || distanceM <= 0 || timeS <= 0) return null;
  return timeS / (distanceM / METERS_PER_KM);
}

export function timeFromPace(distanceM: number, sPerKm: number): number {
  return (distanceM / METERS_PER_KM) * sPerKm;
}

export function pauseStats(movingTimeS: number | null | undefined, elapsedTimeS: number | null | undefined): PauseStats {
  const moving = movingTimeS ?? null;
  const elapsed = elapsedTimeS ?? null;
  if (moving === null || elapsed === null || elapsed <= 0 || moving > elapsed) {
    return { movingTimeS: moving, elapsedTimeS: elapsed, pausedTimeS: null, pauseRatio: null };
  }
  const paused = elapsed - moving;
  return { movingTimeS: moving, elapsedTimeS: elapsed, pausedTimeS: paused, pauseRatio: paused / elapsed };
}

/**
 * Pace on a chosen time basis. Training paces use moving time; tests and races
 * must use elapsed time (the clock does not stop). Falls back to the other basis
 * only when the requested one is missing.
 */
export function paceOn(
  a: { distanceM: number | null; movingTimeS: number | null; elapsedTimeS: number | null },
  basis: TimeBasis,
): number | null {
  const t = basis === 'moving' ? (a.movingTimeS ?? a.elapsedTimeS) : (a.elapsedTimeS ?? a.movingTimeS);
  return paceFrom(a.distanceM, t);
}

function isRange(v: unknown): v is Range {
  return typeof v === 'object' && v !== null && 'min' in v && 'max' in v;
}

/** Valid RPE (1–10, value or ordered range) or `null`. Never coerces unknown to 0. */
export function normalizeRpe(rpe: RpeValue | null | undefined): RpeValue | null {
  if (rpe === null || rpe === undefined) return null;
  const ok = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 1 && n <= 10;
  if (typeof rpe === 'number') return ok(rpe) ? rpe : null;
  if (isRange(rpe) && ok(rpe.min) && ok(rpe.max) && rpe.min <= rpe.max) {
    return rpe.min === rpe.max ? rpe.min : { min: rpe.min, max: rpe.max };
  }
  return null;
}

export function rpeMid(rpe: RpeValue | null | undefined): number | null {
  if (rpe === null || rpe === undefined) return null;
  return typeof rpe === 'number' ? rpe : (rpe.min + rpe.max) / 2;
}

export function rpeMin(rpe: RpeValue | null | undefined): number | null {
  if (rpe === null || rpe === undefined) return null;
  return typeof rpe === 'number' ? rpe : rpe.min;
}

export function rpeMax(rpe: RpeValue | null | undefined): number | null {
  if (rpe === null || rpe === undefined) return null;
  return typeof rpe === 'number' ? rpe : rpe.max;
}
