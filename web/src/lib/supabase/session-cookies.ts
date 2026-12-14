import type { SupabaseClient } from "@supabase/supabase-js";

/** Longer than this, a renewal is given up: a request frozen by the phone would block all the others. */
const REFRESH_TIMEOUT_MS = 15_000;

/**
 * `fetch` for the auth client. auth-js deletes the session on any answer to a renewal that is not a
 * 5xx, also on "too many requests" or on the page of a Wi-Fi portal. Only a real refusal by the auth
 * server (a JSON 4xx) goes through; the rest is turned into a 503, which it retries.
 */
export function patientFetch(base: typeof fetch = (...a) => fetch(...a)): typeof fetch {
  return async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.includes("/auth/v1/token?grant_type=refresh_token")) return base(input, init);
    const res = await base(input, { ...init, signal: init?.signal ?? AbortSignal.timeout(REFRESH_TIMEOUT_MS) });
    if (res.ok || res.status >= 500) return res;
    const refused = [400, 401, 403, 422].includes(res.status) && (await res.clone().json().then((b: unknown) => typeof b === "object" && b !== null, () => false));
    return refused ? res : new Response("{}", { status: 503, headers: { "content-type": "application/json" } });
  };
}

/**
 * Cookies the server may write. It renews a session, it never ends one: its answer can arrive after
 * the browser has stored a newer session, and would delete it. The browser client asks on its own
 * and signs out when the refusal is real. Leftover chunks are still removed along with a renewal.
 */
export function renewedCookies<T extends { value: string }>(toSet: T[]): T[] {
  return toSet.some((c) => c.value !== "") ? toSet : [];
}

/** The account of the session stored in the cookies, also when it has expired. No network. */
export async function storedUserId(sb: SupabaseClient): Promise<string | null> {
  const { storage, storageKey } = sb.auth as unknown as { storage?: { getItem(k: string): Promise<unknown> | unknown }; storageKey?: string };
  try {
    const raw = await storage?.getItem(storageKey ?? "");
    const s = (typeof raw === "string" ? JSON.parse(raw) : raw) as { refresh_token?: string; user?: { id?: string } } | null;
    return s?.refresh_token ? (s.user?.id ?? null) : null;
  } catch {
    return null;
  }
}
