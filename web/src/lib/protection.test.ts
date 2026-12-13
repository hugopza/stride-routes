import { describe, expect, it } from "vitest";
import { evaluateRecovery } from "@stride/core";
import { safetyFingerprint, splitByConsent, tagsFor, type SafetyDecision } from "./safety-consent";
import { applyProtection, protectionOf, returnSteps } from "./protection";
import { toCoreCheckIns } from "./core-mapping";
import type { CheckIn, ISODate, PainDetails, PlanVersion } from "./types";

/* "Mantén el pla" answers sporting advice only. Synthetic data. */
const ci = (id: string, patch: Partial<CheckIn> = {}): CheckIn => ({
  id, date: "2027-01-10", kind: "pre", feeling: null, reasons: [], pain: false, painNote: null, rpe: null, activityId: null, createdAt: "", ...patch,
});
const kept = (...list: CheckIn[]): SafetyDecision[] =>
  list.map((c) => ({ key: safetyFingerprint(c)!, decision: "kept", at: "", date: c.date, cause: "pain", fingerprints: [safetyFingerprint(c)!], changes: [{ itemId: "2027-01-11:run", date: "2027-01-11", type: "removed", title: "Rodatge" }] }));
const recovery = (checkins: CheckIn[], decisions: SafetyDecision[], today: ISODate, runDates?: ISODate[]) =>
  evaluateRecovery(toCoreCheckIns(splitByConsent(checkins, decisions).planCheckins), today, undefined, runDates ? { runDates } : {});
const pain = (painDetails: PainDetails | null, patch: Partial<CheckIn> = {}) => ci("p", { pain: true, painNote: "genoll", painDetails, ...patch });

describe("what 'keep the plan' can never lift", () => {
  const severe: Record<string, PainDetails | null> = {
    "4 of 10": { severity: 4 }, "altered gait": { severity: 1, altersGait: true }, "cannot bear weight": { severity: 2, cannotBearWeight: true },
    swelling: { severity: 2, swelling: true }, numbness: { severity: 2, numbness: true }, "no level": null,
  };
  it.each(Object.keys(severe))("severe pain (%s): running stays paused with a kept decision already on the device", (k) => {
    const c = pain(severe[k]);
    for (const decisions of [[], kept(c)]) {
      const s = splitByConsent([c], decisions);
      expect(s.pending).toEqual([]); // nothing to keep: no button
      expect(recovery([c], decisions, "2027-01-10").runningSuspended).toBe(true);
      expect(recovery([c], decisions, "2027-01-30").runningSuspended).toBe(true);
    }
  });
  it("a follow-up answer does not inherit an earlier 'kept'", () => {
    const first = pain({ severity: 5 });
    const next = ci("n", { date: "2027-01-11", pain: true, painNote: "genoll", painDetails: { severity: 4, followUp: true } });
    const s = splitByConsent([next, first], kept(first));
    expect(s.planCheckins.every((c) => c.pain)).toBe(true);
    expect(recovery([next, first], kept(first), "2027-01-11").runningSuspended).toBe(true);
  });
  it("mild pain: easy running only, whatever was answered", () => {
    const c = pain({ severity: 2 });
    expect(recovery([c], kept(c), "2027-01-10")).toMatchObject({ intensityPaused: true, runningSuspended: false });
  });
  it("fever, vomiting, heat and alarm symptoms stay too, and only a later clearance lifts the last", () => {
    const fever = ci("f", { illness: ["fever"] });
    const heat = ci("h", { heat: true });
    const chest = ci("c", { symptoms: ["chest_pain"] });
    expect(recovery([fever], kept(fever), "2027-01-12").hold.kind).toBe("illness");
    expect(recovery([heat], kept(heat), "2027-01-10").noExerciseUntil).toBe("2027-01-10");
    expect(recovery([heat], kept(heat), "2027-02-10").hold.kind).toBe("heat"); // it waits for the runner
    expect(recovery([chest], kept(chest), "2027-02-10").hold.kind).toBe("red_flag");
    const ok = (date: string) => ci("ok", { date, medicalClearance: true });
    expect(recovery([chest, ok("2027-01-09")], kept(chest), "2027-01-12").hold.active).toBe(true);
    expect(recovery([chest, ok("2027-01-11")], kept(chest), "2027-01-12").hold.active).toBe(false);
  });
});

describe("what it still answers", () => {
  it("a low day, tiredness, heavy legs and a plain cold", () => {
    for (const c of [ci("a", { feeling: 1 }), ci("a", { reasons: ["tired"] }), ci("a", { reasons: ["legs"] }), ci("a", { illness: ["head_cold"] })]) {
      expect(splitByConsent([c], []).pending).toHaveLength(1);
      expect(recovery([c], kept(c), "2027-01-10").status).toBe("ok");
    }
  });
  it("a mixed report: the tiredness can be kept, the pain in it cannot", () => {
    const c = pain({ severity: 6 }, { reasons: ["tired"], feeling: 2 });
    const s = splitByConsent([c], kept(c));
    expect(s.planCheckins[0]).toMatchObject({ pain: true, reasons: [], feeling: null });
    expect(splitByConsent([c], []).planCheckins[0]).toMatchObject({ pain: true, reasons: [], feeling: null });
    expect(recovery([c], kept(c), "2027-01-10").runningSuspended).toBe(true);
  });
  it("an old 'kept in spite of the pain' tag is not shown any more; one about tiredness is", () => {
    expect(tagsFor(kept(pain({ severity: 5 })), "2027-01-11")).toEqual([]);
    expect(tagsFor(kept(ci("a", { reasons: ["tired"] })).map((d) => ({ ...d, cause: "fatigue" as const })), "2027-01-11")).toHaveLength(1);
  });
});

describe("never stuck: each protection says what is missing", () => {
  const steps = (list: CheckIn[], today: ISODate, runDates: ISODate[] = []) => {
    const r = recovery(list, [], today, runDates);
    return { level: protectionOf(r), ...returnSteps(r, today) };
  };
  const walk = ci("w", { date: "2027-01-12", walkingPainFree: true });
  const tap = (date: string) => ci(`t${date}`, { date, painFreeRun: true });
  it("severe pain: walking, then three easy runs, then the rest", () => {
    const a = steps([pain({ severity: 6 })], "2027-01-10");
    expect(a).toMatchObject({ level: "stop", action: null, from: "2027-01-12" });
    expect(a.steps.length).toBeGreaterThanOrEqual(3);
    expect(steps([pain({ severity: 6 })], "2027-01-12")).toMatchObject({ level: "stop", action: "walking" });
    const b = steps([pain({ severity: 6 }), walk, tap("2027-01-13")], "2027-01-13", ["2027-01-13"]);
    expect(b).toMatchObject({ level: "return", action: "painFreeRun" });
    expect(b.steps[0]).toContain("1");
    const days = ["2027-01-13", "2027-01-15", "2027-01-17"];
    expect(steps([pain({ severity: 6 }), walk, ...days.map(tap)], "2027-01-17", days).level).toBeNull();
  });
  it("illness: the button only when it can count", () => {
    const fever = ci("f", { illness: ["fever"] });
    expect(steps([fever], "2027-01-10")).toMatchObject({ level: "illness", action: null, from: "2027-01-11" });
    expect(steps([fever], "2027-01-11")).toMatchObject({ level: "illness", action: "symptomFree" });
    expect(steps([fever, ci("s", { date: "2027-01-11", symptomFree: true })], "2027-01-11").level).toBe("illness_return");
  });
  it("illness: the day after but before 24 hours, it says the hour and offers no button yet", () => {
    const fever = ci("f", { illness: ["fever"], createdAt: "2027-01-10T20:00:00.000Z" });
    const r = recovery([fever], [], "2027-01-11");
    expect(returnSteps(r, "2027-01-11", Date.parse("2027-01-11T08:00:00Z"))).toMatchObject({ action: null, from: null });
    expect(returnSteps(r, "2027-01-11", Date.parse("2027-01-11T08:00:00Z")).steps[0]).toMatch(/a partir de les \d/);
    expect(returnSteps(r, "2027-01-11", Date.parse("2027-01-11T20:01:00Z")).action).toBe("symptomFree");
  });
  it("heat: both answers, from the day after; the conditions again every day until the first run", () => {
    const heat = ci("h", { heat: true });
    const says = (date: string, heatReturn: NonNullable<PainDetails["heatReturn"]>, at = "") => ci(`r${date}${at}`, { date, createdAt: at, painDetails: { heatReturn } });
    const both = { symptomFree: true, conditionsOk: true };
    expect(steps([heat], "2027-01-10")).toMatchObject({ level: "heat", action: null, from: "2027-01-11" });
    const asked = steps([heat], "2027-01-11");
    expect(asked).toMatchObject({ level: "heat", action: "heat" });
    expect(asked.steps).toHaveLength(3);
    expect(steps([heat, says("2027-01-11", { symptomFree: true })], "2027-01-11").steps).toHaveLength(2);
    expect(steps([heat, says("2027-01-11", both)], "2027-01-11")).toMatchObject({ level: "heat_return", action: null });
    expect(steps([heat, says("2027-01-11", both)], "2027-01-12")).toMatchObject({ level: "heat", action: "heat" });
    expect(steps([heat, says("2027-01-11", both)], "2027-01-12", ["2027-01-11"]).level).toBeNull();
  });
  it("heat, alarm, worse and mild have their own way out", () => {
    expect(steps([ci("h", { heat: true })], "2027-01-10").level).toBe("heat");
    expect(steps([ci("c", { symptoms: ["fainting"] })], "2027-01-10")).toMatchObject({ level: "red_flag", action: "clearance" });
    expect(steps([pain({ severity: 3, worsening: true })], "2027-01-10").level).toBe("worse");
    expect(steps([pain({ severity: 1 })], "2027-01-10").level).toBe("mild");
    for (const c of [ci("h", { heat: true }), ci("c", { symptoms: ["fainting"] }), pain({ severity: 3, worsening: true }), pain({ severity: 1 }), pain(null)]) expect(steps([c], "2027-01-10").steps.length).toBeGreaterThan(0);
    expect(steps([], "2027-01-10")).toMatchObject({ level: null, steps: [] });
  });
});

describe("the same rule wherever a plan is shown (applyProtection)", () => {
  const item = (id: string, date: string, type: string, over = {}) => ({ id, date, type, status: "planned", targetDurationSec: 2400, ...over });
  const plan = {
    items: [item("past", "2027-01-09", "easy"), item("easy", "2027-01-13", "easy"), item("key", "2027-01-14", "intervals"), item("long", "2027-01-15", "long"), item("gym", "2027-01-13", "gym"), item("rest", "2027-01-16", "rest"), item("race", "2027-01-17", "race")],
    core: null,
  } as unknown as PlanVersion;
  const blocked = (c: CheckIn[], today = "2027-01-10") => applyProtection(plan, recovery(c, [], today), today)!.items.filter((i) => i.blockedBySafety).map((i) => i.id);
  it("pauses what each protection covers, and nothing else", () => {
    expect(blocked([])).toEqual([]);
    expect(blocked([pain({ severity: 5 })])).toEqual(["easy", "key", "long", "race"]);
    expect(blocked([pain({ severity: 5 }), ci("w", { date: "2027-01-12", walkingPainFree: true })], "2027-01-12")).toEqual(["easy", "key", "long", "race"]);
    expect(blocked([pain({ severity: 2 })])).toEqual(["key"]);
    expect(blocked([ci("f", { illness: ["fever"] })])).toEqual(["easy", "key", "long", "gym", "race"]);
    expect(blocked([ci("a", { reasons: ["tired"] })])).toEqual([]);
    expect(applyProtection(null, recovery([], [], "2027-01-10"), "2027-01-10")).toBeNull();
  });
  it("a session already done stays done, and the plan given is not touched", () => {
    const done = { ...plan, items: [item("easy", "2027-01-10", "easy", { status: "done" })] } as unknown as PlanVersion;
    expect(applyProtection(done, recovery([pain({ severity: 5 })], [], "2027-01-10"), "2027-01-10")!.items[0].blockedBySafety).toBeFalsy();
    expect(plan.items.some((i) => i.blockedBySafety)).toBe(false);
  });
});
