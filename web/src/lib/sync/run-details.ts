/**
 * Reads the per-second recording of synced runs and keeps only what is derived
 * from it (splits per km, stretches of constant speed). Provider-independent.
 *
 * It is an extra: it runs after the activities are safely stored, a few runs at
 * a time, and no failure here can break a sync or touch an activity.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { SPLITS_VERSION, analyzeRun, type RunDetail, type RunStreams } from "@stride/core";
import { SupabaseTwins } from "./twins";

/** Runs read per sync: new ones first, then the history little by little. */
export const DETAIL_BATCH = 10;
/** Stop starting new reads after this long: the sync has to answer. */
export const DETAIL_BUDGET_MS = 15_000;
const MAX_FAILURES = 3;
const RETRY_MS = 24 * 3_600_000;

export interface PendingRun {
  id: string;
  externalId: string;
  sourceKey: string;
}
export interface StoredDetail {
  run: PendingRun;
  status: "ok" | "no_data" | "failed";
  detail: RunDetail | null;
  expiresAt: string | null;
}
export interface DetailStore {
  /** Runs whose splits are missing, out of date or expired, newest first. null = migration 0007 is not applied. */
  pending(nowMs: number): Promise<PendingRun[] | null>;
  save(d: StoredDetail, nowMs: number): Promise<void>;
}

/** Thrown by `read` when nothing else should be asked now (rate limit, rejected credentials). */
export class StopReading extends Error {}

export interface DetailSync {
  store: DetailStore;
  /** null = the source has no usable recording of this run. */
  read: (externalId: string) => Promise<RunStreams | null>;
  now: () => number;
  /** Retention of the source in ms; null = none. */
  retentionMs?: number | null;
}

/** Number of runs brought up to date. Never throws. */
export async function syncRunDetails({ store, read, now, retentionMs = null }: DetailSync): Promise<number> {
  let saved = 0;
  try {
    const started = now();
    const pending = (await store.pending(started)) ?? [];
    let failures = 0;
    for (const run of pending.slice(0, DETAIL_BATCH)) {
      if (now() - started > DETAIL_BUDGET_MS || failures >= MAX_FAILURES) break;
      const save = (status: StoredDetail["status"], detail: RunDetail | null) =>
        store.save({ run, status, detail, expiresAt: retentionMs === null ? null : new Date(now() + retentionMs).toISOString() }, now());
      try {
        const streams = await read(run.externalId);
        const detail = streams && analyzeRun(streams);
        await save(detail ? "ok" : "no_data", detail);
        saved++;
      } catch (e) {
        if (e instanceof StopReading) break;
        failures++;
        await save("failed", null);
      }
    }
  } catch {
    // Storage problem: the next sync tries again.
  }
  return saved;
}

/** Numbers of a provider stream; anything else is unknown. null when there is no such stream. */
export function numbers(v: unknown): (number | null)[] | null {
  return Array.isArray(v) ? v.map((x) => (typeof x === "number" && Number.isFinite(x) ? x : null)) : null;
}

/**
 * Running cadence arrives as strides of ONE leg per minute (about 85). Steps per minute are
 * double: with the step length of the same file they give back the speed.
 */
export const stepsPerMinute = (v: (number | null)[] | null) => v?.map((x) => (x === null ? null : x * 2)) ?? null;

type Row = Record<string, unknown>;
const key = (r: Row) => [r.distance_m, r.moving_time_sec, r.elapsed_time_sec].map((v) => (v == null ? "-" : Math.round(Number(v)))).join("|");

/** Every query is scoped to the user id, whatever client is used. */
export class SupabaseDetailStore implements DetailStore {
  constructor(
    private readonly sb: SupabaseClient,
    private readonly userId: string,
    private readonly provenance: "intervals" | "strava",
  ) {}

  async pending(nowMs: number): Promise<PendingRun[] | null> {
    // Kept no longer than the source allows, also when a run is not read again.
    if (this.provenance === "strava") await this.sb.from("activity_splits").delete().eq("user_id", this.userId).lte("expires_at", new Date(nowMs).toISOString());
    const kept = await this.sb.from("activity_splits").select("activity_id,status,version,source_key,fetched_at,expires_at").eq("user_id", this.userId).limit(2000);
    if (kept.error) return null;
    const runs = await this.sb
      .from("activities")
      .select("id,external_id,start_local,distance_m,moving_time_sec,elapsed_time_sec,deleted_at")
      .eq("user_id", this.userId)
      .eq("provenance", this.provenance)
      .eq("sport", "run")
      .limit(1000);
    if (runs.error) return null;
    const have = new Map((kept.data as Row[]).map((r) => [String(r.activity_id), r]));
    const current = (r: Row) => {
      const h = have.get(String(r.id));
      if (!h || h.source_key !== key(r) || Number(h.version) !== SPLITS_VERSION) return false;
      if (h.status === "failed") return nowMs - Date.parse(String(h.fetched_at)) < RETRY_MS;
      return h.expires_at == null || Date.parse(String(h.expires_at)) > nowMs;
    };
    // The Intervals.icu copy of a run has its own splits: do not spend Strava's quota on it.
    const paired = this.provenance === "strava" ? new Set((await new SupabaseTwins(this.sb, this.userId).pairs()).flatMap(([s, other]) => (other ? [String(s.id)] : []))) : null;
    return (runs.data as Row[])
      .filter((r) => !paired?.has(String(r.id)))
      .filter((r) => r.deleted_at == null && r.distance_m != null && !current(r))
      .sort((a, b) => String(b.start_local).localeCompare(String(a.start_local)))
      .map((r) => ({ id: String(r.id), externalId: String(r.external_id), sourceKey: key(r) }));
  }

  async save(d: StoredDetail, nowMs: number) {
    const { error } = await this.sb.from("activity_splits").upsert(
      {
        activity_id: d.run.id, user_id: this.userId, status: d.status, version: SPLITS_VERSION, source_key: d.run.sourceKey,
        detail: d.detail, fetched_at: new Date(nowMs).toISOString(), expires_at: d.expiresAt,
      },
      { onConflict: "activity_id" },
    );
    // Never the database text: it may quote the row.
    if (error) throw new Error("splits: storage");
  }
}
