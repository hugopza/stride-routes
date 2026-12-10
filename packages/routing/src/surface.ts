/**
 * ORS extra-info decoding (surface, waytype, waycategory).
 *
 * Adapted from legacy OpenRouteServiceProvider: classifySurfaceValue, classifyWaytypeValue,
 * isMajorWaycategory, getSummaryItemDistanceMeters, summarizeExtraByClass, mergeClassDistances.
 *
 * Fixes vs legacy (see docs/reviews/stride-audit-codex.md §2):
 * - surface and waytype are kept SEPARATE: waytype never overrides measured surface
 *   (legacy averaged both into one asphalt/trail ratio).
 * - exact code tables only (ORS returns numeric IDs). No substring matching, so a textual
 *   "unpaved" can never match "paved".
 * - complete surface table (legacy dropped cobblestone, fine gravel, woodchips into "ignored").
 * - `amount` is a percentage (0.5 => 0.5 %), never a 0..1 fraction.
 * - a summary covering only part of the route is NOT stretched to the whole route: the
 *   unclassified remainder is reported as `unknown`.
 * - waycategory bits follow the documented table (1 Highway, 2 Tollways, 4 Steps, 8 Ferry, 16 Ford).
 */
import {
  SURFACE_CLASSES,
  WAY_TYPE_CLASSES,
  type SurfaceBreakdown,
  type SurfaceClass,
  type WayCategoryMetres,
  type WayTypeBreakdown,
  type WayTypeClass,
} from "./types";

/** ORS surface IDs -> class. https://giscience.github.io/openrouteservice/api-reference/endpoints/directions/extra-info/surface */
export const ORS_SURFACE_CODES: Readonly<Record<number, SurfaceClass>> = {
  0: "unknown",
  1: "paved",
  2: "unpaved",
  3: "paved", // asphalt
  4: "paved", // concrete
  5: "paved", // cobblestone
  6: "other", // metal
  7: "other", // wood
  8: "compacted", // compacted gravel
  9: "compacted", // fine gravel
  10: "unpaved", // gravel
  11: "unpaved", // dirt
  12: "unpaved", // ground
  13: "unknown", // ice
  14: "paved", // paving stones
  15: "unpaved", // sand
  16: "unpaved", // woodchips
  17: "unpaved", // grass
  18: "compacted", // grass paver
};

/** ORS waytype IDs. https://giscience.github.io/openrouteservice/api-reference/endpoints/directions/extra-info/waytype */
export const ORS_WAYTYPE_CODES: Readonly<Record<number, WayTypeClass>> = {
  0: "unknown",
  1: "state_road",
  2: "road",
  3: "street",
  4: "path",
  5: "track",
  6: "cycleway",
  7: "footway",
  8: "steps",
  9: "ferry",
  10: "construction",
};

export const ORS_WAYCATEGORY_BITS = {
  highway: 1,
  tollways: 2,
  steps: 4,
  ferry: 8,
  ford: 16,
} as const;

export interface OrsExtraSummaryItem {
  value?: unknown;
  distance?: unknown;
  amount?: unknown;
}

/** Parses an extra value strictly: finite integer number or an all-digit string. Anything else -> null. */
export function parseCode(value: unknown): number | null {
  if (typeof value === "number" && Number.isInteger(value)) return value;
  if (typeof value === "string" && /^\d+$/.test(value.trim())) return Number(value.trim());
  return null;
}

export function classifySurfaceCode(value: unknown): SurfaceClass {
  const code = parseCode(value);
  return code === null ? "unknown" : (ORS_SURFACE_CODES[code] ?? "unknown");
}

export function classifyWayTypeCode(value: unknown): WayTypeClass {
  const code = parseCode(value);
  return code === null ? "unknown" : (ORS_WAYTYPE_CODES[code] ?? "unknown");
}

/**
 * Metres covered by one summary item. Prefers `distance`; falls back to `amount` as a
 * percentage of the route. Returns 0 when neither is usable.
 */
export function summaryItemMetres(item: OrsExtraSummaryItem, routeLengthM: number): number {
  if (typeof item.distance === "number" && Number.isFinite(item.distance) && item.distance > 0) {
    return item.distance;
  }
  if (typeof item.amount === "number" && Number.isFinite(item.amount) && item.amount > 0 && routeLengthM > 0) {
    return (Math.min(item.amount, 100) / 100) * routeLengthM;
  }
  return 0;
}

function emptyRecord<K extends string>(keys: readonly K[]): Record<K, number> {
  return Object.fromEntries(keys.map((k) => [k, 0])) as Record<K, number>;
}

/**
 * Build a breakdown in metres whose total equals `routeLengthM`. Classified metres are scaled
 * down only if the summary over-counts; any shortfall goes to `unknown`.
 */
/** Keep only well-formed summary items (objects); anything else in an optional extra is ignored. */
export function sanitizeSummary(summary: unknown): OrsExtraSummaryItem[] | undefined {
  if (!Array.isArray(summary)) return undefined;
  return summary.filter((i): i is OrsExtraSummaryItem => typeof i === "object" && i !== null && !Array.isArray(i));
}

function breakdownFromSummary<K extends string>(
  rawSummary: unknown,
  keys: readonly K[],
  classify: (value: unknown) => K,
  unknownKey: K,
  routeLengthM: number,
): Record<K, number> | null {
  const summary = sanitizeSummary(rawSummary);
  if (!summary || summary.length === 0 || !(routeLengthM > 0)) return null;
  const out = emptyRecord(keys);
  let classified = 0;
  for (const item of summary) {
    const metres = summaryItemMetres(item, routeLengthM);
    if (metres <= 0) continue;
    out[classify(item.value)] += metres;
    classified += metres;
  }
  if (classified <= 0) return null;
  if (classified > routeLengthM) {
    const k = routeLengthM / classified;
    for (const key of keys) out[key] *= k;
  } else {
    out[unknownKey] += routeLengthM - classified;
  }
  return out;
}

export function surfaceBreakdownFromSummary(
  summary: unknown,
  routeLengthM: number,
): SurfaceBreakdown | null {
  return breakdownFromSummary(summary, SURFACE_CLASSES, classifySurfaceCode, "unknown", routeLengthM);
}

export function wayTypeBreakdownFromSummary(
  summary: unknown,
  routeLengthM: number,
): WayTypeBreakdown | null {
  return breakdownFromSummary(summary, WAY_TYPE_CLASSES, classifyWayTypeCode, "unknown", routeLengthM);
}

export function wayCategoriesFromSummary(
  rawSummary: unknown,
  routeLengthM: number,
): WayCategoryMetres | null {
  const summary = sanitizeSummary(rawSummary);
  if (!summary || summary.length === 0 || !(routeLengthM > 0)) return null;
  const out: WayCategoryMetres = { highway: 0, tollways: 0, steps: 0, ferry: 0, ford: 0, classifiedM: 0 };
  for (const item of summary) {
    const metres = summaryItemMetres(item, routeLengthM);
    const code = parseCode(item.value);
    if (metres <= 0 || code === null) continue;
    out.classifiedM += metres;
    for (const [name, bit] of Object.entries(ORS_WAYCATEGORY_BITS) as Array<[keyof typeof ORS_WAYCATEGORY_BITS, number]>) {
      if ((code & bit) === bit) out[name] += metres;
    }
  }
  if (out.classifiedM <= 0) return null;
  out.classifiedM = Math.min(out.classifiedM, routeLengthM);
  return out;
}

export function scaleBreakdown<K extends string>(b: Record<K, number>, factor: number): Record<K, number> {
  return Object.fromEntries(Object.entries(b).map(([k, v]) => [k, (v as number) * factor])) as Record<K, number>;
}

export function scaleWayCategories(w: WayCategoryMetres, factor: number): WayCategoryMetres {
  return {
    highway: w.highway * factor,
    tollways: w.tollways * factor,
    steps: w.steps * factor,
    ferry: w.ferry * factor,
    ford: w.ford * factor,
    classifiedM: w.classifiedM * factor,
  };
}

export function breakdownTotal(b: Record<string, number>): number {
  return Object.values(b).reduce((s, v) => s + v, 0);
}

export function addBreakdowns<K extends string>(a: Record<K, number> | null, b: Record<K, number> | null): Record<K, number> | null {
  if (!a || !b) return null;
  return Object.fromEntries(Object.keys(a).map((k) => [k, a[k as K] + (b[k as K] ?? 0)])) as Record<K, number>;
}

export function addWayCategories(a: WayCategoryMetres | null, b: WayCategoryMetres | null): WayCategoryMetres | null {
  if (!a || !b) return null;
  return {
    highway: a.highway + b.highway,
    tollways: a.tollways + b.tollways,
    steps: a.steps + b.steps,
    ferry: a.ferry + b.ferry,
    ford: a.ford + b.ford,
    classifiedM: a.classifiedM + b.classifiedM,
  };
}
