import type { Activity, NewActivityInput } from "./types";

/**
 * Detect a probable duplicate of a new (manual) activity among existing ones.
 * Same calendar day, start within 90 min (if both have a time), distance within
 * 3 % and moving time within 5 % when both values are known. Unknown values do
 * not count as a match nor as a mismatch.
 */
export function findDuplicate(input: NewActivityInput, existing: Activity[]): Activity | null {
  const day = input.startLocal.slice(0, 10);
  const minutes = (s: string) => {
    const t = s.slice(11, 16);
    if (!t) return null;
    const [h, m] = t.split(":").map(Number);
    return h * 60 + m;
  };
  const inMin = minutes(input.startLocal);
  for (const a of existing) {
    if (a.startLocal.slice(0, 10) !== day) continue;
    const aMin = minutes(a.startLocal);
    if (inMin != null && aMin != null && Math.abs(inMin - aMin) > 90) continue;
    let comparable = 0;
    let matches = 0;
    if (input.distanceM != null && a.distanceM != null) {
      comparable++;
      if (Math.abs(input.distanceM - a.distanceM) <= Math.max(a.distanceM, input.distanceM) * 0.03) matches++;
    }
    if (input.movingTimeSec != null && a.movingTimeSec != null) {
      comparable++;
      if (Math.abs(input.movingTimeSec - a.movingTimeSec) <= Math.max(a.movingTimeSec, input.movingTimeSec) * 0.05) matches++;
    }
    if (comparable > 0 && matches === comparable) return a;
  }
  return null;
}
