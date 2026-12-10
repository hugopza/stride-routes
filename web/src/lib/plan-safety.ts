/**
 * Plan safety checks applied to every manual adaptation BEFORE preview and
 * again BEFORE save. Kept outside engine.ts so the core integration can swap
 * the engine without touching these guards (core `validatePlan` can replace
 * `planIssues` later).
 */
import type { Availability, ISODate, PlanItem, SessionType } from "./types";
import { addDays, formatShortDate, weekdayOf, weekStart } from "./time";

const HARD: ReadonlySet<SessionType> = new Set(["long", "tempo", "intervals"]);
const active = (i: PlanItem) => i.status !== "skipped";
const isHard = (i: PlanItem | undefined) => !!i && active(i) && HARD.has(i.type);

export interface PlanIssue {
  code: "unavailable_day" | "consecutive_hard" | "rest_lost" | "past_change";
  message: string;
}

/** Issues present in a plan (absolute checks). */
export function planIssues(items: PlanItem[], availability: Availability): PlanIssue[] {
  const issues: PlanIssue[] = [];
  const avail = (d: ISODate) => availability.find((a) => a.weekday === weekdayOf(d))?.available ?? false;
  const byDate = new Map(items.map((i) => [i.date, i]));
  for (const i of items) {
    if (active(i) && i.type !== "rest" && i.phase !== "race" && !avail(i.date)) {
      issues.push({ code: "unavailable_day", message: `${i.title} cau en un dia no disponible (${formatShortDate(i.date)}).` });
    }
    const next = byDate.get(addDays(i.date, 1));
    if (isHard(i) && isHard(next) && next!.phase !== "race" && i.phase !== "race") {
      issues.push({ code: "consecutive_hard", message: `Dues sessions exigents seguides: ${formatShortDate(i.date)} i ${formatShortDate(next!.date)}.` });
    }
  }
  return issues;
}

function restPerWeek(items: PlanItem[]): Map<ISODate, number> {
  const m = new Map<ISODate, number>();
  for (const i of items) {
    const w = weekStart(i.date);
    m.set(w, (m.get(w) ?? 0) + (i.type === "rest" || !active(i) ? 1 : 0));
  }
  return m;
}

/**
 * Issues introduced by changing `before` into `after`: new absolute issues,
 * fewer rest days in any week, or any change to a past day (< today).
 */
export function adaptationIssues(before: PlanItem[], after: PlanItem[], availability: Availability, today: ISODate): PlanIssue[] {
  const key = (i: PlanItem) => JSON.stringify([i.date, i.type, i.status, i.targetDistanceM, i.title]);
  const prev = new Set(planIssues(before, availability).map((x) => x.message));
  const issues = planIssues(after, availability).filter((x) => !prev.has(x.message));
  const rb = restPerWeek(before);
  for (const [w, n] of restPerWeek(after)) {
    if (n < (rb.get(w) ?? 0)) issues.push({ code: "rest_lost", message: `Es perd un dia de descans la setmana del ${formatShortDate(w)}.` });
  }
  const pastBefore = before.filter((i) => i.date < today).map(key).sort().join("|");
  const pastAfter = after.filter((i) => i.date < today).map(key).sort().join("|");
  if (pastBefore !== pastAfter) issues.push({ code: "past_change", message: "No es poden modificar dies passats." });
  return issues;
}
