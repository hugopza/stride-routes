import type { ISODate, Weekday } from "./types";

export const DEFAULT_TZ = "Europe/Madrid";

/** Calendar date (YYYY-MM-DD) of `instant` as seen in `timeZone`. */
export function dateInTz(instant: Date, timeZone: string = DEFAULT_TZ): ISODate {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(instant);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** Offset in minutes of `timeZone` relative to UTC at `instant` (e.g. +60 for CET). */
export function tzOffsetMinutes(instant: Date, timeZone: string = DEFAULT_TZ): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(instant);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const asUTC = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return Math.round((asUTC - Math.floor(instant.getTime() / 1000) * 1000) / 60000);
}

/**
 * Convert a local wall-clock time ("YYYY-MM-DDTHH:mm") in `timeZone` to a UTC Date.
 * Handles DST by re-evaluating the offset at the candidate instant.
 */
export function zonedLocalToUtc(local: string, timeZone: string = DEFAULT_TZ): Date {
  const [d, t = "00:00"] = local.split("T");
  const [y, m, day] = d.split("-").map(Number);
  const [hh, mm] = t.split(":").map(Number);
  const guess = Date.UTC(y, m - 1, day, hh, mm);
  let offset = tzOffsetMinutes(new Date(guess), timeZone);
  let result = guess - offset * 60000;
  const offset2 = tzOffsetMinutes(new Date(result), timeZone);
  if (offset2 !== offset) {
    offset = offset2;
    result = guess - offset * 60000;
  }
  return new Date(result);
}

/** Local wall time formatted back from an instant ("YYYY-MM-DDTHH:mm"). */
function localOf(instant: Date, timeZone: string): string {
  const p = new Intl.DateTimeFormat("en-CA", {
    timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
  }).formatToParts(instant);
  const g = (t: string) => p.find((x) => x.type === t)?.value ?? "";
  return `${g("year")}-${g("month")}-${g("day")}T${g("hour")}:${g("minute")}`;
}

/**
 * True when `local` does not exist in `timeZone` (skipped by a DST jump,
 * e.g. 2027-03-28T02:30 in Europe/Madrid). Such inputs must be rejected.
 * Repeated (ambiguous) times resolve to the FIRST occurrence (summer time).
 */
export function isNonexistentLocalTime(local: string, timeZone: string = DEFAULT_TZ): boolean {
  return localOf(zonedLocalToUtc(local, timeZone), timeZone) !== local.slice(0, 16);
}

/** Pure calendar arithmetic on YYYY-MM-DD strings (timezone-free). */
export function addDays(date: ISODate, days: number): ISODate {
  const [y, m, d] = date.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

export function diffDays(from: ISODate, to: ISODate): number {
  const [y1, m1, d1] = from.split("-").map(Number);
  const [y2, m2, d2] = to.split("-").map(Number);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86400000);
}

/** ISO weekday 0=Mon … 6=Sun for a calendar date. */
export function weekdayOf(date: ISODate): Weekday {
  const [y, m, d] = date.split("-").map(Number);
  const js = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0=Sun
  return ((js + 6) % 7) as Weekday;
}

/** Monday of the ISO week containing `date`. */
export function weekStart(date: ISODate): ISODate {
  return addDays(date, -weekdayOf(date));
}

export interface Countdown {
  /** Calendar days between today and race day in the race timezone. */
  days: number;
  /** Milliseconds until the gun (can be negative when past). */
  msToStart: number;
  isRaceDay: boolean;
  isPast: boolean;
}

/** Countdown to a race, computed dynamically for `now` in the race timezone. */
export function raceCountdown(
  startLocal: string,
  now: Date,
  timeZone: string = DEFAULT_TZ,
): Countdown {
  const start = zonedLocalToUtc(startLocal, timeZone);
  const today = dateInTz(now, timeZone);
  const raceDay = startLocal.slice(0, 10);
  const days = diffDays(today, raceDay);
  const msToStart = start.getTime() - now.getTime();
  return { days, msToStart, isRaceDay: days === 0, isPast: msToStart < 0 && days <= 0 };
}

const CA_MONTHS_SHORT = ["gen", "febr", "març", "abr", "maig", "juny", "jul", "ag", "set", "oct", "nov", "des"];

export function formatShortDate(date: ISODate): string {
  const [, m, d] = date.split("-").map(Number);
  return `${d} ${CA_MONTHS_SHORT[m - 1]}`;
}
