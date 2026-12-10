import { NextResponse, type NextRequest } from "next/server";
import { isSupabaseConfigured } from "./lib/config";
import { createSessionClient } from "./lib/supabase/session-response";

/** Refreshes the Supabase auth session cookie. No-op in demo mode. */
export async function proxy(request: NextRequest) {
  if (!isSupabaseConfigured) return NextResponse.next();
  const { supabase, holder } = createSessionClient(request, () => NextResponse.next({ request }));
  // Revalidates the JWT with Supabase Auth and refreshes it when needed.
  await supabase.auth.getUser();
  return holder.response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|sw.js|manifest.webmanifest|icons/|maplibre/|favicon.ico|.*\\.(?:svg|png|ico|mjs)$).*)"],
};
