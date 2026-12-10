import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { DEFAULT_IMPORT_RULES } from './types.js';
import type { ImportOptions, SportType, TrackImportOptions } from './types.js';

export const DEFAULT_TIMEZONE = 'Europe/Madrid';

export function contentHash(content: string): string {
  return bytesToHex(sha256(utf8ToBytes(content)));
}

export function numeric(value: string | undefined, min: number, max = Infinity): number | null {
  if (!value || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value)) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= min && parsed <= max ? parsed : null;
}

export function heartRate(value: string | undefined): number | null {
  return numeric(value, 1, DEFAULT_IMPORT_RULES.maxHeartRateBpm);
}

export function sportFromText(text: string | null | undefined): SportType | undefined {
  switch (text?.toLowerCase().replace(/[-_\s]+/g, '')) {
    case 'run': case 'running': case 'cursa': case 'virtualrun': return 'run';
    case 'trailrunning': case 'trailrun': return 'trail_run';
    case 'bike': case 'biking': case 'cycle': case 'cycling': case 'ride': case 'roadcycling': case 'mountainbiking':
    case 'mountainbikeride': case 'gravelride': case 'virtualride': case 'ebikeride': case 'emountainbikeride': return 'ride';
    case 'walk': case 'walking': case 'caminada': return 'walk';
    case 'hike': case 'hiking': case 'senderisme': return 'hike';
    case 'swim': case 'swimming': return 'swim';
    case 'strength': case 'strengthtraining': case 'weighttraining': return 'strength';
    case 'other': return 'other';
    default: return undefined;
  }
}

export function trackRules(options: TrackImportOptions) {
  const {
    movingSpeedThresholdMps = DEFAULT_IMPORT_RULES.movingSpeedThresholdMps,
    elevationSmoothingWindow = DEFAULT_IMPORT_RULES.elevationSmoothingWindow,
    elevationThresholdM = DEFAULT_IMPORT_RULES.elevationThresholdM,
    maxKilometreSplits = DEFAULT_IMPORT_RULES.maxKilometreSplits,
  } = options.rules ?? {};
  if (!Number.isFinite(movingSpeedThresholdMps) || movingSpeedThresholdMps < 0 ||
      !Number.isFinite(elevationThresholdM) || elevationThresholdM < 0 ||
      !Number.isSafeInteger(elevationSmoothingWindow) || elevationSmoothingWindow < 1 ||
      elevationSmoothingWindow % 2 !== 1 ||
      !Number.isSafeInteger(maxKilometreSplits) || maxKilometreSplits < 1) {
    throw new RangeError('Track thresholds must be nonnegative, the smoothing window a positive odd integer and the split limit a positive integer');
  }
  return { movingSpeedThresholdMps, elevationSmoothingWindow, elevationThresholdM, maxKilometreSplits };
}

export function inputLimit(options: ImportOptions): number {
  const limit = options.maxInputChars ?? DEFAULT_IMPORT_RULES.maxInputChars;
  if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError('maxInputChars must be a positive integer');
  return limit;
}

/** Throws before parsing so oversized uploads never reach the XML tree builder. */
export function assertInputSize(content: string, options: ImportOptions): void {
  if (typeof content !== 'string') throw new TypeError('Import content must be a string');
  if (content.length > inputLimit(options)) throw new RangeError('Import file is too large');
}

export function dateContext(options: ImportOptions) {
  const timezone = options.timezone ?? DEFAULT_TIMEZONE;
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    timeZoneName: 'longOffset',
  });
  return { timezone, formatter };
}

function offsetAt(time: number, formatter: Intl.DateTimeFormat): number {
  const offset = formatter.formatToParts(time).find(part => part.type === 'timeZoneName')?.value;
  if (offset === 'GMT') return 0;
  const match = /^GMT([+-])(\d\d):(\d\d)(?::(\d\d))?$/.exec(offset ?? '');
  if (!match) throw new RangeError('Unsupported timezone offset');
  const seconds = Number(match[2]) * 3600 + Number(match[3]) * 60 + Number(match[4] ?? 0);
  return (match[1] === '-' ? -1 : 1) * seconds * 1000;
}

/** Returns null for invalid dates and for local wall times that are skipped or repeated. */
export function parseDate(value: string | undefined, formatter: Intl.DateTimeFormat, allowDateOnly = false): number | null {
  if (!value) return null;
  const match = /^(\d{4}-\d{2}-\d{2})(?:[Tt ](\d{2}:\d{2})(?::(\d{2})(\.\d+)?)?([Zz]|[+-]\d{2}:\d{2})?)?$/.exec(value);
  if (!match || (!allowDateOnly && !match[2])) return null;
  const clock = `${match[2] ?? '00:00'}:${match[3] ?? '00'}`;
  const iso = `${match[1]}T${clock}${match[4] ?? ''}`;
  const wallTime = Date.parse(`${iso}Z`);
  if (!Number.isFinite(wallTime) || new Date(wallTime).toISOString().slice(0, 19) !== `${match[1]}T${clock}`) {
    return null;
  }
  if (match[5]) {
    const instant = Date.parse(iso + match[5]);
    return Number.isFinite(instant) ? instant : null;
  }
  const dayMs = 86_400_000;
  const offsets = new Set([wallTime - dayMs, wallTime, wallTime + dayMs].map(time => offsetAt(time, formatter)));
  const candidates = [...offsets].map(offset => wallTime - offset)
    .filter(time => time + offsetAt(time, formatter) === wallTime);
  return candidates.length === 1 ? candidates[0]! : null;
}

export function average(values: readonly number[]): number | null {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}

export function maximum(values: readonly number[]): number | null {
  return values.reduce<number | null>((max, value) => max === null ? value : Math.max(max, value), null);
}
