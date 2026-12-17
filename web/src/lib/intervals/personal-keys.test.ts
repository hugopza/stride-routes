// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { handleConnect, handleDisconnect, handleStatus, handleSync, type IntervalsDeps } from "./handlers";
import { SupabaseIntervalsStore, SupabaseKeyStore } from "./store";
import { memoryDb } from "../repo/fake-supabase";

/* Synthetic people and keys only. The owner's connection lives in the environment; A and B bring their own. */
const OWNER = "00000000-0000-4000-8000-000000000001";
const A = "aaaaaaaa-0000-4000-8000-00000000000a";
const B = "bbbbbbbb-0000-4000-8000-00000000000b";
const KEYS: Record<string, string> = { "owner-key-0001": "owner", "key-of-a-0001": "a", "key-of-b-0001": "b" };
const OWNER_ENV = { INTERVALS_API_KEY: "owner-key-0001", INTERVALS_STRIDE_USER_ID: OWNER };
const ENV = { ...OWNER_ENV, INTERVALS_PERSONAL_KEYS: "1", TOKEN_ENCRYPTION_KEY: "ab".repeat(32) };

function world(env: Record<string, string> = ENV) {
  const db = memoryDb();
  const state = { now: Date.parse("2027-01-13T10:00:00Z"), revoked: new Set<string>() };
  /** Intervals.icu: each key only opens its own athlete. */
  const fetch = vi.fn(async (_url: string, init: RequestInit) => {
    const key = atob((init.headers as Record<string, string>).Authorization.slice(6)).replace("API_KEY:", "");
    const who = KEYS[key];
    if (!who || state.revoked.has(key)) return new Response("no", { status: 401 });
    return Response.json([{ id: `run-${who}`, type: "Run", start_date_local: "2027-01-12T18:30:05", distance: 8000, moving_time: 2640, source: "OAUTH_CLIENT" }]);
  });
  const as = (userId: string) => {
    const deps: IntervalsDeps = {
      env, fetch, now: () => state.now,
      session: async () => ({ userId, store: new SupabaseIntervalsStore(db.client, userId), keys: new SupabaseKeyStore(db.client, userId) }),
    };
    const post = async (h: typeof handleSync, body: unknown = {}) => {
      const res = await h(new Request("http://h/api", { method: "POST", headers: { origin: "http://h", host: "h" }, body: JSON.stringify(body) }), deps);
      return { status: res.status, text: await res.text() };
    };
    return {
      connect: (key: unknown) => post(handleConnect, { key }),
      disconnect: () => post(handleDisconnect),
      sync: () => post(handleSync),
      status: async () => (await handleStatus(deps)).json() as Promise<Record<string, unknown>>,
      runs: () => (db.tables.activities ?? []).filter((r) => r.user_id === userId).map((r) => r.external_id),
    };
  };
  return { db, state, fetch, as };
}

describe("each person's own Intervals.icu key", () => {
  it("A and B connect, and each one only receives their own runs", async () => {
    const w = world();
    const [a, b] = [w.as(A), w.as(B)];
    expect(await a.status()).toEqual({ state: "disconnected" });
    expect((await a.connect(" key-of-a-0001 ")).status).toBe(200);
    expect(await b.status()).toEqual({ state: "disconnected" });
    expect((await b.sync()).text).toContain("not_connected");
    expect((await b.connect("key-of-b-0001")).status).toBe(200);
    expect((await a.sync()).text).toContain('"first":true');
    await b.sync();
    expect(a.runs()).toEqual(["run-a"]);
    expect(b.runs()).toEqual(["run-b"]);
    expect(await a.status()).toMatchObject({ state: "ready", own: true, needsKey: false });
  });

  it("the key is stored encrypted and no answer carries it", async () => {
    const w = world();
    const a = w.as(A);
    const answers = [(await a.connect("key-of-a-0001")).text, (await a.sync()).text, JSON.stringify(await a.status()), (await a.disconnect()).text];
    expect(answers.join()).not.toContain("key-of-a");
    await a.connect("key-of-a-0001");
    expect(JSON.stringify(w.db.tables)).not.toContain("key-of-a-0001");
    expect(w.db.tables.intervals_connections[0].key_encrypted).toMatch(/^k1:/);
  });

  it("the key of A does not open when it is put in the row of B", async () => {
    const w = world();
    await w.as(A).connect("key-of-a-0001");
    w.db.tables.intervals_connections.push({ user_id: B, key_encrypted: w.db.tables.intervals_connections[0].key_encrypted });
    const calls = w.fetch.mock.calls.length;
    expect(await w.as(B).status()).toMatchObject({ state: "ready", own: true, needsKey: true });
    expect((await w.as(B).sync()).text).toContain("bad_own_key");
    expect(w.fetch.mock.calls.length).toBe(calls);
  });

  it("the owner goes on with the environment key, and nobody else can use it, not even by typing it", async () => {
    const w = world();
    const owner = w.as(OWNER);
    expect(await owner.status()).toEqual({ state: "ready", lastSyncedAt: null, needsKey: false, skippedStrava: 0 });
    await owner.sync();
    expect(owner.runs()).toEqual(["run-owner"]);
    expect((await owner.connect("key-of-a-0001")).status).toBe(503);
    expect((await w.as(A).connect("owner-key-0001")).status).toBe(422);
    expect(await w.as(A).status()).toEqual({ state: "disconnected" });
    expect(w.as(A).runs()).toEqual([]);
  });

  it.each([["wrong-key-0001"], [""], ["short"], ["with space 0001"], [null], [{ a: 1 }]])("a key that does not work is not kept (%#)", async (key) => {
    const w = world();
    expect((await w.as(A).connect(key)).status).toBe(422);
    expect(w.db.tables.intervals_connections ?? []).toEqual([]);
  });

  it("Intervals.icu being down says so and keeps nothing", async () => {
    const w = world();
    w.fetch.mockResolvedValueOnce(new Response("", { status: 503 }));
    expect((await w.as(A).connect("key-of-a-0001")).status).toBe(502);
    expect(w.db.tables.intervals_connections ?? []).toEqual([]);
  });

  it("a key revoked at Intervals.icu asks for a new one, without naming server settings", async () => {
    const w = world();
    const a = w.as(A);
    await a.connect("key-of-a-0001");
    w.state.revoked.add("key-of-a-0001");
    const r = await a.sync();
    expect(r.text).toContain("bad_own_key");
    expect(r.text).not.toContain("INTERVALS_API_KEY");
    expect(await a.status()).toMatchObject({ needsKey: true });
  });

  it("disconnecting forgets the key of that person only, and keeps the runs", async () => {
    const w = world();
    const [a, b] = [w.as(A), w.as(B)];
    await a.connect("key-of-a-0001");
    await b.connect("key-of-b-0001");
    await a.sync();
    expect((await a.disconnect()).status).toBe(200);
    expect(w.db.tables.intervals_connections.map((r) => r.user_id)).toEqual([B]);
    expect(await a.status()).toEqual({ state: "disconnected" });
    expect(a.runs()).toEqual(["run-a"]);
    expect(await b.status()).toMatchObject({ state: "ready" });
  });

  it.each([[OWNER_ENV], [{ ...OWNER_ENV, INTERVALS_PERSONAL_KEYS: "1" }], [{ ...ENV, INTERVALS_PERSONAL_KEYS: "0" }], [{ ...ENV, TOKEN_ENCRYPTION_KEY: "short" }]])("is off unless the server turns it on completely (%#)", async (env) => {
    const w = world(env as Record<string, string>);
    expect(await w.as(A).status()).toEqual({ state: "other_account" });
    expect((await w.as(A).connect("key-of-a-0001")).status).toBe(503);
    expect(w.fetch).not.toHaveBeenCalled();
    expect(await w.as(OWNER).status()).toMatchObject({ state: "ready" });
  });

  it("limits how many keys can be tried", async () => {
    const w = world();
    const res = await handleConnect(new Request("http://h/api", { method: "POST", headers: { origin: "http://h", host: "h" }, body: '{"key":"key-of-a-0001"}' }), {
      env: ENV, fetch: w.fetch, mayTryKey: () => false,
      session: async () => ({ userId: A, store: new SupabaseIntervalsStore(w.db.client, A), keys: new SupabaseKeyStore(w.db.client, A) }),
    });
    expect(res.status).toBe(429);
    expect(w.fetch).not.toHaveBeenCalled();
  });
});
