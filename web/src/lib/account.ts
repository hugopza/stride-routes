import { clearPrivateCaches } from "./pwa/cache";
import { getBrowserSupabase } from "./supabase/client";
import { isMissingFunction } from "./supabase/errors";

/**
 * Erases the signed-in account and, by cascade in the database, everything it has
 * (`delete_my_account()`, migration 0011), then this device. Nothing is cleared if it fails.
 */
export async function deleteAccount(): Promise<"done" | "unavailable" | "failed"> {
  const sb = getBrowserSupabase();
  if (!sb) return "failed";
  const { error } = await sb.rpc("delete_my_account");
  if (error) return isMissingFunction(error) ? "unavailable" : "failed";
  // The session no longer exists on the server: whatever this answers, it is dropped here.
  await sb.auth.signOut({ scope: "local" }).catch(() => undefined);
  await clearPrivateCaches();
  return "done";
}
