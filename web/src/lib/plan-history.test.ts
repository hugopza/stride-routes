import { describe, expect, it } from "vitest";
import { activeVersion, carryStatuses, planRedo, planUndo, toCoreHistory, undoneStack } from "./plan-history";
import { computeEngineState, createInitialPlan, previewAdaptation } from "./engine";
import { seedDemo } from "./demo/seed";
import type { PlanItem, PlanVersion } from "./types";

const TODAY = "2027-01-13";
const NOW = "2027-01-13T10:00:00.000Z";

function setup() {
  const db = seedDemo(TODAY, NOW);
  const state = computeEngineState({ today: TODAY, nowIso: NOW, race: db.race, availability: db.availability, preferences: db.preferences, activities: db.activities, checkins: [] });
  const init = createInitialPlan(state, NOW).next;
  const v1: PlanVersion = { id: "v1", version: 1, createdAt: NOW, engineVersion: "t", revertedAt: null, basedOnId: null, ...init };
  const run = v1.items.find((i) => i.kind === "run" && i.date >= TODAY)!;
  const p = previewAdaptation(state, v1, [v1], { type: "cant_do", itemId: run.id }, "2027-01-13T10:05:00.000Z")!;
  const v2: PlanVersion = { id: "v2", version: 2, createdAt: "2027-01-13T10:05:00.000Z", engineVersion: "t", revertedAt: null, basedOnId: "v1", ...p.next };
  return { state, v1, v2, run };
}

describe("plan history (core undo/redo over persisted versions)", () => {
  it("builds a core history: current = latest live version", () => {
    const { v1, v2 } = setup();
    const h = toCoreHistory([v1, v2])!;
    expect(h.currentId).toBe(v2.core!.id);
    expect(h.undone).toEqual([]);
  });

  it("undo moves to the parent; redo comes back; a new version clears redo", () => {
    const { v1, v2, state } = setup();
    const u = planUndo([v1, v2], TODAY)!;
    expect(u.from.id).toBe("v2");
    expect(u.to.id).toBe("v1");
    const afterUndo = [v1, { ...v2, revertedAt: "2027-01-13T10:06:00.000Z" }];
    expect(activeVersion(afterUndo)?.id).toBe("v1");
    expect(undoneStack(afterUndo).map((v) => v.id)).toEqual(["v2"]);
    const r = planRedo(afterUndo, TODAY, state.safetyKey)!;
    expect(r.to.id).toBe("v2");
    // a version appended after the undo invalidates redo
    const v3: PlanVersion = { ...v1, id: "v3", version: 3, createdAt: "2027-01-13T10:07:00.000Z", basedOnId: "v1", source: "auto" };
    expect(planRedo([...afterUndo, v3], TODAY, state.safetyKey)).toBeNull();
  });

  it("only user changes are undoable, never automatic (e.g. safety) versions", () => {
    const { v1, v2 } = setup();
    expect(planUndo([v1, { ...v2, source: "auto" }], TODAY)).toBeNull();
    expect(planUndo([v1], TODAY)).toBeNull();
  });

  it("undo is refused once the change reaches a past day", () => {
    const { v1, v2, run } = setup();
    expect(planUndo([v1, v2], TODAY)).not.toBeNull();
    expect(planUndo([v1, v2], "2027-01-30")).toBeNull();
    expect(run.date >= TODAY).toBe(true);
  });

  it("redo is refused when the safety state changed since the version was built", () => {
    const { v1, v2 } = setup();
    const afterUndo = [v1, { ...v2, revertedAt: "2027-01-13T10:06:00.000Z" }];
    expect(planRedo(afterUndo, TODAY, "hold:illness")).toBeNull();
  });

  it("carries done/missed statuses to the version that becomes current", () => {
    const item = (id: string, status: PlanItem["status"]): PlanItem => ({
      id, date: TODAY, type: "easy", title: "x", targetDistanceM: 5000, targetDurationSec: null, paceMinSecPerKm: null,
      paceMaxSecPerKm: null, description: "", reason: "r", phase: "base", status, key: false,
    });
    const out = carryStatuses([item("a", "done"), item("b", "planned")], [item("a", "planned"), item("b", "planned")]);
    expect(out.map((i) => i.status)).toEqual(["done", "planned"]);
  });
});
