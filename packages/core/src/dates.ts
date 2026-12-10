import type { IsoInstant, LocalDate, Weekday } from './types';

export const DEFAULT_TIMEZONE = 'Europe/Madrid';
/** Monday-first. */
export const WEEKDAYS: readonly Weekday[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 86_400_000;

function toUtcMs(date: LocalDate): number {
  const m = DATE_RE.exec(date);
  if (!m) throw new Error(`Invalid local date: ${date}`);
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

function fromUtcMs(ms: number): LocalDate {
  const d = new Date(ms);
  const y = String(d.getUTCFullYear()).padStart(4, '0');
  const mo = String(d.getUTCMonth() + 1).padStart(2, '0');
  const da = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${mo}-${da}`;
}

/** True for a real calendar date written `YYYY-MM-DD`. */
export function isLocalDate(value: unknown): value is LocalDate {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return false;
  return fromUtcMs(toUtcMs(value)) === value;
}

const formatterCache = new Map<string, Intl.DateTimeFormat>();
function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let f = formatterCache.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatterCache.set(timeZone, f);
  }
  return f;
}

interface Parts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function partsAt(ms: number, timeZone: string): Parts {
  const out: Record<string, number> = {};
  for (const p of formatterFor(timeZone).formatToParts(new Date(ms))) {
    if (p.type !== 'literal') out[p.type] = Number(p.value);
  }
  return {
    year: out.year ?? 0,
    month: out.month ?? 1,
    day: out.day ?? 1,
    hour: (out.hour ?? 0) % 24,
    minute: out.minute ?? 0,
    second: out.second ?? 0,
  };
}

/** Offset of `timeZone` from UTC at the given instant, minutes (CET = 60, CEST = 120). */
export function tzOffsetMinutes(instant: IsoInstant | number, timeZone: string = DEFAULT_TIMEZONE): number {
  const ms = typeof instant === 'number' ? instant : Date.parse(instant);
  if (Number.isNaN(ms)) throw new Error(`Invalid instant: ${String(instant)}`);
  const p = partsAt(ms, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return Math.round((asUtc - Math.floor(ms / 1000) * 1000) / 60_000);
}

/** Calendar date of an instant in `timeZone`. */
export function toLocalDate(instant: IsoInstant | number, timeZone: string = DEFAULT_TIMEZONE): LocalDate {
  const ms = typeof instant === 'number' ? instant : Date.parse(instant);
  if (Number.isNaN(ms)) throw new Error(`Invalid instant: ${String(instant)}`);
  const p = partsAt(ms, timeZone);
  return `${String(p.year).padStart(4, '0')}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

/**
 * Instant of a local wall-clock time. In a DST gap (spring forward) the time is
 * shifted forward; in an overlap (fall back) the earlier instant is returned.
 */
export function localDateTimeToInstant(
  date: LocalDate,
  minutesFromMidnight = 0,
  timeZone: string = DEFAULT_TIMEZONE,
): IsoInstant {
  const wall = toUtcMs(date) + minutesFromMidnight * 60_000;
  // Offsets in force a day before and a day after cover any single transition.
  const before = tzOffsetMinutes(wall - DAY_MS, timeZone);
  const after = tzOffsetMinutes(wall + DAY_MS, timeZone);
  const valid: number[] = [];
  for (const off of new Set([before, after])) {
    const cand = wall - off * 60_000;
    if (tzOffsetMinutes(cand, timeZone) === off) valid.push(cand);
  }
  // Overlap → earliest valid instant. Gap → apply the pre-transition offset (moves forward).
  const ms = valid.length > 0 ? Math.min(...valid) : wall - before * 60_000;
  return new Date(ms).toISOString();
}

/** Instant at which the local day starts. */
export function startOfLocalDay(date: LocalDate, timeZone: string = DEFAULT_TIMEZONE): IsoInstant {
  return localDateTimeToInstant(date, 0, timeZone);
}

/** 24 normally; 23 / 25 on DST transition days. */
export function localDayLengthHours(date: LocalDate, timeZone: string = DEFAULT_TIMEZONE): number {
  const a = Date.parse(startOfLocalDay(date, timeZone));
  const b = Date.parse(startOfLocalDay(addDays(date, 1), timeZone));
  return (b - a) / 3_600_000;
}

/** Calendar arithmetic: independent of DST. */
export function addDays(date: LocalDate, days: number): LocalDate {
  return fromUtcMs(toUtcMs(date) + Math.round(days) * DAY_MS);
}

/** `a − b` in calendar days. */
export function diffDays(a: LocalDate, b: LocalDate): number {
  return Math.round((toUtcMs(a) - toUtcMs(b)) / DAY_MS);
}

export function weekdayOf(date: LocalDate): Weekday {
  const js = new Date(toUtcMs(date)).getUTCDay(); // 0 = Sunday
  return WEEKDAYS[(js + 6) % 7] as Weekday;
}

export function compareDates(a: LocalDate, b: LocalDate): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function maxDate(...dates: Array<LocalDate | null | undefined>): LocalDate | null {
  let best: LocalDate | null = null;
  for (const d of dates) if (d && (best === null || d > best)) best = d;
  return best;
}

export function minDate(...dates: Array<LocalDate | null | undefined>): LocalDate | null {
  let best: LocalDate | null = null;
  for (const d of dates) if (d && (best === null || d < best)) best = d;
  return best;
}

/** `count` consecutive dates starting at `start`. */
export function dateRange(start: LocalDate, count: number): LocalDate[] {
  const out: LocalDate[] = [];
  for (let i = 0; i < count; i++) out.push(addDays(start, i));
  return out;
}

/** Calendar days from "now" (instant) to a local date, computed in `timeZone`. */
export function daysUntil(target: LocalDate, now: IsoInstant, timeZone: string = DEFAULT_TIMEZONE): number {
  return diffDays(target, toLocalDate(now, timeZone));
}
