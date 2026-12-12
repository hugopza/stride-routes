import type { Activity } from "../types";

export function stravaActivityUrl(a: Pick<Activity, "provenance" | "externalId">): string | null {
  return a.provenance === "strava" && a.externalId && /^\d+$/.test(a.externalId) ? `https://www.strava.com/activities/${a.externalId}` : null;
}
