import { NextResponse, type NextRequest } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { patientFetch, renewedCookies } from "./session-cookies";
import { supabaseAnonKey, supabaseUrl } from "../config";

export const NO_STORE = "private, no-store, no-cache, must-revalidate";

type CookieToSet = { name: string; value: string; options?: Parameters<NextResponse["cookies"]["set"]>[2] };

/** Write refreshed auth cookies + SDK cache headers onto a response and make it uncacheable. */
export function writeSessionCookies(res: NextResponse, toSet: CookieToSet[], headers: Record<string, string> = {}) {
  toSet.forEach(({ name, value, options }) => res.cookies.set(name, value, options));
  Object.entries(headers).forEach(([k, v]) => res.headers.set(k, v));
  res.headers.set("Cache-Control", NO_STORE);
  return res;
}

/**
 * Supabase server client bound to a request and to a *mutable* response
 * holder, following the @supabase/ssr Next.js pattern: refreshed auth cookies
 * AND the SDK-supplied cache headers are written onto the response that is
 * actually returned. Responses that set auth cookies are never cacheable.
 */
export function createSessionClient(request: NextRequest, initial: () => NextResponse) {
  const holder = { response: initial() };
  const supabase = createServerClient(supabaseUrl, supabaseAnonKey, {
    global: { fetch: patientFetch() },
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll: (all, headers) => {
        const toSet = renewedCookies(all);
        if (toSet.length === 0) return;
        toSet.forEach(({ name, value }) => request.cookies.set(name, value));
        holder.response = writeSessionCookies(initial(), toSet, headers ?? {});
      },
    },
  });
  return { supabase, holder };
}
