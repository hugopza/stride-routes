import { DEFAULT_RULES } from "@stride/core";
import type { Activity, CheckIn, ISODate, PlanItem, PlanVersion } from "./types";
import { addDays } from "./time";

/** Logged activities of a calendar day, earliest first. */
export function activitiesOn(activities: Activity[], date: ISODate): Activity[] {
  return activities.filter((a) => a.startLocal.slice(0, 10) === date).sort((a, b) => a.startLocal.localeCompare(b.startLocal));
}

/** Same day and same kind of session (run ↔ run/race, gym ↔ gym). */
export function fulfils(a: Activity, item: PlanItem): boolean {
  if (a.startLocal.slice(0, 10) !== item.date) return false;
  if (item.type === "rest") return false;
  return item.type === "gym" ? a.sport === "gym" : a.sport === "run";
}

/** Logged activities of a day that no session planned that day accounts for (always all of them on a rest day). */
export function unplannedOn(activities: Activity[], items: PlanItem[], date: ISODate): Activity[] {
  const dayItems = items.filter((i) => i.date === date);
  return activitiesOn(activities, date).filter((a) => !dayItems.some((i) => fulfils(a, i)));
}

/**
 * Display only: a planned session with a matching logged activity shows as
 * done. Nothing is stored, so deleting the activity reverts it. Explicit user
 * statuses (skipped…) and safety holds are respected, except on a race already run.
 */
export function withActualStatus(plan: PlanVersion | null, activities: Activity[], today: ISODate): PlanVersion | null {
  if (!plan) return null;
  return {
    ...plan,
    items: plan.items.map((i) =>
      i.status === "planned" && (!i.blockedBySafety || i.type === "race") && i.date <= today && activities.some((a) => fulfils(a, i))
        ? { ...i, status: "done" as const, blockedBySafety: false }
        : i,
    ),
  };
}

export interface PendingPost {
  activity: Activity;
  /** Existing post-workout check-in, when partially answered. */
  checkin: CheckIn | undefined;
  needsFeeling: boolean;
  needsRpe: boolean;
}

/** Latest activity from today/yesterday whose post-workout questions are not fully answered. */
/** RPE from which a run may have been all-out, so it is worth asking (same limit as core). */
export const MAYBE_TEST_RPE = DEFAULT_RULES.fitness.classification.testRpeMin;

/**
 * Whether a run should show the "test or race" control: already marked, or very hard by RPE.
 * Everything else, fast sessions included, shows nothing.
 */
export function maybeTest(a: Activity, rpe: number | null): boolean {
  if (a.sport !== "run") return false;
  if (a.effort === "test" || a.effort === "race" || a.stoppedEarly) return true;
  return rpe != null && rpe >= MAYBE_TEST_RPE;
}

export function pendingPostWorkout(activities: Activity[], checkins: CheckIn[], today: ISODate, skipped: ReadonlySet<string> = new Set()): PendingPost | null {
  const yesterday = addDays(today, -1);
  const recent = activities
    .filter((a) => {
      const d = a.startLocal.slice(0, 10);
      return (d === today || d === yesterday) && !skipped.has(a.id);
    })
    .sort((a, b) => b.startLocal.localeCompare(a.startLocal));
  for (const activity of recent) {
    const posts = checkins.filter((c) => c.kind === "post" && c.activityId === activity.id);
    const needsFeeling = !posts.some((c) => c.feeling != null);
    const needsRpe = activity.rpeMin == null && !posts.some((c) => c.rpe != null);
    if (needsFeeling || needsRpe) return { activity, checkin: posts[0], needsFeeling, needsRpe };
  }
  return null;
}
