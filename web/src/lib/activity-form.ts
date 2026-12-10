import type { NewActivityInput } from "./types";
import { parseDuration, parseKmToMetres } from "./format";

export interface ActivityFormValues {
  startLocal: string;
  distanceKm: string;
  time: string;
  avgHr: string;
  rpeMin: number | null;
  rpeMax: number | null;
  notes: string;
}

export type ActivityFormResult =
  | { ok: true; value: NewActivityInput }
  | { ok: false; errors: Partial<Record<keyof ActivityFormValues, true>> };

/** Validate the manual-entry form. Empty optional fields become null (never 0). */
export function validateActivityForm(v: ActivityFormValues): ActivityFormResult {
  const errors: Partial<Record<keyof ActivityFormValues, true>> = {};
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v.startLocal)) errors.startLocal = true;
  const distanceM = v.distanceKm.trim() ? parseKmToMetres(v.distanceKm) : null;
  if (v.distanceKm.trim() && distanceM == null) errors.distanceKm = true;
  const movingTimeSec = v.time.trim() ? parseDuration(v.time) : null;
  if (v.time.trim() && movingTimeSec == null) errors.time = true;
  if (distanceM == null && movingTimeSec == null && !errors.distanceKm && !errors.time) {
    errors.distanceKm = true;
    errors.time = true;
  }
  let avgHr: number | null = null;
  if (v.avgHr.trim()) {
    const n = Number(v.avgHr);
    if (!Number.isInteger(n) || n < 25 || n > 250) errors.avgHr = true;
    else avgHr = n;
  }
  const inRange = (n: number | null) => n == null || (Number.isInteger(n) && n >= 1 && n <= 10);
  if (!inRange(v.rpeMin) || !inRange(v.rpeMax)) errors.rpeMin = true;
  if (v.rpeMax != null && (v.rpeMin == null || v.rpeMax < v.rpeMin)) errors.rpeMax = true;
  if (v.notes.length > 2000) errors.notes = true;
  if (Object.keys(errors).length) return { ok: false, errors };
  return {
    ok: true,
    value: {
      startLocal: v.startLocal,
      distanceM,
      movingTimeSec,
      avgHr,
      rpeMin: v.rpeMin,
      rpeMax: v.rpeMax != null && v.rpeMax !== v.rpeMin ? v.rpeMax : null,
      notes: v.notes.trim() || null,
      sport: "run",
    },
  };
}
