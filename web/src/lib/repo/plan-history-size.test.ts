import { describe, expect, it } from "vitest";
import { withoutSynced, type StrideData } from "@/components/stride/stride-provider";
import { memoryDb } from "./fake-supabase";
import { SupabaseRepository } from "./supabase";
import { DemoRepository } from "./demo";
import type { NewPlanVersion } from "../types";

/* A whole preparation makes about a hundred plan versions. Synthetic rows. */
const VERSIONS = 90;
const EACH = 30;

describe("weeks of plan versions", () => {
  it("every version keeps all its sessions when there are more than one answer can hold", async () => {
    const day = (v: number, i: number) => new Date(Date.UTC(2027, 0, 1 + v + i)).toISOString().slice(0, 10);
    const db = memoryDb({
      plan_versions: Array.from({ length: VERSIONS }, (_, v) => ({ id: `v${v}`, version: v + 1, created_at: "", reason: "", engine_version: "x", status: v === VERSIONS - 1 ? "active" : "superseded" })),
      plan_items: Array.from({ length: VERSIONS * EACH }, (_, n) => ({ plan_version_id: `v${Math.floor(n / EACH)}`, client_key: `i${n}`, date: day(Math.floor(n / EACH), n % EACH), type: "easy", status: "planned" })),
    });
    const repo = new SupabaseRepository(db.client, { get: () => null, set: () => {}, remove: () => {}, keys: () => [] });
    expect((await repo.listPlanVersions()).map((v) => v.items.length)).toEqual(Array(VERSIONS).fill(EACH));
  });
  it("an alarm symptom is still read after more than a thousand newer check-ins", async () => {
    const db = memoryDb({
      manual_checkins: Array.from({ length: 1300 }, (_, n) => ({ id: `c${n}`, date: new Date(Date.UTC(2027, 0, 1 + n)).toISOString().slice(0, 10), kind: "pre", reasons: [], symptoms: n === 0 ? ["chest_pain"] : [], created_at: "" })),
    });
    const repo = new SupabaseRepository(db.client, { get: () => null, set: () => {}, remove: () => {}, keys: () => [] });
    const all = await repo.listCheckins();
    expect(new Set(all.map((c) => c.id)).size).toBe(1300);
    expect(all.some((c) => c.symptoms?.includes("chest_pain"))).toBe(true);
  });
  it("the offline copy does not carry the earlier plans", () => {
    const d = { activities: [], history: Array(VERSIONS).fill({ id: "v" }), plan: { id: "now" }, engine: { classified: [], today: "2027-01-01", load: { runDates: [] }, predictionInput: null, inputs: { activities: [] } } } as unknown as StrideData;
    expect(withoutSynced(d)).toMatchObject({ history: [], plan: { id: "now" } });
  });
  it("the local store keeps the latest ones and the numbering goes on", async () => {
    const kv = new Map<string, string>();
    const repo = new DemoRepository({ get: (k) => kv.get(k) ?? null, set: (k, v) => void kv.set(k, v), remove: (k) => void kv.delete(k), keys: () => [...kv.keys()] });
    for (let i = 0; i < 80; i++) await repo.savePlanVersion({ core: { id: `c${i}` }, items: [], reason: "", source: "auto", safetyKey: "ok" } as unknown as NewPlanVersion);
    const all = await repo.listPlanVersions();
    expect(all.length).toBeLessThan(80);
    expect(all.at(-1)).toMatchObject({ id: "c79", version: 81 });
  });
});
