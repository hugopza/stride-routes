import { describe, expect, it, vi } from "vitest";
import {
  buildAuthorizeUrl, createOAuthState, exchangeCode, refreshStoredTokens, refreshToken, revokeToken, verifyOAuthState,
} from "../src/index.ts";
import type { LockedTokenStore, OAuthState, StravaFetch, StravaTokens } from "../src/index.ts";
import { accessToken, newRefreshCredential, refreshCredential } from "./fixtures.ts";

const nowMs = 1_744_000_000_000;
const clientId = 812;
const clientSecret = "synthetic-client-secret";
const redirectUri = "https://stride.example.test/oauth/callback";
const tokenJson = {
  access_token: accessToken,
  refresh_token: newRefreshCredential,
  expires_at: nowMs / 1000 + 21_600,
  token_type: "Bearer",
};

function setupFetch(body: unknown = tokenJson) {
  const fetch = vi.fn<StravaFetch>().mockImplementation(async () => Response.json(body));
  return { fetch, config: { fetch, clientId, clientSecret } };
}

function callbackFor(state: OAuthState, scope = "activity:read") {
  return {
    state,
    nowMs,
    query: new URLSearchParams({ state: state.value, code: "synthetic-code", scope }),
    consumeState: vi.fn().mockReturnValueOnce(true).mockReturnValue(false),
  };
}

describe("OAuth authorization", () => {
  it("requests only activity scopes and opts in to private activities explicitly", () => {
    const state = createOAuthState({ nowMs });
    const url = buildAuthorizeUrl({ clientId, redirectUri, state });
    expect(url.origin + url.pathname).toBe("https://www.strava.com/oauth/authorize");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: "812", redirect_uri: redirectUri, response_type: "code",
      approval_prompt: "auto", scope: "activity:read", state: state.value,
    });
    const privateState = createOAuthState({ nowMs, includePrivateActivities: true });
    const privateUrl = buildAuthorizeUrl({ clientId, redirectUri, state: privateState });
    expect(privateUrl.searchParams.get("scope")).toBe("activity:read,activity:read_all");
    expect(privateUrl.searchParams.get("approval_prompt")).toBe("force");
    expect(() => buildAuthorizeUrl({ clientId, redirectUri: "http://stride.example.test/callback", state }))
      .toThrow(expect.objectContaining({ code: "invalid_input" }));
  });

  it("issues unpredictable state and rejects mismatches, future issue times, and expired state", () => {
    const state = createOAuthState({ nowMs, ttlMs: 2000 });
    expect(Buffer.from(state.value, "base64url")).toHaveLength(32);
    expect(createOAuthState({ nowMs }).value).not.toBe(state.value);
    expect(verifyOAuthState(state.value, state, nowMs + 1999)).toBe(true);
    expect(verifyOAuthState(state.value, state, nowMs + 2000)).toBe(false);
    expect(verifyOAuthState(state.value, state, nowMs - 1)).toBe(false);
    expect(verifyOAuthState("wrong", state, nowMs)).toBe(false);
    expect(verifyOAuthState(null, state, nowMs)).toBe(false);
  });

  it("exchanges a validated, single-use state and retains the athlete ID and confirmed scopes", async () => {
    const { fetch, config } = setupFetch({
      ...tokenJson, athlete: { id: 101 }, scope: "activity:read activity:read_all",
    });
    const state = createOAuthState({ nowMs, includePrivateActivities: true });
    const callback = callbackFor(state, "activity:read,activity:read_all");
    await expect(exchangeCode(config, callback)).resolves.toEqual({
      athleteId: "101", scopes: ["activity:read", "activity:read_all"],
      accessToken, refreshToken: newRefreshCredential, expiresAt: tokenJson.expires_at,
    });
    expect(callback.consumeState).toHaveBeenCalledWith(state.value);
    expect(fetch).toHaveBeenCalledWith("https://www.strava.com/oauth/token", expect.objectContaining({
      method: "POST",
      redirect: "error",
      cache: "no-store",
      body: new URLSearchParams({
        client_id: "812", client_secret: clientSecret, grant_type: "authorization_code", code: "synthetic-code",
      }),
    }));
    await expect(exchangeCode(config, callback)).rejects.toMatchObject({ code: "invalid_state" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("rejects ambiguous state, refused consent, and missing baseline scope before exchange", async () => {
    const { fetch, config } = setupFetch();
    const state = createOAuthState({ nowMs });
    const duplicate = callbackFor(state);
    duplicate.query.append("state", state.value);
    await expect(exchangeCode(config, duplicate)).rejects.toMatchObject({ code: "invalid_state" });
    expect(duplicate.consumeState).not.toHaveBeenCalled();

    const denied = callbackFor(state);
    denied.query.delete("code");
    denied.query.set("error", "access_denied");
    await expect(exchangeCode(config, denied)).rejects.toMatchObject({ code: "access_denied" });
    expect(denied.consumeState).toHaveBeenCalledOnce();

    await expect(exchangeCode(config, callbackFor(state, "read,activity:read_all")))
      .rejects.toMatchObject({ code: "missing_scope" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("uses the callback scope when omitted in the token body and limits private access to opt-in", async () => {
    const { config } = setupFetch({ ...tokenJson, athlete: { id: 101 } });
    const state = createOAuthState({ nowMs });
    await expect(exchangeCode(config, callbackFor(state, "activity:read,activity:read_all")))
      .resolves.toMatchObject({ scopes: ["activity:read"] });
  });

  it("handles private-scope refusal and verifies the token response scope when supplied", async () => {
    const state = createOAuthState({ nowMs, includePrivateActivities: true });
    const { config } = setupFetch({ ...tokenJson, athlete: { id: 101 }, scope: "activity:read" });
    await expect(exchangeCode(config, callbackFor(state, "activity:read,activity:read_all")))
      .resolves.toMatchObject({ scopes: ["activity:read"] });
    const { config: missingScope } = setupFetch({ ...tokenJson, athlete: { id: 101 }, scope: "read" });
    await expect(exchangeCode(missingScope, callbackFor(state))).rejects.toMatchObject({ code: "missing_scope" });
  });
});

describe("OAuth refresh and revocation", () => {
  it("returns the latest refresh token even if the access token stays the same", async () => {
    const { fetch, config } = setupFetch();
    await expect(refreshToken(config, refreshCredential)).resolves.toEqual({
      accessToken, refreshToken: newRefreshCredential, expiresAt: tokenJson.expires_at,
    });
    expect(fetch.mock.calls[0]?.[1].body?.toString()).toBe(
      new URLSearchParams({
        client_id: "812", client_secret: clientSecret, grant_type: "refresh_token", refresh_token: refreshCredential,
      }).toString(),
    );
    const { config: missingRefresh } = setupFetch({ ...tokenJson, refresh_token: null });
    await expect(refreshToken(missingRefresh, refreshCredential)).rejects.toMatchObject({ code: "invalid_response" });
  });

  it("rechecks expiry inside the store lock and persists the whole token pair before releasing it", async () => {
    const { fetch, config } = setupFetch();
    let current: StravaTokens = { accessToken, refreshToken: refreshCredential, expiresAt: nowMs / 1000 + 60 };
    const replace = vi.fn(async (next: StravaTokens) => { current = next; });
    let lock = Promise.resolve();
    const store: LockedTokenStore = {
      withLockedTokens: async (userId, run) => {
        expect(userId).toBe("user-A");
        const operation = lock.then(() => run(current, replace));
        lock = operation.then(() => undefined);
        return operation;
      },
    };
    const results = await Promise.all([
      refreshStoredTokens(config, store, "user-A", { nowMs }),
      refreshStoredTokens(config, store, "user-A", { nowMs }),
    ]);
    expect(fetch).toHaveBeenCalledOnce();
    expect(replace).toHaveBeenCalledOnce();
    expect(results).toEqual([current, current]);
    expect(current.refreshToken).toBe(newRefreshCredential);
  });

  it("retries persistence of the same pair under the lock after an in-flight cancellation", async () => {
    const { fetch, config } = setupFetch();
    const controller = new AbortController();
    fetch.mockImplementationOnce(async (_url, init) => {
      controller.abort();
      expect(init.signal).toBeNull();
      return Response.json(tokenJson);
    });
    const current = { accessToken, refreshToken: refreshCredential, expiresAt: nowMs / 1000 };
    const next = { accessToken, refreshToken: newRefreshCredential, expiresAt: tokenJson.expires_at };
    const replace = vi.fn<(tokens: StravaTokens) => Promise<void>>()
      .mockRejectedValueOnce(new Error("synthetic write failure"))
      .mockResolvedValueOnce(undefined);
    const store: LockedTokenStore = {
      withLockedTokens: async (_userId, run) => {
        const result = await run(current, replace);
        expect(replace.mock.calls).toEqual([[next], [next]]);
        return result;
      },
    };

    await expect(refreshStoredTokens(config, store, "user-A", { nowMs, signal: controller.signal })).resolves.toEqual(next);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("signals reauthorization if all persistence attempts fail without returning the pair", async () => {
    const { fetch, config } = setupFetch();
    const current = { accessToken, refreshToken: refreshCredential, expiresAt: nowMs / 1000 };
    const replace = vi.fn<(tokens: StravaTokens) => Promise<void>>()
      .mockRejectedValue(new Error(newRefreshCredential));
    const store: LockedTokenStore = { withLockedTokens: (_userId, run) => run(current, replace) };

    const result = refreshStoredTokens(config, store, "user-A", { nowMs });
    await expect(result).rejects.toMatchObject({ code: "reauthorization_required" });
    await expect(result).rejects.not.toThrow(newRefreshCredential);
    expect(replace).toHaveBeenCalledTimes(3);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("honors preflight cancellation and signals reauthorization for a lost refresh response", async () => {
    const { fetch, config } = setupFetch();
    fetch.mockRejectedValueOnce(new Error("synthetic connection loss"));
    const current = { accessToken, refreshToken: refreshCredential, expiresAt: nowMs / 1000 };
    const replace = vi.fn();
    const store: LockedTokenStore = { withLockedTokens: (_userId, run) => run(current, replace) };

    await expect(refreshStoredTokens(config, store, "user-A", { nowMs, signal: AbortSignal.abort() }))
      .rejects.toMatchObject({ code: "aborted" });
    expect(fetch).not.toHaveBeenCalled();
    await expect(refreshStoredTokens(config, store, "user-A", { nowMs }))
      .rejects.toMatchObject({ code: "reauthorization_required" });
    expect(fetch).toHaveBeenCalledOnce();
    expect(replace).not.toHaveBeenCalled();
  });

  it("deauthorizes using Basic auth and a form body, accepting an empty success", async () => {
    const fetch = vi.fn<StravaFetch>().mockResolvedValue(new Response(null, { status: 200 }));
    await expect(revokeToken({ clientId, clientSecret, fetch }, refreshCredential)).resolves.toBeUndefined();
    expect(fetch).toHaveBeenCalledWith("https://www.strava.com/oauth/revoke", expect.objectContaining({
      method: "POST", redirect: "error",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Authorization: `Basic ${Buffer.from(`812:${clientSecret}`).toString("base64")}`,
      },
      body: new URLSearchParams({ token: refreshCredential }),
    }));
  });

  it("returns sanitized errors without retrying an ambiguous token mutation", async () => {
    const fetch = vi.fn<StravaFetch>().mockResolvedValue(new Response(clientSecret, { status: 503 }));
    const attempt = refreshToken({ clientId, clientSecret, fetch }, refreshCredential);
    await expect(attempt).rejects.toMatchObject({ code: "http", status: 503 });
    await expect(attempt).rejects.not.toThrow(clientSecret);
    expect(fetch).toHaveBeenCalledOnce();
  });
});
