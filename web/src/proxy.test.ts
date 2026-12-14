// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { unstable_doesMiddlewareMatch as matches } from "next/experimental/testing/server";
import { AUTH_KEY, AUTH_URL, COOKIE, fakeAuth, session, sessionCookies, type Mode } from "@/test/fake-auth";

// Next expects it as a global before its test helper loads.
await vi.hoisted(async () => Object.assign(globalThis, { AsyncLocalStorage: (await import("node:async_hooks")).AsyncLocalStorage }));
vi.mock("@/lib/config", () => ({ isSupabaseConfigured: true, supabaseUrl: "https://stride-test.supabase.co", supabaseAnonKey: "test-key" }));
vi.mock("./lib/config", () => ({ isSupabaseConfigured: true, supabaseUrl: AUTH_URL, supabaseAnonKey: AUTH_KEY }));
import { config, proxy } from "./proxy";

const auth = fakeAuth("user-a");
beforeEach(() => {
  auth.state.mode = "ok";
  auth.state.refreshes = 0;
  vi.stubGlobal("fetch", auth.fetch);
});

async function visit(mode: Mode, expiresIn = -3600) {
  auth.state.mode = mode;
  const req = new NextRequest("https://app.test/pla");
  sessionCookies(session("user-a", "r0", expiresIn)).forEach((c) => req.cookies.set(c.name, c.value));
  const res = await proxy(req);
  return res.cookies.getAll().filter((c) => c.name.startsWith(COOKIE));
}

describe("proxy", () => {
  it("renews an expired session on the response, for as long as the browser allows", async () => {
    const set = await visit("ok");
    expect(set.some((c) => c.value.startsWith("base64-") && (c.maxAge ?? 0) > 86400 * 300)).toBe(true);
    expect(set.every((c) => c.path === "/")).toBe(true);
  });

  for (const mode of ["rejected", "limited", "html"] as const)
    it(`never deletes the session, the browser may hold a newer one: ${mode}`, async () => {
      expect(await visit(mode)).toEqual([]);
    }, 40_000);

  it("leaves prefetches and data requests alone: only documents and the API renew", () => {
    const hit = (headers: Record<string, string>, url = "/pla") => matches({ config, nextConfig: {}, url, headers });
    expect(hit({})).toBe(true);
    expect(hit({}, "/api/routes")).toBe(true);
    expect(hit({ "next-router-prefetch": "1", rsc: "1" })).toBe(false);
    expect(hit({ purpose: "prefetch" })).toBe(false);
    expect(hit({ rsc: "1" })).toBe(false);
  });
});
