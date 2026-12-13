import { describe, expect, it } from "vitest";
import { maybeTest, pendingPostWorkout, unplannedOn, withActualStatus } from "./day-activity";
import type { Activity, CheckIn, PlanItem, PlanVersion } from "./types";

const act = (id: string, date: string, p: Partial<Activity> = {}): Activity => ({
  id, provenance: "manual", externalId: null, startLocal: date, distanceM: 8000, movingTimeSec: 2800,
  elapsedTimeSec: null, avgHr: null, rpeMin: null, rpeMax: null, notes: null, sport: "run", createdAt: "", ...p,
});
const post = (activityId: string, p: Partial<CheckIn>): CheckIn => ({
  id: `c_${activityId}`, date: "2027-01-13", kind: "post", feeling: null, reasons: [], pain: false, painNote: null, rpe: null, activityId, createdAt: "", ...p,
});

describe("pendingPostWorkout", () => {
  const today = "2027-01-13";
  it("asks only for recent activities, until both answers are in", () => {
    expect(pendingPostWorkout([act("a", "2027-01-10")], [], today)).toBeNull();
    expect(pendingPostWorkout([act("a", "2027-01-12")], [], today)).toMatchObject({ needsFeeling: true, needsRpe: true });
    expect(pendingPostWorkout([act("a", today)], [post("a", { feeling: 4 })], today)).toMatchObject({ needsFeeling: false, needsRpe: true });
    expect(pendingPostWorkout([act("a", today)], [post("a", { feeling: 4, rpe: 5 })], today)).toBeNull();
    expect(pendingPostWorkout([act("a", today, { rpeMin: 5 })], [post("a", { feeling: 4 })], today)).toBeNull();
    expect(pendingPostWorkout([act("a", today)], [], today, new Set(["a"]))).toBeNull();
  });
});

const item = (id: string, date: string, type: PlanItem["type"], p: Partial<PlanItem> = {}) => ({ id, date, type, status: "planned", ...p }) as PlanItem;

describe("withActualStatus", () => {
  it("marks matching sessions done for display, never rest, other sports, skipped or suspended ones", () => {
    const plan = {
      items: [
        item("run", "2027-01-12", "easy"),
        item("gym", "2027-01-12", "gym"),
        item("rest", "2027-01-13", "rest"),
        item("skip", "2027-01-12", "easy", { status: "skipped" }),
        item("held", "2027-01-12", "easy", { blockedBySafety: true }),
      ],
    } as PlanVersion;
    const out = withActualStatus(plan, [act("a", "2027-01-12"), act("b", "2027-01-13")], "2027-01-13")!;
    expect(out.items.map((i) => i.status)).toEqual(["done", "planned", "planned", "skipped", "planned"]);
    expect(plan.items[0].status).toBe("planned");
  });
  it("a race that was run shows as done even when a pain reported afterwards suspends running", () => {
    const plan = { items: [item("race", "2027-01-12", "race", { blockedBySafety: true })] } as PlanVersion;
    expect(withActualStatus(plan, [act("a", "2027-01-12")], "2027-01-13")!.items[0]).toMatchObject({ status: "done", blockedBySafety: false });
    expect(withActualStatus(plan, [], "2027-01-13")!.items[0]).toMatchObject({ status: "planned", blockedBySafety: true });
  });
});

describe("unplannedOn", () => {
  const d = "2027-01-13";
  it("lists any activity on a rest day or a day without plan", () => {
    const acts = [act("run", `${d}T18:00`), act("gym", `${d}T08:00`, { sport: "gym" }), act("hike", `${d}T10:00`, { sport: "other" })];
    expect(unplannedOn(acts, [item("r", d, "rest")], d).map((a) => a.id)).toEqual(["gym", "hike", "run"]);
    expect(unplannedOn(acts, [], d)).toHaveLength(3);
  });
  it("leaves out what a planned session accounts for", () => {
    const acts = [act("run", d), act("hike", d, { sport: "other" })];
    expect(unplannedOn(acts, [item("e", d, "easy")], d).map((a) => a.id)).toEqual(["hike"]);
  });
});

describe("pendingPostWorkout with several activities", () => {
  it("asks for each one, any sport", () => {
    const d = "2027-01-13";
    const acts = [act("a", `${d}T08:00`, { sport: "gym" }), act("b", `${d}T18:00`, { sport: "other" })];
    expect(pendingPostWorkout(acts, [], d)?.activity.id).toBe("b");
    expect(pendingPostWorkout(acts, [post("b", { feeling: 3, rpe: 4 })], d)?.activity.id).toBe("a");
  });
});

describe("maybeTest", () => {
  it("shows the control only on marked runs or after an effort of 9 or 10", () => {
    const run = act("a", "2027-01-13");
    expect(maybeTest(run, null)).toBe(false); // whatever its pace: fast training is still training
    expect(maybeTest(run, 8)).toBe(false);
    expect(maybeTest(run, 9)).toBe(true);
    expect(maybeTest({ ...run, effort: "controlled" }, null)).toBe(false);
    expect(maybeTest({ ...run, effort: "test" }, null)).toBe(true);
    expect(maybeTest({ ...run, stoppedEarly: true }, null)).toBe(true);
    expect(maybeTest({ ...run, sport: "gym" }, 10)).toBe(false);
  });
});
