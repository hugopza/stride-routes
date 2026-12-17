import type { ActivitySync } from "../sync/activity-sync";

export type IntervalsStatus =
  | { state: "not_configured"; missing: string[]; userId: string }
  | { state: "other_account" }
  /** The database does not have migration 0005 yet. */
  | { state: "no_storage" }
  /** This person can connect their own account. */
  | { state: "disconnected" }
  | { state: "ready"; /** Connected with the person's own key: it can be changed and removed here. */ own?: true; lastSyncedAt: string | null; needsKey: boolean; skippedStrava: number };

export type SyncResult =
  | { ok: true; synced: number; skippedStrava: number; /** First successful import: the plan has to be rebuilt with it. */ first: boolean }
  | { ok: false; message: string | null };

export async function fetchStatus(): Promise<IntervalsStatus | null> {
  try {
    const res = await fetch("/api/intervals/status", { cache: "no-store" });
    return res.ok ? ((await res.json()) as IntervalsStatus) : null;
  } catch {
    return null;
  }
}

async function post(path: string, body: unknown): Promise<{ ok: boolean; message: string | null }> {
  try {
    const res = await fetch(`/api/intervals/${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const b = (await res.json().catch(() => null)) as { message?: string } | null;
    return { ok: res.ok, message: b?.message ?? null };
  } catch {
    return { ok: false, message: null };
  }
}

export const connectIntervals = (key: string) => post("connect", { key });
export const disconnectIntervals = () => post("disconnect", {});

export async function requestSync(auto: boolean): Promise<SyncResult> {
  try {
    const res = await fetch("/api/intervals/sync", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ auto }) });
    const body = (await res.json().catch(() => null)) as { synced?: number; skippedStrava?: number; first?: boolean; message?: string } | null;
    return res.ok ? { ok: true, synced: body?.synced ?? 0, skippedStrava: body?.skippedStrava ?? 0, first: body?.first === true } : { ok: false, message: body?.message ?? null };
  } catch {
    return { ok: false, message: null };
  }
}

export const browserIntervalsSync: ActivitySync = {
  async state() {
    const s = await fetchStatus();
    return s?.state === "ready" ? { active: !s.needsKey, lastSyncedAt: s.lastSyncedAt } : null;
  },
  run: async () => (await requestSync(true)).ok,
};
