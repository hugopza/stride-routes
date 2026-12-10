import { describe, expect, it } from "vitest";
import { DemoRepository, DEMO_KEY } from "./demo";
import { memoryStore } from "./storage";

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

  it("undo is a NEW version; reverted version stays in history; initial plan cannot be undone", async () => {
    const { repo: r } = repo();
    const v1 = (await r.getActivePlan())!;
    expect(await r.undoLastPlanVersion("2027-01-13")).toBeNull();
    const changed = v1.items.map((i, idx) => (idx === 3 ? { ...i, status: "skipped" as const } : i));
    const v2 = await r.savePlanVersion(changed, "test");
    expect(v2.version).toBe(2);
    expect(v2.basedOnId).toBe(v1.id);
    const u = (await r.undoLastPlanVersion("2027-01-13"))!;
    expect(u.version).toBe(3);
    expect(u.id).not.toBe(v1.id);
    expect(u.items[3].status).toBe(v1.items[3].status);
    const all = await r.listPlanVersions();
    expect(all).toHaveLength(3);
    expect(all.find((v) => v.id === v2.id)?.revertedAt).not.toBeNull();
    expect(all.find((v) => v.id === v1.id)?.items).toEqual(v1.items); // history untouched
    expect((await r.getActivePlan())?.id).toBe(u.id);
  });

  it("undo never rolls back past days or completed sessions", async () => {
    const { repo: r } = repo();
    const v1 = (await r.getActivePlan())!; // starts 2027-01-13
    const day0 = v1.items[0].date;
    const day2 = v1.items[2].date;
    const adapted = v1.items.map((i) => (i.date === day2 ? { ...i, status: "skipped" as const } : i));
    await r.savePlanVersion(adapted, "adapt");
    const active = (await r.getActivePlan())!;
    await r.setPlanItemStatus(active.items[0].id, "done"); // completed on day 0
    await r.setPlanItemStatus(active.items[1].id, "done");
    // next day: undo
    const u = (await r.undoLastPlanVersion(v1.items[1].date))!;
    expect(u.items.find((i) => i.date === day0)?.status).toBe("done"); // past kept
    expect(u.items.find((i) => i.date === v1.items[1].date)?.status).toBe("done"); // completed kept
    expect(u.items.find((i) => i.date === day2)?.status).toBe("planned"); // future reverted
  });

  it("supports multi-level undo", async () => {
    const { repo: r } = repo();
    const v1 = (await r.getActivePlan())!;
    const a = await r.savePlanVersion(v1.items.map((i, k) => (k === 4 ? { ...i, title: "A" } : i)), "A");
    await r.savePlanVersion(a.items.map((i, k) => (k === 5 ? { ...i, title: "B" } : i)), "B");
    const u1 = (await r.undoLastPlanVersion("2027-01-13"))!;
    expect(u1.items[5].title).toBe(v1.items[5].title);
    expect(u1.items[4].title).toBe("A");
    const u2 = (await r.undoLastPlanVersion("2027-01-13"))!;
    expect(u2.items[4].title).toBe(v1.items[4].title);
    expect(await r.undoLastPlanVersion("2027-01-13")).toBeNull();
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
