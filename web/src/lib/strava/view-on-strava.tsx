import type { Activity } from "../types";
import { stravaActivityUrl } from "./activity-url";

/** Link back required wherever a synced activity is shown. The wording is fixed by the Strava brand guidelines. */
export function ViewOnStrava({ activity }: { activity: Pick<Activity, "provenance" | "externalId"> }) {
  const url = stravaActivityUrl(activity);
  if (!url) return null;
  return (
    <a href={url} target="_blank" rel="noopener noreferrer" className="text-xs font-bold underline underline-offset-2" lang="en">
      View on Strava
    </a>
  );
}
