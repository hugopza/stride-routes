// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  NoValidRouteError,
  ProviderUnavailableError,
  QuotaExceededError,
  type DirectionsQuery,
  type ProviderRoute,
  type RouteProvider,
} from "@stride/routing";
import { handleRoutesRequest, type RoutesHandlerDeps } from "./handler";
import { RouteRateLimiter } from "./rate-limit";
import { DEMO_PARK, DemoRouteProvider } from "./demo-provider";

const SECRET = "ors-test-SECRET-key-123";
// Fictional point (not anyone's home): a public square.
const START = { lat: 41.9794, lng: 2.8214 };
const loopBody = { profile: "run_urban", shape: "loop", start: START, targetDistanceM: 8000, alternatives: 2 };

function req(body: unknown, headers: Record<string, string> = {}) {
  return new Request("http://localhost/api/routes", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.7", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

function deps(over: Partial<RoutesHandlerDeps> = {}): RoutesHandlerDeps {
  return {
    env: { ORS_API_KEY: SECRET },
    demo: false,
    limiter: new RouteRateLimiter({ perKeyLimit: 5, windowMs: 60_000, dailyBudget: 100 }),
    getUserId: async () => "user-a",
    ...over,
  };
}

/** Mock provider reusing the synthetic geometry generator. */
class MockProvider implements RouteProvider {
  readonly name = "mock";
  readonly attribution = "mock";
  readonly capabilities = new DemoRouteProvider().capabilities;
  calls = 0;
  constructor(private readonly behaviour: "ok" | Error = "ok") {}
  async directions(q: DirectionsQuery): Promise<ProviderRoute[]> {
    this.calls++;
    if (this.behaviour !== "ok") throw this.behaviour;
    return new DemoRouteProvider().directions(q);
  }
}

async function read(res: Response) {
  const text = await res.text();
  return { text, body: JSON.parse(text) as Record<string, unknown> };
}

describe("POST /api/routes handler", () => {
  it("returns routes from the (mocked) provider with summary and attribution", async () => {
    const provider = new MockProvider();
    const res = await handleRoutesRequest(req(loopBody), deps({ provider }));
    const { body, text } = await read(res);
    expect(res.status).toBe(200);
    expect(provider.calls).toBeGreaterThan(0);
    const routes = body.routes as Array<{ summary: { distanceM: number; deviationPct: number } }>;
    expect(routes.length).toBeGreaterThanOrEqual(1);
    expect(Math.abs(routes[0].summary.deviationPct)).toBeLessThanOrEqual(10);
    expect(text).not.toContain(SECRET);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("returns 503 with a Catalan message when ORS_API_KEY is missing", async () => {
    const res = await handleRoutesRequest(req(loopBody), deps({ env: {} }));
    const { body } = await read(res);
    expect(res.status).toBe(503);
    expect(body.code).toBe("routing_not_configured");
    expect(String(body.message)).toMatch(/no està configurat/);
  });

  it("requires a session outside demo mode", async () => {
    const res = await handleRoutesRequest(req(loopBody), deps({ getUserId: async () => null }));
    expect(res.status).toBe(401);
  });

  it("validates the body (invalid JSON, invalid request, too large)", async () => {
    expect((await handleRoutesRequest(req("{nope"), deps())).status).toBe(400);
    expect((await handleRoutesRequest(req([1, 2]), deps())).status).toBe(400);
    const bad = await handleRoutesRequest(req({ ...loopBody, profile: "rocket" }), deps({ provider: new MockProvider() }));
    expect(bad.status).toBe(400);
    expect((await read(bad)).body.code).toBe("invalid_request");
    const big = await handleRoutesRequest(req({ ...loopBody, pad: "x".repeat(9000) }), deps());
    expect(big.status).toBe(413);
  });

  it.each([
    [new QuotaExceededError("rate_limit", 30), 429, "quota_exceeded"],
    [new ProviderUnavailableError("timeout"), 503, "provider_unavailable"],
  ])("maps RoutingError to HTTP (%#)", async (err, status, code) => {
    const res = await handleRoutesRequest(req(loopBody), deps({ provider: new MockProvider(err as Error) }));
    const { body, text } = await read(res);
    expect(res.status).toBe(status);
    expect(body.code).toBe(code);
    if (code === "quota_exceeded") expect(res.headers.get("retry-after")).toBe("30");
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain(String(START.lat));
  });

  it("maps a validation failure from generate() and never leaks the key or coordinates", async () => {
    const generate = async () => {
      throw new NoValidRouteError("none valid", { dominant: "distance_deviation" });
    };
    const res = await handleRoutesRequest(req(loopBody), deps({ generate: generate as never }));
    const { body, text } = await read(res);
    expect(res.status).toBe(422);
    expect(body.code).toBe("no_valid_route");
    expect(text).not.toContain(SECRET);
  });

  it("hides unknown errors (even ones containing the key) behind a generic 500", async () => {
    const generate = async () => {
      throw new Error(`upstream said key=${SECRET} at ${START.lat},${START.lng}`);
    };
    const res = await handleRoutesRequest(req(loopBody), deps({ generate: generate as never }));
    const { body, text } = await read(res);
    expect(res.status).toBe(500);
    expect(body.code).toBe("internal");
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain(String(START.lat));
  });

  it("rate-limits per user and enforces the daily budget", async () => {
    const limiter = new RouteRateLimiter({ perKeyLimit: 2, windowMs: 60_000, dailyBudget: 3 });
    const d = deps({ limiter, provider: new MockProvider() });
    expect((await handleRoutesRequest(req(loopBody), d)).status).toBe(200);
    expect((await handleRoutesRequest(req(loopBody), d)).status).toBe(200);
    const limited = await handleRoutesRequest(req(loopBody), d);
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).not.toBeNull();
    // other user, budget: 3rd ORS-backed generation of the day ok, 4th refused
    const other = deps({ limiter, provider: new MockProvider(), getUserId: async () => "user-b" });
    expect((await handleRoutesRequest(req(loopBody), other)).status).toBe(200);
    const over = await handleRoutesRequest(req(loopBody), other);
    expect(over.status).toBe(429);
    expect((await read(over)).body.code).toBe("daily_budget");
  });

  it("demo mode returns a labelled synthetic route around the public park, without key or session", async () => {
    const res = await handleRoutesRequest(
      req(loopBody),
      deps({ demo: true, env: {}, getUserId: async () => null }),
    );
    const { body, text } = await read(res);
    expect(res.status).toBe(200);
    expect((body.demo as { label: string }).label).toBe("ruta de demostració");
    const routes = body.routes as Array<{ geometry: Array<{ lat: number; lng: number }> }>;
    expect(routes.length).toBeGreaterThanOrEqual(1);
    const first = routes[0].geometry[0];
    expect(Math.abs(first.lat - DEMO_PARK.center.lat)).toBeLessThan(0.01);
    // the user's real start never appears in the response
    expect(text).not.toContain(String(START.lat));
  });

  it.each(["out_and_back", "point_to_point"] as const)("demo mode supports %s", async (shape) => {
    const body =
      shape === "point_to_point"
        ? { profile: "walk_urban", shape, start: START, end: { lat: START.lat + 0.02, lng: START.lng + 0.01 }, alternatives: 1 }
        : { profile: "run_urban", shape, start: START, targetDistanceM: 6000, alternatives: 1 };
    const res = await handleRoutesRequest(req(body), deps({ demo: true, env: {} }));
    const { body: out } = await read(res);
    expect(res.status, JSON.stringify(out).slice(0, 300)).toBe(200);
  });
});
