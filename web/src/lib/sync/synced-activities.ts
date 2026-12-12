/**
 * Rules for activities synced from an external source. Provider-independent.
 */
import type { Activity, PlanVersion } from "../types";
import { withActualStatus } from "../day-activity";

/** Imported automatically, i.e. neither typed by the user nor part of the demo. */
export const isSynced = (a: Pick<Activity, "provenance">) => a.provenance !== "manual" && a.provenance !== "demo";

/**
 * Synced activities count towards plan, load, fitness and predictions.
 * NEXT_PUBLIC_SYNCED_IN_ENGINE=0 turns that off (they are then only displayed).
 * Public because the engines run in the browser.
 */
export const SYNCED_IN_ENGINE = process.env.NEXT_PUBLIC_SYNCED_IN_ENGINE !== "0";

export function engineActivities(activities: Activity[], include = SYNCED_IN_ENGINE): Activity[] {
  return include ? activities : activities.filter((a) => !isSynced(a));
}

/**
 * Planned sessions fulfilled by a synced activity, marked done before the plan
 * is refreshed. The status then survives the retention purge, and a synced run
 * is never recorded as missed even when the engine switch is off.
 */
export function planWithSyncedDone(plan: PlanVersion | null, activities: Activity[], today: string): PlanVersion | null {
  return withActualStatus(plan, activities.filter(isSynced), today);
}

const day = (a: Activity) => a.startLocal.slice(0, 10);
/** Minutes after midnight; null when unknown (a hand-typed entry without a time is stored at 00:00). */
function minutes(a: Activity): number | null {
  const m = /T(\d{2}):(\d{2})/.exec(a.startLocal);
  if (!m || (!isSynced(a) && m[1] === "00" && m[2] === "00")) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}
/** Minutes between two starts; null when either is unknown. */
function gap(a: Activity, b: Activity): number | null {
  const [x, y] = [minutes(a), minutes(b)];
  return x == null || y == null ? null : Math.abs(x - y);
}
const near = (x: number | null, y: number | null, tolerance: number) => (x == null || y == null ? null : Math.abs(x - y) <= Math.max(x, y) * tolerance);

/** Same workout typed by hand and synced? Typed start times are approximate, so distance and time decide. */
function sameWorkout(manual: Activity, synced: Activity): boolean {
  if (day(manual) !== day(synced) || manual.sport !== synced.sport) return false;
  const checks = [near(manual.distanceM, synced.distanceM, 0.05), near(manual.movingTimeSec, synced.movingTimeSec, 0.1)].filter((v) => v != null);
  if (checks.length) return checks.every(Boolean);
  return (gap(manual, synced) ?? 0) <= 90;
}

/**
 * Two imported copies of one workout (watch app and an uploaded archive)? Nobody
 * does the same sport twice at once: the recordings must start together, overlap
 * and roughly agree. Back-to-back repetitions do not overlap and stay separate.
 */
export function sameRecording(a: Activity, b: Activity): boolean {
  if (day(a) !== day(b) || a.sport !== b.sport) return false;
  const apart = gap(a, b) ?? Infinity;
  const first = a.startLocal <= b.startLocal ? a : b;
  const lasted = first.elapsedTimeSec ?? first.movingTimeSec ?? 0;
  if (apart > 10 || (apart > 1 && apart * 60 >= lasted)) return false;
  return near(a.distanceM, b.distanceM, 0.1) !== false && near(a.movingTimeSec, b.movingTimeSec, 0.15) !== false;
}

/** Known values of a copy: the richer one is kept. */
const richness = (a: Activity) => (a.avgHr != null ? 10 : 0) + [a.maxHr, a.distanceM, a.movingTimeSec, a.elapsedTimeSec].filter((v) => v != null).length;

/** The manual entry plus what only the recording knows (e.g. heart rate). Typed values are never replaced. */
function completed(manual: Activity, twin: Activity): Activity {
  if (twin.provenance === "strava") return manual;
  return {
    ...manual,
    distanceM: manual.distanceM ?? twin.distanceM,
    movingTimeSec: manual.movingTimeSec ?? twin.movingTimeSec,
    elapsedTimeSec: manual.elapsedTimeSec ?? twin.elapsedTimeSec,
    avgHr: manual.avgHr ?? twin.avgHr,
    maxHr: manual.maxHr ?? twin.maxHr,
    ...(twin.detail ? { detail: twin.detail } : {}),
  };
}

/**
 * Show each workout once. The manual entry wins: it keeps the user's effort,
 * notes and check-ins. Each manual entry hides at most one synced activity
 * (the closest in time), so two real sessions on one day both stay. Of two
 * imported copies, one the user already answered about (`answered`: activity ids
 * with check-ins) wins, then the one that is not from Strava (no retention limit; the
 * sync moves the user's marks to it, see `twins.ts`), then the richer one. A copy the
 * user deleted (`deleted`) also hides the copy from another source.
 */
export function hideSyncedDuplicates(activities: Activity[], answered: ReadonlySet<string> = new Set(), deleted: readonly Activity[] = []): Activity[] {
  const hidden = new Set(
    activities.filter((a) => isSynced(a) && deleted.some((d) => isSynced(d) && d.provenance !== a.provenance && sameRecording(d, a))).map((a) => a.id),
  );
  const filled = new Map<string, Activity>();
  const ranked = activities
    .filter((a) => isSynced(a) && !hidden.has(a.id))
    .sort((a, b) => Number(answered.has(b.id)) - Number(answered.has(a.id)) || Number(a.provenance === "strava") - Number(b.provenance === "strava") || richness(b) - richness(a) || (a.externalId ?? a.id).localeCompare(b.externalId ?? b.id));
  const synced: Activity[] = [];
  for (const a of ranked) {
    if (synced.some((k) => sameRecording(k, a))) hidden.add(a.id);
    else synced.push(a);
  }
  for (const m of activities) {
    if (m.provenance !== "manual") continue;
    const match = synced
      .filter((s) => !hidden.has(s.id) && sameWorkout(m, s))
      .sort((a, b) => (gap(a, m) ?? 0) - (gap(b, m) ?? 0))[0];
    if (!match) continue;
    hidden.add(match.id);
    filled.set(m.id, completed(m, match));
  }
  return hidden.size ? activities.filter((a) => !hidden.has(a.id)).map((a) => filled.get(a.id) ?? a) : activities;
}
