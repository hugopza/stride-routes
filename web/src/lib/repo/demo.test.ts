import { describe, expect, it } from "vitest";
import { DemoRepository, DEMO_KEY } from "./demo";
import { memoryStore } from "./storage";
import { seedDemo } from "../demo/seed";
import { computeEngineState, previewAdaptation, snapshotIfChanged, type EngineInputs } from "../engine";
import type { PlanVersion } from "../types";

function inputs(): EngineInputs {
  const db = seedDemo("2027-01-13", "2027-01-13T10:00:00.000Z");
  return { today: "2027-01-13", nowIso: "2027-01-13T10:00:00.000Z", race: db.race, availability: db.availability, preferences: db.preferences, activities: db.activities, checkins: db.checkins };
}

function preview(v: PlanVersion, type: "cant_do") {
  const state = computeEngineState(inputs());
  const run = v.items.find((i) => i.kind === "run" && i.date >= "2027-01-13")!;
  return previewAdaptation(state, v, [v], { type, itemId: run.id }, "2027-01-13T10:05:00.000Z")!;
}

const fixedNow = () => new Date("2027-01-13T10:00:00Z");

function repo() {
  const store = memoryStore({ "other-app:key": "keep" });
  return { store, repo: new DemoRepository(store, fixedNow) };
}

describe("DemoRepository", () => {
  it("seeds a synthetic, fictional runner on first read", async () => {
    const { repo: r, store } = repo();
    const profile = await r.getProfile();
    expect(profile?.displayName).toBe("Alex Demo");
    const acts = await r.listActivities();
    expect(acts.length).toBeGreaterThan(20);
    expect(acts.every((a) => a.provenance === "demo")).toBe(true);
    // Missing values stay null, never 0
    expect(acts.some((a) => a.avgHr === null)).toBe(true);
    expect(acts.every((a) => a.avgHr !== 0 && a.rpeMin !== 0)).toBe(true);
    expect(store.get(DEMO_KEY)).not.toBeNull();
    const plan = await r.getActivePlan();
    expect(plan?.items).toHaveLength(14);
    expect(plan?.items[0].date).toBe("2027-01-13");
  });

  it("detects duplicates and allows explicit override", async () => {
    const { repo: r } = repo();
    const input = { startLocal: "2027-01-12T07:00", distanceM: 8000, movingTimeSec: 2800, avgHr: null, rpeMin: 4, rpeMax: null, notes: null };
    expect((await r.addActivity(input)).status).toBe("saved");
    const again = await r.addActivity({ ...input, startLocal: "2027-01-12T07:20" });
    expect(again.status).toBe("duplicate");
    expect((await r.addActivity(input, { allowDuplicate: true })).status).toBe("saved");
  });

  it("persists core plan versions; undo/redo move the current pointer (core history); nothing is deleted", async () => {
    const { repo: r } = repo();
    const v1 = (await r.getActivePlan())!;
    expect(v1.core?.engineVersion).toBe("0.3.3");
    expect(v1.items.every((i) => i.kind != null)).toBe(true);
    expect(await r.undoPlanVersion("2027-01-13")).toBeNull(); // initial plan cannot be undone
    const p = preview(v1, "cant_do");
    const v2 = await r.savePlanVersion(p.next);
    expect(v2.version).toBe(2);
    expect(v2.basedOnId).toBe(v1.id);
    expect(v2.core?.parentId).toBe(v1.core?.id);
    const u = (await r.undoPlanVersion("2027-01-13"))!;
    expect(u.id).toBe(v1.id);
    const all = await r.listPlanVersions();
    expect(all).toHaveLength(2);
    expect(all.find((v) => v.id === v2.id)?.revertedAt).not.toBeNull();
    const re = (await r.redoPlanVersion("2027-01-13", v2.safetyKey))!;
    expect(re.id).toBe(v2.id);
    expect((await r.getActivePlan())?.id).toBe(v2.id);
  });

  it("undo keeps sessions already marked done", async () => {
    const { repo: r } = repo();
    const v1 = (await r.getActivePlan())!;
    const v2 = await r.savePlanVersion(preview(v1, "cant_do").next);
    const doneItem = v2.items.find((i) => i.kind === "strength" || (i.kind === "run" && v1.items.some((x) => x.id === i.id)))!;
    await r.setPlanItemStatus(doneItem.id, "done");
    const u = (await r.undoPlanVersion("2027-01-13"))!;
    expect(u.items.find((i) => i.id === doneItem.id)?.status).toBe("done");
  });

  it("stores immutable prediction snapshots (append only), including insufficient ones without times", async () => {
    const { repo: r } = repo();
    const seeded = await r.listPredictions();
    expect(seeded.length).toBeGreaterThan(0);
    expect(seeded.every((s) => s.core?.inputHash === s.inputHash)).toBe(true);
    const insufficient = snapshotIfChanged(computeEngineState({ ...inputs(), activities: [] }), seeded.at(-1), "2027-01-13T11:00:00.000Z")!;
    await r.addPrediction(insufficient);
    const after = await r.listPredictions();
    expect(after).toHaveLength(seeded.length + 1);
    expect(after.at(-1)).toMatchObject({ status: "insufficient", estimateSec: null });
  });

  it("stores safety check-in fields", async () => {
    const { repo: r } = repo();
    const c = await r.addCheckin({ date: "2027-01-13", kind: "pre", feeling: null, reasons: [], pain: false, painNote: null, rpe: null, activityId: null, illness: ["fever"] });
    await r.updateCheckin(c.id, { heat: true });
    expect((await r.listCheckins()).find((x) => x.id === c.id)).toMatchObject({ illness: ["fever"], heat: true });
  });

  it("stores check-ins and updates them (one-tap then optional reason)", async () => {
    const { repo: r } = repo();
    const c = await r.addCheckin({ date: "2027-01-13", kind: "pre", feeling: 2, reasons: [], pain: false, painNote: null, rpe: null, activityId: null });
    await r.updateCheckin(c.id, { reasons: ["legs"] });
    const all = await r.listCheckins();
    expect(all.find((x) => x.id === c.id)?.reasons).toEqual(["legs"]);
  });

  it("exports everything and deletes only Stride keys", async () => {
    const { repo: r, store } = repo();
    const bundle = await r.exportAll();
    expect(bundle.schema).toBe("stride-export-v1");
    expect(bundle.mode).toBe("demo");
    expect(bundle.activities.length).toBeGreaterThan(0);
    await r.deleteAllLocal();
    expect(store.get(DEMO_KEY)).toBeNull();
    expect(store.get("other-app:key")).toBe("keep");
  });
});
