import "server-only";
import { getServerSupabase } from "@/lib/supabase/server";
import { getServiceSupabase } from "@/lib/supabase/service";
import { SupabaseDetailStore } from "@/lib/sync/run-details";
import { SupabaseTwins } from "@/lib/sync/twins";
import type { StravaDeps } from "./handlers";
import { SupabaseStravaStore } from "./store";

const TIMEOUT_MS = 15_000;

/** Production wiring of the Strava handlers. */
export const stravaDeps: StravaDeps = {
  env: process.env,
  async getUserId() {
    const sb = await getServerSupabase();
    if (!sb) return null;
    const { data } = await sb.auth.getUser();
    return data.user?.id ?? null;
  },
  createStore(config) {
    const sb = getServiceSupabase();
    return sb && new SupabaseStravaStore(sb, config.cipher);
  },
  createDetails(userId) {
    const sb = getServiceSupabase();
    return sb && new SupabaseDetailStore(sb, userId, "strava");
  },
  createTwins(userId) {
    const sb = getServiceSupabase();
    return sb && new SupabaseTwins(sb, userId);
  },
  fetch(url, init) {
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    return fetch(url, { ...init, signal: init.signal ? AbortSignal.any([init.signal, timeout]) : timeout });
  },
};
