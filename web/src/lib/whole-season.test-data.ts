import type { DemoDB } from "./demo/seed";
import { seedDemo } from "./demo/seed";
import { addDays } from "./time";
import type { Activity, Availability, Weekday } from "./types";

/* A fictional runner: three runs and three gym days a week, eleven weeks to a half marathon at 08:30. */
export const START = "2027-03-01"; // a Monday
export const RACE_DAY = "2027-05-16";
export const DAYS = 76;

export function syntheticRunner(): DemoDB {
  const eve = addDays(START, -1);
  const at = `${eve}T18:00:00.000Z`;
  const db = seedDemo(eve, at);
  const activities: Activity[] = [];
  for (let w = 8; w >= 1; w--) {
    const add = (wd: number, km: number, pace: number, over: Partial<Activity> = {}) => {
      const d = addDays(START, -7 * w + wd);
      activities.push({ id: `h-${d}`, provenance: "manual", externalId: null, startLocal: `${d}T19:00`, distanceM: km * 1000, movingTimeSec: km * pace, elapsedTimeSec: null, avgHr: null, rpeMin: 4, rpeMax: 4, notes: null, sport: "run", createdAt: at, ...over });
    };
    add(0, 5.5, 330);
    add(2, w === 2 ? 10 : 6, w === 2 ? 256 : 345, w === 2 ? { effort: "test", rpeMin: 10, rpeMax: 10 } : {});
    add(4, 8 + (8 - w) * 0.3, 350);
  }
  const free = (weekday: Weekday, gym: boolean): Availability[number] => ({ weekday, available: true, maxMinutes: 150, gym });
  return {
    ...db,
    race: { ...db.race!, startLocal: `${RACE_DAY}T08:30`, goalTimeSec: 5400 },
    availability: ([0, 1, 2, 3, 4, 5, 6] as Weekday[]).map((d) => free(d, d < 5)),
    preferences: { ...db.preferences, longRunWeekday: 4, runDaysPerWeek: 3, gymSessionsPerWeek: 3 },
    activities,
    checkins: [],
    planVersions: [],
    predictions: [],
  };
}
