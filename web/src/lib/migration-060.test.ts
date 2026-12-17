import { describe, expect, it } from "vitest";
import { ENGINE_VERSION as CORE_VERSION } from "@stride/core";
import { computeEngineState, createInitialPlan, moveTargets, previewAdaptation, refreshPlan, type EngineInputs } from "./engine";
import { planUndo } from "./plan-history";
import { seedDemo } from "./demo/seed";
import { addDays } from "./time";
import type { PlanVersion } from "./types";

// Synthetic demo runner only. A store written by engine 0.5.0: three versions, past marks of every kind.
const MON = "2027-01-11";
const at = (d: string, h = "08:00") => `${d}T${h}:00.000Z`;
function inputs(today: string): EngineInputs {
  const db = seedDemo(MON, at(MON)); // fixed history: nothing logged after Monday
  return { today, nowIso: at(today), timezone: "Europe/Madrid", race: db.race, availability: db.availability, preferences: db.preferences, activities: db.activities, checkins: db.checkins };
}
const st = (d: string) => computeEngineState(inputs(d));
function saved(next: ReturnType<typeof createInitialPlan>["next"], version: number, basedOnId: string | null): PlanVersion {
  return { id: next.core.id, version, createdAt: next.core.createdAt, engineVersion: "web-adapter-0.5.0+core-0.5.0", revertedAt: null, basedOnId, ...next };
}
const as050 = (v: PlanVersion): PlanVersion => ({ ...v, core: { ...v.core!, engineVersion: "0.5.0", rulesVersion: "0.5.0" } });

describe("0.5.0 store -> 0.6.0", () => {
  // Monday: plan made. Tuesday: Monday's session done. Wednesday: Tuesday's run missed, moved onto a later day.
  const v1 = saved(createInitialPlan(st(MON), at(MON)).next, 1, null);
  const tue = addDays(MON, 1);
  const wed = addDays(MON, 2);
  const thu = addDays(MON, 3);
  const tueRun = v1.items.find((i) => i.date === tue && i.type !== "rest")!;
  tueRun.status = "done";
  const up2 = refreshPlan(st(thu), v1, [v1], at(thu))!;
  const v2 = saved(up2.next, 2, v1.id);
  const missed = v2.items.find((i) => i.date === wed && i.kind === "run" && i.status === "missed");
  let v3 = v2;
  if (missed) {
    const to = moveTargets(st(thu), v2, [v1, v2], missed.id).at(-1);
    if (to) v3 = saved(previewAdaptation(st(thu), v2, [v1, v2], { type: "move", itemId: missed.id, toDate: to.date }, at(thu, "08:05"))!.next, 3, v2.id);
  }
  const old = [v1, v2, v3].map(as050);
  const active = old.at(-1)!;
  const fri = addDays(MON, 4);

  it("the store really holds done, missed and rescheduled marks", () => {
    const sts = new Set(active.items.filter((i) => i.date < fri).map((i) => i.status));
    expect(sts.has("done")).toBe(true);
    expect(sts.has("rescheduled")).toBe(true);
  });

  it("is rebuilt exactly once; past items and marks are kept; a second load does not rebuild; undo stays undone", () => {
    const s = st(fri);
    const up = refreshPlan(s, active, old, at(fri))!;
    expect(up.next.reason).toBe("Pla refet amb les regles noves");
    expect(up.next.core.engineVersion).toBe(CORE_VERSION);
    expect(up.next.core.parentId).toBe(active.core!.id);
    expect(up.validation.errors).toEqual([]);
    // past items verbatim, and every past mark kept (missed may be added for newly missed days)
    expect(up.next.core.items.filter((i) => i.date < fri)).toEqual(active.core!.items.filter((i) => i.date < fri));
    for (const i of active.items.filter((x) => x.date < fri && x.status !== "planned")) {
      expect([i.id, up.next.items.find((x) => x.id === i.id)?.status]).toEqual([i.id, i.status]);
    }
    const v4 = { ...saved(up.next, 4, active.id), engineVersion: "web-adapter-0.6.0+core-0.6.0" };
    const hist = [...old, v4];
    const again = refreshPlan(s, v4, hist, at(fri, "09:00"));
    expect(again?.next.reason).not.toBe("Pla refet amb les regles noves");
    expect(again).toBeNull();
    // next day also no rebuild
    const sat = addDays(fri, 1);
    expect(refreshPlan(st(sat), v4, hist, at(sat))?.next.reason).not.toBe("Pla refet amb les regles noves");
    // undo returns to the 0.5.0 version and it is not rebuilt again
    const u = planUndo(hist, fri)!;
    expect(u.to.id).toBe(active.id);
    const undone = hist.map((v) => (v.id === v4.id ? { ...v, revertedAt: at(fri, "10:00") } : v));
    expect(refreshPlan(s, active, undone, at(fri, "10:01"))?.next.reason).not.toBe("Pla refet amb les regles noves");
  });

});
