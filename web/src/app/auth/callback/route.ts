import { NextResponse, type NextRequest } from "next/server";
import type { EmailOtpType } from "@supabase/supabase-js";
import { isSupabaseConfigured } from "@/lib/config";
import { callbackTarget } from "@/lib/auth";
import { NO_STORE, createSessionClient } from "@/lib/supabase/session-response";

export const dynamic = "force-dynamic";

/** Magic-link / email confirmation landing. Only redirects within this origin. */
export async function GET(request: NextRequest) {
  const url = new URL(request.url);
  const home = new URL("/", url.origin);
  if (!isSupabaseConfigured) {
    const r = NextResponse.redirect(home);
    r.headers.set("Cache-Control", NO_STORE);
    return r;
  }
  const code = url.searchParams.get("code");
  const tokenHash = url.searchParams.get("token_hash");
  const type = url.searchParams.get("type") as EmailOtpType | null;

  // Session cookies are written onto THIS redirect response.
  let target = new URL(callbackTarget(url.searchParams.get("next")), url.origin);
  const { supabase, holder } = createSessionClient(request, () => NextResponse.redirect(target));
  let ok = false;
  if (code) ok = !(await supabase.auth.exchangeCodeForSession(code)).error;
  else if (tokenHash && type) ok = !(await supabase.auth.verifyOtp({ token_hash: tokenHash, type })).error;

  if (!ok) {
    target = new URL("/auth/login?error=callback", url.origin);
    const r = NextResponse.redirect(target);
    r.headers.set("Cache-Control", NO_STORE);
    return r;
  }
  const res = holder.response;
  res.headers.set("Cache-Control", NO_STORE);
  return res;
}
