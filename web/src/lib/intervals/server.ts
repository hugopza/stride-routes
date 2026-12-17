import "server-only";
import { getServerSupabase } from "@/lib/supabase/server";
import type { IntervalsDeps } from "./handlers";
import { SupabaseDetailStore } from "@/lib/sync/run-details";
import { SupabaseTwins } from "@/lib/sync/twins";
import { RouteRateLimiter } from "@/lib/routes/rate-limit";
import { SupabaseIntervalsStore, SupabaseKeyStore } from "./store";

const tries = new RouteRateLimiter({ perKeyLimit: 5, windowMs: 60_000, dailyBudget: 0 });

/** Production wiring of the Intervals.icu handlers. */
export const intervalsDeps: IntervalsDeps = {
  env: process.env,
  async session() {
    const sb = await getServerSupabase();
    if (!sb) return null;
    const { data } = await sb.auth.getUser();
    return data.user ? { userId: data.user.id, store: new SupabaseIntervalsStore(sb, data.user.id), details: new SupabaseDetailStore(sb, data.user.id, "intervals"), twins: new SupabaseTwins(sb, data.user.id), keys: new SupabaseKeyStore(sb, data.user.id) } : null;
  },
  mayTryKey: (userId) => tries.checkKey(userId).ok,
  fetch: (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(30_000) }),
};
