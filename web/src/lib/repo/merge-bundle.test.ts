import { describe, expect, it } from "vitest";
import { seedDemo } from "../demo/seed";
import { parseBundle } from "../import-bundle";
import type { Activity, CheckIn, ExportBundle } from "../types";
import { memoryDb } from "./fake-supabase";
import { mergeBundle } from "./merge-bundle";

/* Fictional user A. */
const A = "aaaaaaaa-0000-4000-8000-00000000000a";
const seed = seedDemo("2027-01-13", "2027-01-13T10:00:00.000Z");
const act = (id: string, p: Partial<Activity> = {}): Activity => ({
  id, provenance: "manual", externalId: null, startLocal: "2027-01-12T18:30", distanceM: 8000, movingTimeSec: 2640, elapsedTimeSec: null, avgHr: null,
  rpeMin: 6, rpeMax: 7, notes: "bé", sport: "run", createdAt: "2027-01-12T20:00:00Z", ...p,
});
const checkin = (id: string, p: Partial<CheckIn> = {}): CheckIn => ({
  id, date: "2027-01-12", kind: "post", feeling: 4, reasons: [], pain: false, painNote: null, rpe: 6, activityId: "m1", createdAt: "2027-01-12T20:00:00Z", ...p,
});
const bundle = (p: Partial<ExportBundle> = {}): ExportBundle => ({
  exportedAt: "2027-01-13T10:00:00.000Z", schema: "stride-export-v1", mode: "demo",
  profile: { id: "x", displayName: "Corredora A", timezone: "Europe/Madrid", locale: "ca", birthYear: 1990, maxHr: 190, restingHr: null, units: "metric", updatedAt: "2027-01-01T00:00:00Z" },
  race: seed.race, availability: seed.availability, preferences: { longRunWeekday: 5, runDaysPerWeek: 3, gymSessionsPerWeek: 2, theme: "dark" },
  activities: [act("m1"), act("g1", { sport: "gym", startLocal: "2027-01-11", distanceM: null, movingTimeSec: null, rpeMin: null, rpeMax: null }), act("d1", { provenance: "demo", externalId: "d1", startLocal: "2027-01-05T10:00" })],
  checkins: [checkin("c1"), checkin("c2", { kind: "pre", activityId: null, rpe: null })], planVersions: [], predictions: [], ...p,
});
const fresh = () => memoryDb({
  profiles: [{ user_id: A, display_name: null, birth_year: null, max_hr: null, resting_hr: null }],
  preferences: [{ user_id: A, long_run_weekday: 6, created_at: "t0", updated_at: "t0" }],
});

describe("mergeBundle", () => {
  it("loads a valid copy into a new account, without demo rows", async () => {
    const db = fresh();
    const parsed = parseBundle(JSON.stringify(bundle()));
    if (!parsed.ok) throw new Error(parsed.field);
    expect(await mergeBundle(db.client, A, parsed.bundle)).toEqual({ activities: 2, checkins: 2 });
    expect(db.tables.activities).toMatchObject([
      { provenance: "manual", external_id: "stride-copy:m1", rpe_min: 6, rpe_max: 7, avg_hr: null, notes: "bé" },
      { sport: "gym", start_local: "2027-01-11T00:00", distance_m: null, rpe_min: null },
    ]);
    expect(db.tables.manual_checkins[0].activity_id).toBe(db.tables.activities[0].id);
    expect(db.tables.profiles[0]).toMatchObject({ display_name: "Corredora A", max_hr: 190, resting_hr: null });
    expect(db.tables.preferences[0]).toMatchObject({ long_run_weekday: 5, theme: "dark" });
    expect(db.tables.races).toHaveLength(1);
    expect(db.tables.availability).toHaveLength(7);
  });

  it("repeating it adds nothing", async () => {
    const db = fresh();
    await mergeBundle(db.client, A, bundle());
    const before = JSON.stringify([db.tables.activities, db.tables.manual_checkins, db.tables.races, db.tables.availability]);
    expect(await mergeBundle(db.client, A, bundle())).toEqual({ activities: 0, checkins: 0 });
    expect(JSON.stringify([db.tables.activities, db.tables.manual_checkins, db.tables.races, db.tables.availability])).toBe(before);
  });

  it("never overwrites or deletes what the account has", async () => {
    const db = memoryDb({
      profiles: [{ user_id: A, display_name: "Nom propi", birth_year: 1991, max_hr: null, resting_hr: 50 }],
      preferences: [{ user_id: A, long_run_weekday: 2, created_at: "t0", updated_at: "t1" }],
      races: [{ id: "r", user_id: A, name: "La meva" }],
      availability: [{ user_id: A, weekday: 0, available: false }],
      activities: [{ id: "own", user_id: A, provenance: "manual", external_id: null, start_local: "2027-01-12T18:00:00", sport: "run", distance_m: 8050, moving_time_sec: 2650, notes: "original" }],
      manual_checkins: [{ user_id: A, date: "2027-01-12", kind: "pre", activity_id: null, feeling: 1 }],
    });
    expect(await mergeBundle(db.client, A, bundle())).toEqual({ activities: 1, checkins: 1 });
    expect(db.tables.activities[0]).toMatchObject({ id: "own", notes: "original" });
    expect(db.tables.manual_checkins[1]).toMatchObject({ kind: "post", activity_id: "own" });
    expect(db.tables.profiles[0]).toEqual({ user_id: A, display_name: "Nom propi", birth_year: 1991, max_hr: 190, resting_hr: 50 });
    expect(db.tables.preferences[0].long_run_weekday).toBe(2);
    expect(db.tables.races).toHaveLength(1);
    expect(db.tables.availability).toHaveLength(1);
    expect(db.log.some((l) => l.startsWith("delete"))).toBe(false);
  });

  it("adds the typed entry next to its synced twin, to keep RPE and notes", async () => {
    const db = fresh();
    db.tables.activities = [{ id: "s", user_id: A, provenance: "intervals", external_id: "i1", start_local: "2027-01-12T18:30:00", sport: "run", distance_m: 8000, moving_time_sec: 2640 }];
    expect((await mergeBundle(db.client, A, bundle())).activities).toBe(2);
  });
});
