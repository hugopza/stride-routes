/** TEST ONLY: an Auth server with rotating refresh tokens, for the real @supabase/ssr client. Fictional users. */
export const AUTH_URL = "https://stride-test.supabase.co";
export const AUTH_KEY = "test-key";
export const COOKIE = "sb-stride-test-auth-token";

const b64 = (v: unknown) => Buffer.from(typeof v === "string" ? v : JSON.stringify(v)).toString("base64url");
export type Mode = "ok" | "offline" | "down" | "limited" | "html" | "rejected" | "hang";

export function session(userId: string, refreshToken: string, expiresInSec: number) {
  const exp = Math.floor(Date.now() / 1000) + expiresInSec;
  return {
    access_token: `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ sub: userId, exp })}.${b64("signature")}`,
    refresh_token: refreshToken,
    token_type: "bearer",
    expires_in: expiresInSec,
    expires_at: exp,
    // Long enough to need more than one cookie.
    user: { id: userId, aud: "authenticated", email: "a@example.test", app_metadata: {}, user_metadata: { filler: "x".repeat(3000) }, created_at: "2027-01-01T00:00:00Z" },
  };
}

/** The cookies the library writes: base64url, in chunks of 3180. */
export function sessionCookies(s: ReturnType<typeof session>): { name: string; value: string }[] {
  const value = `base64-${b64(s)}`;
  return (value.match(/.{1,3180}/g) ?? []).map((v, i) => ({ name: `${COOKIE}.${i}`, value: v }));
}

export function fakeAuth(userId: string) {
  const state = { mode: "ok" as Mode, refreshes: 0, calls: 0 };
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const fetcher = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input instanceof Request ? input.url : input);
    state.calls++;
    switch (state.mode) {
      case "offline": throw new TypeError("Load failed");
      case "down": return json(503, { message: "unavailable" });
      case "limited": return json(429, { error_code: "over_request_rate_limit", msg: "Request rate limit reached" });
      case "html": return new Response("<html>Sign in to this Wi-Fi</html>", { status: 403 });
      case "rejected": return json(400, { error_code: "refresh_token_already_used", msg: "Invalid Refresh Token: Already Used" });
      case "hang": return new Promise((_, no) => init?.signal?.addEventListener("abort", () => no(new TypeError("aborted"))));
    }
    if (url.includes("/token")) {
      // As the real server: a used token is only good again as the parent of the current one (its answer got lost).
      const used = Number((JSON.parse(String(init?.body)) as { refresh_token: string }).refresh_token.slice(1));
      if (used < state.refreshes - 1) return json(400, { error_code: "refresh_token_already_used", msg: "Invalid Refresh Token: Already Used" });
      if (used === state.refreshes) state.refreshes++;
      return json(200, session(userId, `r${state.refreshes}`, 3600));
    }
    return json(200, session(userId, "", 3600).user);
  };
  return { state, fetch: fetcher as typeof fetch };
}
