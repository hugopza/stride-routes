import "server-only";
import { cookies } from "next/headers";
import { createServerClient } from "@supabase/ssr";
import { patientFetch, renewedCookies } from "./session-cookies";
import { isSupabaseConfigured, supabaseAnonKey, supabaseUrl } from "../config";

/** Server Supabase client bound to the request cookies. Null in demo mode. */
export async function getServerSupabase() {
  if (!isSupabaseConfigured) return null;
  const cookieStore = await cookies();
  return createServerClient(supabaseUrl, supabaseAnonKey, {
    global: { fetch: patientFetch() },
    cookies: {
      getAll: () => cookieStore.getAll(),
      setAll: (toSet) => {
        try {
          renewedCookies(toSet).forEach(({ name, value, options }) => cookieStore.set(name, value, options));
        } catch {
          // Called from a Server Component: the proxy refreshes the session instead.
        }
      },
    },
  });
}
