import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { generateRoutes, type GeneratedRoute, type RouteFitReason } from "@stride/routing";
import type { PlanItem as CorePlanItem } from "@stride/core";
import type { PlanItem } from "@/lib/types";
import { memoryStore } from "@/lib/repo/storage";
import { parseSessionRoute, sessionRoute, sessionRouteHref } from "./session-route";
import { forgetStart, readStart, saveStart } from "./start-memory";
import { AccountFavourites, DeviceFavourites, matching, type FavouriteRoute } from "./favourites";
import { explainRoute } from "./explain";
import { noRouteMessage } from "./handler";
import { DEMO_PARK, DemoRouteProvider } from "./demo-provider";

const item = (over: Partial<PlanItem> = {}) =>
  ({ id: "x", type: "tempo", title: "Ritme de cursa", targetDistanceM: 9000, blockedBySafety: false, ...over }) as PlanItem;
const core = (run: Record<string, unknown>) => ({ run: { type: "tempo", warmupMin: 12, paceSPerKm: { min: 350, max: 370 }, ...run } }) as unknown as CorePlanItem;
const block = (over: Record<string, unknown>) => ({ reps: 3, workMin: 8, workDistanceM: null, zone: "goal", paceSPerKm: { min: 290, max: 310 }, ...over });

async function demoRoute(purpose: "easy" | "quality" = "easy"): Promise<GeneratedRoute> {
  const r = await generateRoutes(
    { profile: "run_urban", shape: "auto", start: DEMO_PARK.center, targetDistanceM: 8000, purpose },
    { provider: new DemoRouteProvider(), maxRequests: 8 },
  );
  return r.routes[0];
}

describe("session to route", () => {
  it("takes purpose, longest bout and warm-up from the session", () => {
    const s = sessionRoute(item(), core({ blocks: [block({}), block({ workMin: 4 })] }))!;
    expect(s).toMatchObject({ purpose: "quality", distanceM: 9000, workM: 1600, warmupM: 2000 });
    expect(parseSessionRoute(new URLSearchParams(sessionRouteHref(s).split("?")[1]))).toEqual(s);
  });
  it("treats a test as one continuous effort and repeats as intervals", () => {
    const test = core({ type: "test", blocks: [block({ reps: 1, workMin: null, workDistanceM: 5000, zone: "test" })] });
    expect(sessionRoute(item({ type: "intervals" }), test)!.purpose).toBe("quality");
    const short = core({ type: "intervals", blocks: [block({ workMin: null, workDistanceM: 400, zone: "interval" })] });
    expect(sessionRoute(item({ type: "intervals" }), short)).toMatchObject({ purpose: "intervals", workM: 400 });
  });
  it("does not invent a bout length when the pace is unknown", () => {
    expect(sessionRoute(item(), core({ blocks: [block({ paceSPerKm: null })] }))).toMatchObject({ workM: null, warmupM: null });
    expect(sessionRoute(item(), null)).toMatchObject({ workM: null });
  });
  it("offers no route for gym, rest, races or sessions on hold", () => {
    for (const over of [{ type: "gym" }, { type: "rest" }, { type: "race" }, { blockedBySafety: true }, { targetDistanceM: null }] as Partial<PlanItem>[]) {
      expect(sessionRoute(item(over), null)).toBeNull();
    }
  });
  it("ignores malformed links", () => {
    expect(parseSessionRoute(new URLSearchParams("distancia=abc"))).toBeNull();
    expect(parseSessionRoute(new URLSearchParams("distancia=8000&per=fly&feina=-3"))).toMatchObject({ purpose: "any", workM: null });
  });
});

describe("remembered start", () => {
  it("is kept only on request and can be forgotten", () => {
    const s = memoryStore();
    expect(readStart(s)).toBeNull();
    expect(saveStart(s, { lat: 41.1234567, lng: 2.7654321 })).toBe(true);
    expect(readStart(s)).toEqual({ lat: 41.12346, lng: 2.76543 });
    expect(s.keys().every((k) => k.startsWith("stride:"))).toBe(true); // cleared on logout
    forgetStart(s);
    expect(s.keys()).toEqual([]);
  });
  it("ignores damaged data and a device that refuses to store", () => {
    expect(readStart(memoryStore({ "stride:route-start": "{bad" }))).toBeNull();
    expect(readStart(memoryStore({ "stride:route-start": '{"lat":900,"lng":0}' }))).toBeNull();
    const full = { ...memoryStore(), set: () => { throw new Error("quota"); } };
    expect(saveStart(full, { lat: 1, lng: 1 })).toBe(false);
  });
});

describe("favourites", () => {
  it("keeps a route once on the device, gives it back whole and deletes it", async () => {
    const f = new DeviceFavourites(memoryStore());
    const route = await demoRoute();
    await f.save(route, "Volta");
    await f.save(route, "Volta 2");
    const [one, ...rest] = await f.list();
    expect(rest).toEqual([]);
    expect(one).toMatchObject({ name: "Volta 2", where: "device", purpose: "easy", distanceM: Math.round(route.summary.distanceM) });
    expect(one.route.geometry).toHaveLength(route.geometry.length);
    expect(one.route.summary).toEqual(route.summary);
    await f.remove(one.key);
    expect(await f.list()).toEqual([]);
  });

  function account(table: { rows: Record<string, unknown>[]; error?: { code: string } }) {
    const answer = (data: unknown) => Promise.resolve(table.error ? { data: null, error: table.error } : { data, error: null });
    return {
      auth: { getUser: async () => ({ data: { user: { id: "user-a" } } }) },
      from: () => ({
        select: () => ({ order: () => ({ limit: () => answer(table.rows) }) }),
        upsert: (r: Record<string, unknown>) => { if (!table.error) table.rows.unshift(r); return answer(null); },
        delete: () => ({ eq: (_: string, k: string) => { table.rows = table.rows.filter((r) => r.route_key !== k); return answer(null); } }),
      }),
    } as unknown as SupabaseClient;
  }
  it("uses the account when the table exists", async () => {
    const table = { rows: [] as Record<string, unknown>[] };
    const f = new AccountFavourites(account(table), new DeviceFavourites(memoryStore()));
    expect((await f.save(await demoRoute(), "Volta")).where).toBe("account");
    expect(table.rows[0]).toMatchObject({ user_id: "user-a" });
    expect((await f.list())[0]).toMatchObject({ name: "Volta", where: "account" });
  });
  it("works on the device until the migration is applied", async () => {
    const f = new AccountFavourites(account({ rows: [], error: { code: "PGRST205" } }), new DeviceFavourites(memoryStore()));
    const saved = await f.save(await demoRoute(), "Volta");
    expect(saved.where).toBe("device");
    expect(await f.list()).toHaveLength(1);
    await f.remove(saved.key);
    expect(await f.list()).toHaveLength(0);
  });
  it("does not hide other failures", async () => {
    const f = new AccountFavourites(account({ rows: [], error: { code: "500" } }), new DeviceFavourites(memoryStore()));
    await expect(f.list()).rejects.toThrow("favourites-unavailable");
    await expect(f.save(await demoRoute(), "Volta")).rejects.toThrow("favourites-unavailable");
  });
  it("suggests similar distances, and for fast work only routes checked for it", () => {
    const fav = (distanceM: number, purpose: string) => ({ key: `${distanceM}${purpose}`, distanceM, purpose }) as FavouriteRoute;
    const all = [fav(8000, "easy"), fav(8600, "quality"), fav(12_000, "easy")];
    expect(matching(all, 8200, "easy").map((f) => f.distanceM)).toEqual([8000, 8600]);
    expect(matching(all, 8200, "intervals").map((f) => f.distanceM)).toEqual([8600]);
  });
});

describe("plain words", () => {
  const withFit = (r: GeneratedRoute, reasons: RouteFitReason[]): GeneratedRoute => ({ ...r, fit: { purpose: "easy", verdict: "fair", reasons, stretch: null } });
  it("explains a fast-work route and where to do the work", async () => {
    const r = await demoRoute("quality");
    const e = explainRoute(r)!;
    expect(e.why).toMatch(/^[A-Z0-9].*\.$/);
    expect(e.stretch).toMatch(/del km \d+,\d al \d+,\d/);
  });
  it("does not call a hilly route flat because its fast stretch is", async () => {
    const r = await demoRoute("quality");
    const hilly = { ...r, summary: { ...r.summary, ascentM: 200 }, fit: { ...r.fit!, reasons: ["flat", "hilly"] as RouteFitReason[] } };
    const e = explainRoute(hilly)!;
    expect(e.why).not.toContain("gairebé plana");
    expect(e.why).toContain("tram ràpid pla");
    expect(e.but).toBe("Fa força pujada.");
  });
  it("says what is not known", async () => {
    expect(explainRoute(withFit(await demoRoute(), ["climb_unknown"]))!.but).toBe("No se sap quant puja.");
  });
  it("gives no reason when there was no purpose", async () => {
    expect(explainRoute({ ...(await demoRoute()), fit: null })).toBeNull();
  });
  it("tells why nothing was offered", () => {
    expect(noRouteMessage({ dominant: "unsuited_for_session", reasons: ["too_hilly"] })).toMatch(/massa pujada.*parc/);
    expect(noRouteMessage({ dominant: "distance_deviation", closestDistanceM: 6000 })).toContain("6 km");
    expect(noRouteMessage(undefined)).toBeTruthy();
  });
});
