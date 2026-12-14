import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AUTH_KEY, AUTH_URL, COOKIE, fakeAuth, session, sessionCookies } from "@/test/fake-auth";
import { SupabaseRepository } from "../repo/supabase";
import { memoryStore } from "../repo/storage";
import { createAppClient } from "./client";
import { SessionUnavailableError } from "./session-error";

const jar = () => document.cookie.split("; ").filter((c) => c.startsWith(COOKIE));
const clearJar = () => jar().forEach((c) => (document.cookie = `${c.split("=")[0]}=; path=/; max-age=0`));
const put = (expiresIn: number, user = "user-a") => sessionCookies(session(user, "r0", expiresIn)).forEach((c) => (document.cookie = `${c.name}=${c.value}; path=/`));

beforeEach(() => {
  clearJar();
  vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 400 });
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  clearJar();
});

function app(mode: ReturnType<typeof fakeAuth>["state"]["mode"]) {
  const auth = fakeAuth("user-a");
  auth.state.mode = mode;
  const sb = createAppClient(AUTH_URL, AUTH_KEY, auth.fetch);
  return { auth, sb, repo: new SupabaseRepository(sb, memoryStore()) };
}

describe("a session whose access token expired overnight", () => {
  it("is renewed and stays in its cookies", async () => {
    put(-3600);
    expect(await app("ok").repo.currentUserId()).toBe("user-a");
    expect(jar().length).toBeGreaterThan(1);
  });

  for (const mode of ["offline", "down", "limited", "html", "hang"] as const) {
    it(`is kept when the renewal fails for a while: ${mode}`, async () => {
      put(-3600);
      const { repo } = app(mode);
      const error = await repo.currentUserId().catch((e: unknown) => e);
      expect(error).toBeInstanceOf(SessionUnavailableError);
      expect((error as SessionUnavailableError).userId).toBe("user-a");
      await vi.advanceTimersByTimeAsync(40_000);
      expect(jar().length).toBeGreaterThan(1);
    });
  }

  it("comes back by itself after the failure", async () => {
    put(-3600);
    const { repo, auth } = app("offline");
    await expect(repo.currentUserId()).rejects.toBeInstanceOf(SessionUnavailableError);
    auth.state.mode = "ok";
    await vi.advanceTimersByTimeAsync(100_000);
    expect(await repo.currentUserId()).toBe("user-a");
  });

  it("survives renewed cookies that never arrived: the server had renewed it an hour ago", async () => {
    put(-3600); // still r0
    const { repo, auth } = app("ok");
    auth.state.refreshes = 1; // the proxy got r1 and its answer was lost
    expect(await repo.currentUserId()).toBe("user-a");
    expect(auth.state.refreshes).toBe(1);
  });

  it("ends when the server rejects it", async () => {
    put(-3600);
    expect(await app("rejected").repo.currentUserId()).toBeNull();
    expect(jar()).toEqual([]);
  });

  it("no session is no session, with or without connection", async () => {
    expect(await app("offline").repo.currentUserId()).toBeNull();
  });

  it("a write during an outage does not say that the session is over", async () => {
    put(3600);
    const { repo } = app("offline");
    await expect(repo.saveAvailability([])).rejects.toBeInstanceOf(SessionUnavailableError);
    expect(jar().length).toBeGreaterThan(1);
  });

  it("never writes a token to local storage", async () => {
    put(-3600);
    await app("ok").repo.currentUserId();
    expect(JSON.stringify({ ...localStorage })).not.toMatch(/r1|access_token|refresh_token/);
  });
});
