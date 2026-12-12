import type { Activity, ExportBundle } from "./types";

/**
 * Validates a Stride JSON copy (`stride-export-v1`, see "Exportar JSON") before
 * it replaces the data on this device (local mode) or completes the account (Supabase mode). Pure, no I/O. Plan versions and
 * predictions may be empty: the engine builds the initial plan on next load.
 * Missing values must be `null`, never 0.
 */
export type ParseBundleResult =
  | { ok: true; bundle: ExportBundle }
  /** `field` names where the problem is; values are never echoed. */
  | { ok: false; field: string };

export const MAX_BUNDLE_CHARS = 5 * 1024 * 1024;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string";
const isNum = (v: unknown, min: number, max: number) => typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;
const isInt = (v: unknown, min: number, max: number) => isNum(v, min, max) && Number.isInteger(v);
const nullOr = (v: unknown, ok: (x: unknown) => boolean) => v === null || ok(v);
const optional = (v: unknown, ok: (x: unknown) => boolean) => v === undefined || nullOr(v, ok);
const oneOf = (v: unknown, xs: readonly string[]) => isStr(v) && xs.includes(v);

function isDate(v: unknown): boolean {
  if (!isStr(v) || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}
const isLocalDateTime = (v: unknown) => isStr(v) && /T([01]\d|2[0-3]):[0-5]\d$/.test(v) && isDate(v.slice(0, 10)) && v.length === 16;
const isInstant = (v: unknown) => isStr(v) && !Number.isNaN(Date.parse(v));

function isTimezone(v: unknown): boolean {
  if (!isStr(v) || !v) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: v });
    return true;
  } catch {
    return false;
  }
}

function validActivity(a: unknown): a is Activity {
  return (
    isObj(a) &&
    isStr(a.id) && a.id.length > 0 &&
    oneOf(a.provenance, ["manual", "intervals", "demo"]) &&
    (a.provenance === "intervals" ? isStr(a.externalId) && a.externalId.length > 0 : nullOr(a.externalId, isStr)) &&
    // A bare date means "time of day unknown".
    (isDate(a.startLocal) || isLocalDateTime(a.startLocal)) &&
    nullOr(a.distanceM, (x) => isNum(x, 1, 1_000_000)) &&
    nullOr(a.movingTimeSec, (x) => isNum(x, 1, 604_800)) &&
    nullOr(a.elapsedTimeSec, (x) => isNum(x, 1, 604_800)) &&
    nullOr(a.avgHr, (x) => isNum(x, 25, 250)) &&
    optional(a.maxHr, (x) => isNum(x, 25, 250)) &&
    nullOr(a.rpeMin, (x) => isNum(x, 1, 10)) &&
    nullOr(a.rpeMax, (x) => isNum(x, 1, 10)) &&
    nullOr(a.notes, isStr) &&
    oneOf(a.sport, ["run", "gym", "other"]) &&
    optional(a.effort, (x) => oneOf(x, ["race", "test", "controlled"])) &&
    optional(a.stoppedEarly, (x) => typeof x === "boolean") &&
    isInstant(a.createdAt)
  );
}

export function parseBundle(text: string): ParseBundleResult {
  const fail = (field: string): ParseBundleResult => ({ ok: false, field });
  if (text.length > MAX_BUNDLE_CHARS) return fail("size");
  let b: unknown;
  try {
    b = JSON.parse(text.replace(/^﻿/, ""));
  } catch {
    return fail("json");
  }
  if (!isObj(b) || b.schema !== "stride-export-v1") return fail("schema");

  const p = b.profile;
  if (
    !isObj(p) || !isStr(p.id) || !isStr(p.displayName) || !isTimezone(p.timezone) || !oneOf(p.locale, ["ca", "es", "en"]) ||
    !nullOr(p.birthYear, (x) => isInt(x, 1900, 2100)) || !nullOr(p.maxHr, (x) => isInt(x, 100, 250)) || !nullOr(p.restingHr, (x) => isInt(x, 25, 120))
  ) return fail("profile");

  const r = b.race;
  if (
    r !== null &&
    (!isObj(r) || !isStr(r.id) || !isStr(r.name) || !isLocalDateTime(r.startLocal) || !isTimezone(r.timezone) ||
      !isNum(r.distanceM, 1, 1_000_000) || !nullOr(r.goalTimeSec, (x) => isNum(x, 1, 604_800)) || !nullOr(r.notes, isStr))
  ) return fail("race");

  const av = b.availability;
  if (
    !Array.isArray(av) || av.length !== 7 || new Set(av.map((d) => (isObj(d) ? d.weekday : null))).size !== 7 ||
    !av.every((d) => isObj(d) && isInt(d.weekday, 0, 6) && typeof d.available === "boolean" && typeof d.gym === "boolean" && nullOr(d.maxMinutes, (x) => isInt(x, 1, 1440)))
  ) return fail("availability");

  const pr = b.preferences;
  if (
    !isObj(pr) || !isInt(pr.longRunWeekday, 0, 6) || !isInt(pr.runDaysPerWeek, 1, 7) || !isInt(pr.gymSessionsPerWeek, 0, 7) ||
    !oneOf(pr.theme, ["system", "light", "dark"])
  ) return fail("preferences");

  if (!Array.isArray(b.activities)) return fail("activities");
  const badActivity = b.activities.findIndex((a) => !validActivity(a));
  if (badActivity >= 0) return fail(`activities[${badActivity}]`);
  if (new Set(b.activities.map((a: Activity) => a.id)).size !== b.activities.length) return fail("activities");

  if (
    !Array.isArray(b.checkins) ||
    !b.checkins.every(
      (c) =>
        isObj(c) && isStr(c.id) && isDate(c.date) && oneOf(c.kind, ["pre", "post"]) && nullOr(c.feeling, (x) => isInt(x, 1, 5)) &&
        Array.isArray(c.reasons) && typeof c.pain === "boolean" && nullOr(c.rpe, (x) => isNum(x, 1, 10)),
    )
  ) return fail("checkins");
  if (!Array.isArray(b.planVersions) || !b.planVersions.every((v) => isObj(v) && isStr(v.id) && isInt(v.version, 1, 1e9) && Array.isArray(v.items) && nullOr(v.core, isObj)))
    return fail("planVersions");
  if (!Array.isArray(b.predictions) || !b.predictions.every((s) => isObj(s) && isStr(s.id) && isInstant(s.createdAt))) return fail("predictions");

  return { ok: true, bundle: b as unknown as ExportBundle };
}
