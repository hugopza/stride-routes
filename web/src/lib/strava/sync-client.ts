import { getBrowserSupabase } from "../supabase/client";
import type { ActivitySync } from "../sync/activity-sync";

export interface StravaStatus {
  configured: boolean;
  missing: string[];
  connection: { needsReauth: boolean; includesPrivate: boolean; lastSyncedAt: string | null } | null;
}

export async function fetchStatus(): Promise<StravaStatus | null> {
  try {
    const res = await fetch("/api/strava/status", { cache: "no-store" });
    return res.ok ? ((await res.json()) as StravaStatus) : null;
  } catch {
    return null;
  }
}

async function post<T>(path: string, body: object): Promise<{ ok: true; body: T } | { ok: false; message: string | null }> {
  try {
    const res = await fetch(`/api/strava/${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const out = (await res.json().catch(() => null)) as (T & { message?: string }) | null;
    return res.ok && out ? { ok: true, body: out } : { ok: false, message: out?.message ?? null };
  } catch {
    return { ok: false, message: null };
  }
}
/** The Strava consent page to open. */
export const requestConnect = (includePrivate: boolean) => post<{ url: string }>("connect", { includePrivate });
export const requestDisconnect = () => post<{ revoked: boolean; planKept: boolean }>("disconnect", {});

export type SyncResult = { ok: true; synced: number } | { ok: false; message: string | null };

export async function requestSync(auto: boolean): Promise<SyncResult> {
  try {
    const res = await fetch("/api/strava/sync", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ auto }) });
    const body = (await res.json().catch(() => null)) as { synced?: number; message?: string } | null;
    return res.ok ? { ok: true, synced: body?.synced ?? 0 } : { ok: false, message: body?.message ?? null };
  } catch {
    return { ok: false, message: null };
  }
}

export const browserStravaSync: ActivitySync = {
  async state() {
    const sb = getBrowserSupabase();
    if (!sb) return null;
    // RLS + column grants: only this user's row, never token columns.
    const { data, error } = await sb.from("source_connections").select("status,last_synced_at").eq("provider", "strava").maybeSingle();
    // To be reconnected: nothing to read, and it must not hold anything back.
    if (error || data?.status !== "active") return null;
    return { active: true, lastSyncedAt: data.last_synced_at == null ? null : String(data.last_synced_at) };
  },
  run: async () => (await requestSync(true)).ok,
};
