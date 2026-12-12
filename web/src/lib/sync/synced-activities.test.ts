import { describe, expect, it } from "vitest";
import { engineActivities, hideSyncedDuplicates, planWithSyncedDone } from "./synced-activities";
import { computeEngineState, createInitialPlan, refreshPlan } from "../engine";
import { seedDemo } from "../demo/seed";
import { addDays } from "../time";
import type { Activity, PlanVersion } from "../types";

const act = (id: string, startLocal: string, p: Partial<Activity> = {}): Activity => ({
  id, provenance: "strava", externalId: id, startLocal, distanceM: 8000, movingTimeSec: 2640, elapsedTimeSec: null, avgHr: null,
  rpeMin: null, rpeMax: null, notes: null, sport: "run", createdAt: "2027-01-01T00:00:00Z", ...p,
});

describe("hideSyncedDuplicates", () => {
  const manual = act("m", "2027-01-12T21:00", { provenance: "manual", externalId: null, rpeMin: 7, notes: "bé" });
  it("shows a workout once and keeps the manual entry", () => {
    expect(hideSyncedDuplicates([manual, act("1", "2027-01-12T18:30", { distanceM: 8100 })])).toEqual([manual]);
  });
  it("hides only the closest match, so a second real session stays", () => {
    const out = hideSyncedDuplicates([manual, act("1", "2027-01-12T07:00"), act("2", "2027-01-12T20:00")]);
    expect(out.map((a) => a.id)).toEqual(["m", "1"]);
  });
  it("keeps different workouts, sports and days", () => {
    const all = [manual, act("1", "2027-01-12T18:30", { distanceM: 12000 }), act("2", "2027-01-12T21:00", { sport: "other" }), act("3", "2027-01-11T21:00")];
    expect(hideSyncedDuplicates(all)).toHaveLength(4);
  });
  it("fills what the manual entry does not know from the watch, and nothing else", () => {
    const watch = act("1", "2027-01-12T18:30", { provenance: "intervals", distanceM: 8100, avgHr: 150, maxHr: 170 });
    expect(hideSyncedDuplicates([manual, watch])).toEqual([{ ...manual, avgHr: 150, maxHr: 170 }]);
  });
  it("a manual entry without a time matches by day and sport", () => {
    const gym = { sport: "gym" as const, distanceM: null, movingTimeSec: null };
    const typed = act("m", "2027-01-12T00:00", { ...gym, provenance: "manual", externalId: null });
    expect(hideSyncedDuplicates([typed, act("1", "2027-01-12T19:00", { ...gym, provenance: "intervals", movingTimeSec: 3000 })]).map((a) => a.id)).toEqual(["m"]);
  });
});

describe("two imported copies of one workout", () => {
  const copy = (id: string, start: string, p: Partial<Activity> = {}) => act(id, `2027-01-12T${start}`, { provenance: "intervals", elapsedTimeSec: 2700, ...p });
  const ids = (xs: Activity[], answered?: Set<string>) => hideSyncedDuplicates(xs, answered).map((a) => a.id);
  const watch = copy("i2", "18:30", { avgHr: 150 });
  const archive = copy("i1", "18:33", { distanceM: 8300, movingTimeSec: 2700 });
  it("shows the richer one, whatever the order", () => {
    expect(ids([archive, watch])).toEqual(["i2"]);
    expect(ids([watch, archive])).toEqual(["i2"]);
  });
  it("keeps the one the user already answered about", () => {
    expect(ids([archive, watch], new Set(["i1"]))).toEqual(["i1"]);
  });
  it("a manual entry hides both", () => {
    expect(ids([act("m", "2027-01-12T18:00", { provenance: "manual", externalId: null }), archive, watch])).toEqual(["m"]);
  });
  it("keeps real separate sessions", () => {
    expect(ids([watch, copy("i3", "20:00")])).toHaveLength(2);
    expect(ids([watch, copy("i3", "18:32", { sport: "gym" })])).toHaveLength(2);
    const rep = { distanceM: 400, movingTimeSec: 90, elapsedTimeSec: 90 };
    expect(ids([copy("r1", "18:30", rep), copy("r2", "18:33", rep)])).toHaveLength(2);
  });
});

describe("a synced run and the plan", () => {
  const db = seedDemo("2027-01-13", "2027-01-13T10:00:00.000Z");
  const state = (today: string, activities: Activity[]) =>
    computeEngineState({ today, nowIso: `${today}T10:00:00.000Z`, race: db.race, availability: db.availability, preferences: db.preferences, activities, checkins: [] });
  const init = createInitialPlan(state("2027-01-13", db.activities), "2027-01-13T10:00:00.000Z").next;
  const plan = { ...init, id: init.core.id, version: 1, createdAt: "2027-01-13T10:00:00.000Z", engineVersion: "x", revertedAt: null, basedOnId: null } as PlanVersion;
  const run = plan.items.find((i) => i.kind === "run")!;
  const next = addDays(run.date, 1);
  const synced = act("77", `${run.date}T19:00`);
  const refresh = (activities: Activity[], include: boolean) =>
    refreshPlan(state(next, engineActivities(activities, include)), planWithSyncedDone(plan, activities, next), [plan], `${next}T10:00:00.000Z`)!;

  it("without it, the session is missed (control)", () => {
    expect(refresh(db.activities, true).next.core.events.some((e) => e.type === "missed" && e.itemId === run.id)).toBe(true);
  });
  it.each([true, false])("with it, the session is done and never missed (counts in engine: %s)", (include) => {
    const out = refresh([...db.activities, synced], include);
    expect(out.next.core.events.some((e) => e.type === "missed" && e.itemId === run.id)).toBe(false);
    expect(out.next.items.find((i) => i.id === run.id)?.status).toBe("done");
  });
  it("feeds the engine by default, and not when switched off", () => {
    const all = [...db.activities, synced];
    expect(state(next, engineActivities(all)).classified.some((a) => a.id === "77")).toBe(true);
    expect(state(next, engineActivities(all, false)).classified.some((a) => a.id === "77")).toBe(false);
  });
});
