import { describe, expect, it } from "vitest";
import { ENGINE_VERSION as CORE_VERSION, type PlanItem as CorePlanItem } from "@stride/core";
import { computeEngineState, createInitialPlan, planBasisChanged, rebuildPlan, refreshPlan, seasonOutline, type EngineInputs } from "./engine";
import { planNotes, toRawActivity, toWebItem } from "./core-mapping";
import { planUndo } from "./plan-history";
import { seedDemo } from "./demo/seed";
import { addDays } from "./time";
import type { Activity, PlanVersion } from "./types";

const TODAY = "2027-01-13";
const NOW = `${TODAY}T10:00:00.000Z`;
function inputs(over: Partial<EngineInputs> = {}): EngineInputs {
  const db = seedDemo(TODAY, NOW);
  return { today: TODAY, nowIso: NOW, timezone: "Europe/Madrid", race: db.race, availability: db.availability, preferences: db.preferences, activities: db.activities, checkins: db.checkins, ...over };
}
function saved(next: ReturnType<typeof createInitialPlan>["next"], version = 1): PlanVersion {
  return { id: next.core.id, version, createdAt: next.core.createdAt, engineVersion: "test", revertedAt: null, basedOnId: null, ...next };
}
const state = computeEngineState(inputs());
const old = (() => {
  const v = saved(createInitialPlan(state, `${TODAY}T08:00:00.000Z`).next);
  return { ...v, core: { ...v.core!, engineVersion: "0.2.0", rulesVersion: "0.2.0" } };
})();
const runToday = (over: Partial<Activity> = {}): Activity => ({
  id: "today", provenance: "manual", externalId: null, startLocal: `${TODAY}T07:30`, distanceM: 6000, movingTimeSec: 2100, elapsedTimeSec: null,
  avgHr: null, rpeMin: null, rpeMax: null, notes: null, sport: "run", createdAt: NOW, ...over,
});

describe("plans made with older rules", () => {
  it("are rebuilt again after each change of rules", () => {
    const prev = { ...old, id: "p3", core: { ...old.core, id: "p3", engineVersion: "0.3.1", rulesVersion: "0.3.1" } };
    expect(refreshPlan(state, prev, [old, prev], NOW)?.next.core.engineVersion).toBe(CORE_VERSION);
  });
  it("also those made with 0.3.2 to 0.4.0: the way of planning changed in 0.5.0", () => {
    for (const v of ["0.3.2", "0.3.3", "0.4.0"]) {
      const summary = { ...old.core.summary, anchor: undefined };
      const before = { ...old, core: { ...old.core, engineVersion: v, rulesVersion: v, summary } };
      const up = refreshPlan(state, before, [before], NOW)!;
      expect(up.next.reason).toBe("Pla refet amb les regles noves");
      expect(up.next.core.summary.anchor?.setOn).toBe(TODAY);
      expect(up.validation.errors).toEqual([]);
      expect(refreshPlan(state, saved(up.next, 2), [before, saved(up.next, 2)], NOW)).toBeNull();
    }
  });
  it("a 0.5.0 plan is rebuilt once: what was done and its marks stay as they were", () => {
    const v = { ...old, core: { ...old.core, engineVersion: "0.5.0", rulesVersion: "0.5.0" } };
    const day = addDays(TODAY, 2);
    const done = { ...v, items: v.items.map((i) => (i.date < day && i.type !== "rest" ? { ...i, status: "done" as const } : i)) };
    const up = refreshPlan(computeEngineState(inputs({ today: day, nowIso: `${day}T10:00:00.000Z` })), done, [done], `${day}T10:00:00.000Z`)!;
    expect(up.next.core.engineVersion).toBe(CORE_VERSION);
    expect(up.next.core.parentId).toBe(v.core.id);
    expect(up.next.reason).toBe("Pla refet amb les regles noves");
    expect(up.next.core.items.filter((i) => i.date < day)).toEqual(v.core.items.filter((i) => i.date < day));
    expect(up.next.items.filter((i) => i.date < day).map((i) => [i.id, i.status])).toEqual(done.items.filter((i) => i.date < day).map((i) => [i.id, i.status]));
    expect(up.next.items.some((i) => i.status === "done")).toBe(true);
    expect(up.validation.errors).toEqual([]);
  });
  it("are rebuilt once, keep the past and can be undone for good", () => {
    const up = refreshPlan(state, old, [old], NOW)!;
    expect(up.next.core.engineVersion).toBe(CORE_VERSION);
    expect(up.next.core.parentId).toBe(old.core.id);
    const next = saved(up.next, 2);
    expect(refreshPlan(state, next, [old, next], NOW)).toBeNull();
    expect(planUndo([old, next], TODAY)?.to.id).toBe(old.id);
    const undone = { ...next, revertedAt: `${TODAY}T11:00:00.000Z` };
    expect(refreshPlan(state, old, [old, undone], NOW)).toBeNull();
  });
  it("record the sessions missed since the last visit", () => {
    const day = addDays(TODAY, 3);
    const later = computeEngineState(inputs({ today: day, nowIso: `${day}T10:00:00.000Z` }));
    const up = refreshPlan(later, old, [old], `${day}T10:00:00.000Z`)!;
    const missed = up.next.core.events.filter((e) => e.type === "missed").map((e) => e.itemId);
    expect(missed.length).toBeGreaterThan(0);
    for (const id of missed) expect(up.next.items.find((i) => i.id === id)?.status).toBe("missed");
    expect(up.next.core.items.filter((i) => i.date < day)).toEqual(old.core.items.filter((i) => i.date < day));
  });
  it("do not replace today's session once a run is logged", () => {
    const s = computeEngineState(inputs({ activities: [...inputs().activities, runToday()] }));
    const up = rebuildPlan(s, old, [old], NOW, "prova");
    expect(up.next.core.items.filter((i) => i.date === TODAY)).toEqual(old.core.items.filter((i) => i.date === TODAY));
    expect(up.validation.errors).toEqual([]);
    expect(up.next.core.startDate).toBe(TODAY);
  });
});

describe("what the runner sees", () => {
  const block = (zone: string, reps: number, workMin: number, min: number, max: number) => ({ zone, reps, workMin, workDistanceM: null, recoveryMin: 2, recoveryType: "jog", paceSPerKm: { min, max }, rpe: { min: 6, max: 8 } });
  const item = (type: string, blocks: unknown[]) =>
    ({ id: "x", date: TODAY, kind: "run", sessionType: type, title: "t", durationMin: 50, distanceM: 9000, isHard: true, phase: "base", reasons: [{ key: "k", text: "Perquè sí." }],
      run: { type, warmupMin: 15, cooldownMin: 10, blocks, paceSPerKm: { min: 330, max: 380 }, rpe: { min: 3, max: 4 }, purpose: { key: "p", text: "p" } } }) as unknown as CorePlanItem;
  it("a quality session shows the pace of its work, not the easy range", () => {
    expect(toWebItem(item("tempo", [block("threshold", 3, 8, 260, 275)]))).toMatchObject({ paceMinSecPerKm: 260, paceMaxSecPerKm: 275, type: "tempo" });
    expect(toWebItem(item("goal_pace", [block("goal", 4, 5, 268, 274)]))).toMatchObject({ paceMinSecPerKm: 268, type: "tempo" });
  });
  it("easy and long runs keep the easy range, also with a stretch at goal pace", () => {
    expect(toWebItem(item("easy", []))).toMatchObject({ paceMinSecPerKm: 330, paceMaxSecPerKm: 380 });
    expect(toWebItem(item("long", [block("easy", 1, 40, 330, 380), block("goal", 1, 15, 268, 274)])).paceMinSecPerKm).toBe(330);
  });
  it("the reason says where the idea comes from", () => {
    expect(toWebItem(item("goal_pace", [])).reason).toContain("Cap estudi fixa");
    expect(toWebItem(item("long", [])).reason).toContain("Fokkema");
  });
});

describe("four runs and three gym sessions", () => {
  it("plans the four runs and says plainly how many gym sessions fit", () => {
    const minutes = [90, 60, 60, 60, 90, 90, 120];
    const gym = [true, true, false, true, false, true, false];
    const s = computeEngineState(inputs({
      availability: minutes.map((maxMinutes, weekday) => ({ weekday: weekday as 0 | 1 | 2 | 3 | 4 | 5 | 6, available: true, maxMinutes, gym: gym[weekday] })),
      preferences: { ...inputs().preferences, longRunWeekday: 4, runDaysPerWeek: 4, gymSessionsPerWeek: 3 },
    }));
    const up = createInitialPlan(s, NOW);
    const week = up.next.core.items.filter((i) => i.date < addDays(TODAY, 7));
    expect(week.filter((i) => i.kind === "run")).toHaveLength(4);
    expect(week.filter((i) => i.kind === "strength")).toHaveLength(2);
    expect(planNotes(up.next.core, TODAY).join(" ")).toContain("Les sortides tenen prioritat");
  });
});

describe("goal and effort", () => {
  it("the outline follows the goal, whatever the estimate says", () => {
    const race = { ...inputs().race!, goalTimeSec: 5100 };
    const a = seasonOutline(computeEngineState(inputs({ race })))!;
    const b = seasonOutline(computeEngineState(inputs({ race, activities: [] })))!;
    expect(a.goalPaceSPerKm).toBeCloseTo(b.goalPaceSPerKm!, 5);
    expect(a.checkpoints.length).toBeGreaterThan(0);
  });
  it("a stopped effort is passed on as such and is never a finished test", () => {
    expect(toRawActivity(runToday({ effort: "test", stoppedEarly: true })).stoppedEarly).toBe(true);
    const fast = { distanceM: 4400, movingTimeSec: 1000 };
    const s = (over: Partial<Activity>) => computeEngineState(inputs({ activities: [...inputs().activities, runToday({ ...fast, ...over })] }));
    expect(s({ effort: "test" }).load.lastMaxTestDate).toBe(TODAY);
    expect(s({ effort: "test", stoppedEarly: true }).load.lastMaxTestDate).not.toBe(TODAY);
    expect(planBasisChanged(s({}), s({ effort: "test" }))).toBe(true);
    expect(planBasisChanged(s({}), s({}))).toBe(false);
  });
});
