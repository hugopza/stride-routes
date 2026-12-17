// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { handleRoutesRequest } from "./handler";
import { RouteRateLimiter, rateLimitConfigFromEnv } from "./rate-limit";

const limiter = () => new RouteRateLimiter({ perKeyLimit: 1000, windowMs: 60_000, dailyBudget: 5, perKeyDaily: 2 }, () => Date.parse("2027-01-13T10:00:00Z"));
const search = async (l: RouteRateLimiter, user: string, takeQuota?: () => Promise<"ok" | "person" | "everyone" | null>) => {
  const generate = vi.fn(async () => ({ routes: [] }) as never);
  const res = await handleRoutesRequest(new Request("http://h/api/routes", { method: "POST", body: "{}" }), { env: { ORS_API_KEY: "synthetic" }, demo: false, limiter: l, getUserId: async () => user, takeQuota, generate });
  return { code: ((await res.json()) as { code?: string }).code ?? "ok", asked: generate.mock.calls.length };
};

describe("one person cannot use up the routes of the others", () => {
  it("each person has a daily share, below the shared budget", async () => {
    const l = limiter();
    expect((await search(l, "a")).code).toBe("ok");
    expect((await search(l, "a")).code).toBe("ok");
    expect(await search(l, "a")).toEqual({ code: "daily_person", asked: 0 });
    expect((await search(l, "b")).code).toBe("ok");
  });
  it("the count in the database decides when there is one", async () => {
    expect(await search(limiter(), "a", async () => "person")).toEqual({ code: "daily_person", asked: 0 });
    expect(await search(limiter(), "a", async () => "everyone")).toEqual({ code: "daily_budget", asked: 0 });
    expect(await search(limiter(), "a", async () => null)).toEqual({ code: "ok", asked: 1 });
  });
  it("is on by default", () => {
    expect(rateLimitConfigFromEnv({})).toMatchObject({ perKeyDaily: 30, dailyBudget: 150 });
  });
});
