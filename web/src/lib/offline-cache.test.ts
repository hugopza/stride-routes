import { describe, expect, it } from "vitest";
import { claimCache, isConnectivityError, readCached, writeCached, OWNER_KEY } from "./offline-cache";
import { memoryStore } from "./repo/storage";

const A = "aaaaaaaa-0000-4000-8000-00000000000a";
const B = "bbbbbbbb-0000-4000-8000-00000000000b";

describe("per-user offline cache", () => {
  it("never returns user A's snapshot to user B or to a signed-out session", () => {
    const s = memoryStore();
    writeCached(s, "snapshot", A, '{"secret":"A"}');
    expect(readCached(s, "snapshot", A)).toBe('{"secret":"A"}');
    expect(readCached(s, "snapshot", B)).toBeNull();
    expect(readCached(s, "snapshot", null)).toBeNull();
  });

  it("purges A's entries as soon as B claims the cache", () => {
    const s = memoryStore({ "other-app": "keep" });
    writeCached(s, "snapshot", A, "A1");
    writeCached(s, "plan", A, "A2");
    claimCache(s, B);
    expect(s.get(OWNER_KEY)).toBe(B);
    expect(s.keys().filter((k) => k.includes(A))).toEqual([]);
    expect(s.get("other-app")).toBe("keep");
    // even if A comes back, the old data is gone
    expect(readCached(s, "snapshot", A)).toBeNull();
  });

  it("falls back only on connectivity failures", () => {
    expect(isConnectivityError(new Error("permission denied"), true)).toBe(false);
    expect(isConnectivityError(new Error("not-authenticated"), true)).toBe(false);
    expect(isConnectivityError(new TypeError("Failed to fetch"), true)).toBe(true);
    expect(isConnectivityError(new Error("anything"), false)).toBe(true);
  });
});
