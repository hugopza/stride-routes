import { hasWellnessData } from "./core-mapping";
import { describe, expect, it } from "vitest";
import { computeLoad, generatePlan, type PlanItem as CorePlanItem } from "@stride/core";
import {
  REPORTED_FATIGUE_SCORE,
  UNSPECIFIED_PAIN_LOCATION,
  classifyWebActivities,
  toCoreCheckIn,
  toCoreCheckIns,
  toRaceGoal,
  toRawActivity,
  toTrainingPreferences,
  toWeeklyAvailability,
  toWebItem,
  toWebItems,
} from "./core-mapping";
import type { Activity, Availability, CheckIn, Weekday } from "./types";

const act = (over: Partial<Activity> = {}): Activity => ({
  id: "a1", provenance: "manual", externalId: null, startLocal: "2027-01-12T18:30", distanceM: 8000, movingTimeSec: 2800,
  elapsedTimeSec: null, avgHr: null, rpeMin: null, rpeMax: null, notes: null, sport: "run", createdAt: "2027-01-12T20:00:00Z", ...over,
});
const ci = (over: Partial<CheckIn> = {}): CheckIn => ({
  id: "c1", date: "2027-01-12", kind: "pre", feeling: null, reasons: [], pain: false, painNote: null, rpe: null, activityId: null,
  createdAt: "2027-01-12T07:00:00Z", ...over,
});

describe("activities → core RawActivity", () => {
  it("converts local wall time in the profile timezone to an instant (CET = UTC+1)", () => {
    const raw = toRawActivity(act(), "Europe/Madrid");
    expect(raw.start).toBe("2027-01-12T17:30:00.000Z");
    expect(raw.distance).toEqual({ value: 8000, unit: "m" });
  });

  it("keeps missing data null (never 0) and RPE ranges as ranges", () => {
    const raw = toRawActivity(act({ distanceM: null, avgHr: null, rpeMin: 6, rpeMax: 7 }));
    expect(raw.distance).toBeNull();
    expect(raw.avgHr).toBeNull();
    expect(raw.rpe).toEqual({ min: 6, max: 7 });
    expect(toRawActivity(act()).rpe).toBeNull();
    expect(toRawActivity(act(), "Europe/Madrid", 5).rpe).toBe(5); // RPE from a post-activity check-in
  });

  it("maps declared efforts and sports", () => {
    expect(toRawActivity(act({ effort: "race" }))).toMatchObject({ declaredEffort: "max_test", isOfficialRace: true });
    expect(toRawActivity(act({ effort: "test" }))).toMatchObject({ declaredEffort: "max_test", isOfficialRace: false });
    expect(toRawActivity(act({ effort: "controlled" })).declaredEffort).toBeUndefined(); // old marks: inferred, not declared
    expect(toRawActivity(act({ sport: "gym", distanceM: null })).sport).toBe("WeightTraining");
  });

  it("classifies through normalize → dedupe → classify, using post-activity RPE", () => {
    const acts = [act({ id: "x" }), act({ id: "dup", provenance: "demo", externalId: "d", startLocal: "2027-01-12T18:35" }), act({ id: "g", sport: "gym", distanceM: null, startLocal: "2027-01-11T19:00" })];
    const r = classifyWebActivities(acts, [ci({ kind: "post", activityId: "x", rpe: 8 })], { asOf: "2027-01-13" });
    expect(r.classified.map((a) => a.id).sort()).toEqual(["g", "x"]);
    expect(r.duplicates).toEqual([{ keptId: "x", droppedId: "dup" }]);
    expect(r.classified.find((a) => a.id === "x")?.rpe).toBe(8);
    expect(r.classified.find((a) => a.id === "g")?.classification.kind).toBe("strength");
  });
});

describe("check-ins → core CheckIn", () => {
  it("feeling → mood; Cansament/Cames → fatigue / legFatigue; sleep hours never invented", () => {
    const c = toCoreCheckIn(ci({ feeling: 2, reasons: ["tired", "legs", "sleep"] }));
    expect(c).toEqual({ date: "2027-01-12", at: ci({}).createdAt, mood: 2, fatigue: REPORTED_FATIGUE_SCORE, legFatigue: REPORTED_FATIGUE_SCORE });
    expect(c.sleepHours).toBeUndefined();
  });

  it("pain without a score keeps severity undefined (core treats it conservatively)", () => {
    const c = toCoreCheckIn(ci({ pain: true }));
    expect(c.pain).toEqual({ location: UNSPECIFIED_PAIN_LOCATION });
    const d = toCoreCheckIn(ci({ pain: true, painNote: "genoll", painDetails: { severity: 2, altersGait: true } }));
    expect(d.pain).toEqual({ location: "genoll", severity: 2, altersGait: true });
    expect(toCoreCheckIn(ci({ painNote: "genoll", painDetails: { gone: true, followUp: true } }))).toEqual({ date: "2027-01-12", at: ci({}).createdAt, painResolved: ["genoll"] });
    expect(toCoreCheckIn(ci({ pain: true, painDetails: { severity: 1, followUp: true } })).pain).toMatchObject({ followUp: true });
  });

  it("the answers after the heat reach the engine and are not a pain", () => {
    const c = ci({ painDetails: { heatReturn: { symptomFree: true, conditionsOk: false } } });
    expect(hasWellnessData(c)).toBe(true);
    expect(toCoreCheckIn(c)).toMatchObject({ heatReturn: { symptomFree: true, conditionsOk: false } });
    expect(toCoreCheckIn(c).pain).toBeUndefined();
    expect(toCoreCheckIn(c).painResolved).toBeUndefined();
  });

  it("maps illness, heat, red flags and attestations", () => {
    expect(toCoreCheckIn(ci({ illness: ["fever"], heat: true, symptoms: ["chest_pain"] }))).toMatchObject({
      illnessSymptoms: ["fever"], heatSymptoms: true, symptoms: ["chest_pain"],
    });
    expect(toCoreCheckIn(ci({ medicalClearance: true, symptomFree: true, walkingPainFree: true, painFreeRun: true }))).toMatchObject({
      medicalClearance: true, symptomFree: true, walkingPainFree: true, painFreeRun: true,
    });
  });

  it("when it was recorded is passed on; an unknown time is never invented", () => {
    expect(toCoreCheckIn(ci({ createdAt: "2027-01-12T08:00:00Z" })).at).toBe("2027-01-12T08:00:00Z");
    for (const createdAt of ["", "ahir"]) expect(toCoreCheckIn(ci({ createdAt }))).not.toHaveProperty("at");
  });

  it("a bare post-activity RPE is not a check-in day (coverage is not inflated)", () => {
    expect(toCoreCheckIns([ci({ kind: "post", rpe: 6, activityId: "a" }), ci({ feeling: 4 })])).toHaveLength(1);
  });
});

describe("profile / availability / preferences", () => {
  const av: Availability = Array.from({ length: 7 }, (_, i) => ({ weekday: i as Weekday, available: i !== 0, maxMinutes: i === 1 ? 45 : null, gym: i === 3 }));

  it("availability: unavailable → no windows; max minutes → window length; gym flag → gymOpen", () => {
    const w = toWeeklyAvailability(av);
    expect(w.mon).toEqual({ windows: [], gymOpen: false });
    expect(w.tue.windows[0].endMin - w.tue.windows[0].startMin).toBe(45);
    expect(w.wed.windows).toHaveLength(1);
    expect(w.thu.gymOpen).toBe(true);
    expect(w.wed.gymOpen).toBe(false);
  });

  it("preferences become fixed ranges with no doubles", () => {
    const p = toTrainingPreferences({ longRunWeekday: 6, runDaysPerWeek: 4, gymSessionsPerWeek: 2, theme: "system" });
    expect(p).toMatchObject({ longRunWeekday: "sun", runDaysPerWeek: { min: 4, max: 4 }, gymSessionsPerWeek: { min: 2, max: 2 }, allowDoubles: false });
  });

  it("race → goal (null without race)", () => {
    expect(toRaceGoal(null)).toBeNull();
    expect(toRaceGoal({ id: "r", name: "Cursa fictícia", startLocal: "2027-03-21T09:00", timezone: "Europe/Madrid", distanceM: 21097.5, goalTimeSec: null, notes: null, isPrimary: true }))
      .toEqual({ raceDate: "2027-03-21", distanceM: 21097.5, targetTimeS: null, name: "Cursa fictícia" });
  });
});

describe("core plan items → web items", () => {
  const plan = generatePlan({
    startDate: "2027-01-11",
    createdAt: "2027-01-11T08:00:00Z",
    goal: { raceDate: "2027-01-20", distanceM: 21097.5, name: "Cursa fictícia" },
    availability: toWeeklyAvailability(Array.from({ length: 7 }, (_, i) => ({ weekday: i as Weekday, available: true, maxMinutes: null, gym: true }))),
    preferences: toTrainingPreferences({ longRunWeekday: 6, runDaysPerWeek: 4, gymSessionsPerWeek: 2, theme: "system" }),
    load: computeLoad([], "2027-01-11"),
  });

  it("maps kinds, phases and keeps unknown distances null", () => {
    const items = toWebItems(plan.items);
    const race = items.find((i) => i.kind === "race");
    expect(race).toMatchObject({ type: "race", phase: "race", key: true });
    for (const i of items) {
      if (i.kind === "strength" || i.kind === "rest") expect(i.targetDistanceM).toBeNull();
      expect(i.targetDistanceM === 0).toBe(false);
      expect(i.reason.length).toBeGreaterThan(0);
    }
  });

  it("carries user statuses by id and never marks a safety-blocked item as done", () => {
    const core = plan.items.find((i) => i.kind === "run") as CorePlanItem;
    const done = toWebItem(core, { ...toWebItem(core), status: "done" });
    expect(done.status).toBe("done");
    const blocked = toWebItem({ ...core, blockedBySafety: true }, { ...toWebItem(core), status: "done" });
    expect(blocked).toMatchObject({ status: "planned", blockedBySafety: true });
  });
});
