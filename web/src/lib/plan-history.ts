import type { ISODate, PlanItem } from "./types";

/**
 * Items for an "undo" version. Undo never rewrites history: it is saved as a
 * NEW version that keeps every past day (< today) exactly as it is now and
 * keeps sessions already marked done; only today/future days revert to the
 * target version.
 */
export function composeUndo(current: PlanItem[], target: PlanItem[], today: ISODate): PlanItem[] {
  const currentByDate = new Map(current.map((i) => [i.date, i]));
  const past = current.filter((i) => i.date < today);
  const futureDates = new Set<ISODate>();
  const future: PlanItem[] = [];
  for (const t of target.filter((i) => i.date >= today)) {
    const c = currentByDate.get(t.date);
    future.push(c && c.status === "done" ? c : t);
    futureDates.add(t.date);
  }
  // Done sessions on days the target does not cover are kept too.
  for (const c of current) if (c.date >= today && c.status === "done" && !futureDates.has(c.date)) future.push(c);
  return [...past, ...future].sort((a, b) => a.date.localeCompare(b.date));
}
