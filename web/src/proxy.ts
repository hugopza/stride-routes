import { NextResponse, type NextRequest } from "next/server";
import { isSupabaseConfigured } from "./lib/config";
import { createSessionClient } from "./lib/supabase/session-response";

/**
 * Renews the Supabase session cookie on documents and API calls (a cookie written by the server
 * outlives one written by a script on Safari). Prefetches and data requests are left out: each one
 * would renew the same token again, at the same time as the browser. No-op in demo mode.
 */
export async function proxy(request: NextRequest) {
  if (!isSupabaseConfigured) return NextResponse.next();
  const { supabase, holder } = createSessionClient(request, () => NextResponse.next({ request }));
  // Revalidates the JWT with Supabase Auth and refreshes it when needed.
  await supabase.auth.getUser();
  return holder.response;
}

export const config = {
  matcher: [
    {
      source: "/((?!_next/static|_next/image|sw.js|manifest.webmanifest|icons/|maplibre/|favicon.ico|.*\\.(?:svg|png|ico|mjs)$).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
        { type: "header", key: "rsc" },
      ],
    },
  ],
};
