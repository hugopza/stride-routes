import type { SupabaseClient } from "@supabase/supabase-js";
import { isMissingTable } from "../supabase/errors";
import type { IntervalsActivityRow } from "./map";

export interface SyncState {
  lastSyncedAt: string | null;
  /** The key was rejected on the last attempt. */
  needsKey: boolean;
  skippedStrava: number;
}

export interface StoredRef {
  id: string;
  externalId: string;
}

/**
 * Persistence with the signed-in user's own session: RLS applies, no
 * service-role key involved. Every query is also scoped to the user id.
 */
export interface IntervalsStore {
  getState(): Promise<SyncState | null>;
  saveState(patch: Partial<SyncState>): Promise<void>;
  /** Already imported activities starting on or after a local date. */
  listImported(fromDate: string): Promise<StoredRef[]>;
  upsert(rows: IntervalsActivityRow[]): Promise<void>;
  remove(ids: string[]): Promise<void>;
}

/** Database errors may quote row contents: never propagate their text. */
export class IntervalsStoreError extends Error {
  constructor() {
    super("intervals: storage");
  }
}

/** A person's own key, as ciphertext. Their session, RLS and their user id in every query. */
export interface KeyStore {
  /** null = none. undefined = the database has no place for it yet (migration 0011). */
  read(): Promise<string | null | undefined>;
  save(encrypted: string): Promise<void>;
  remove(): Promise<void>;
}

export class SupabaseKeyStore implements KeyStore {
  constructor(
    private readonly sb: SupabaseClient,
    private readonly userId: string,
  ) {}

  async read() {
    const { data, error } = await this.sb.from("intervals_connections").select("key_encrypted").eq("user_id", this.userId).maybeSingle();
    if (error && isMissingTable(error)) return undefined;
    if (error) throw new IntervalsStoreError();
    return (data as { key_encrypted: string } | null)?.key_encrypted ?? null;
  }
  async save(encrypted: string) {
    const { error } = await this.sb.from("intervals_connections").upsert({ user_id: this.userId, key_encrypted: encrypted }, { onConflict: "user_id" });
    if (error) throw new IntervalsStoreError();
  }
  async remove() {
    const { error } = await this.sb.from("intervals_connections").delete().eq("user_id", this.userId);
    if (error) throw new IntervalsStoreError();
  }
}

type Row = Record<string, unknown>;
const CHUNK = 100;

export class SupabaseIntervalsStore implements IntervalsStore {
  constructor(
    private readonly sb: SupabaseClient,
    private readonly userId: string,
  ) {}

  private ok<T>(res: { data: T; error: unknown }): T {
    if (res.error) throw new IntervalsStoreError();
    return res.data;
  }

  async getState(): Promise<SyncState | null> {
    const r = this.ok(
      await this.sb.from("activity_sync_state").select("last_synced_at,needs_key,skipped_strava").eq("user_id", this.userId).eq("provider", "intervals").maybeSingle(),
    ) as Row | null;
    return r && { lastSyncedAt: r.last_synced_at == null ? null : String(r.last_synced_at), needsKey: r.needs_key === true, skippedStrava: Number(r.skipped_strava) };
  }

  async saveState(p: Partial<SyncState>) {
    const row: Row = { user_id: this.userId, provider: "intervals" };
    if (p.lastSyncedAt !== undefined) row.last_synced_at = p.lastSyncedAt;
    if (p.needsKey !== undefined) row.needs_key = p.needsKey;
    if (p.skippedStrava !== undefined) row.skipped_strava = p.skippedStrava;
    this.ok(await this.sb.from("activity_sync_state").upsert(row, { onConflict: "user_id,provider" }));
  }

  async listImported(fromDate: string): Promise<StoredRef[]> {
    const rows = this.ok(
      await this.sb.from("activities").select("id,external_id").eq("user_id", this.userId).eq("provenance", "intervals").gte("start_local", `${fromDate}T00:00`).limit(1000),
    ) as Row[];
    return rows.map((r) => ({ id: String(r.id), externalId: String(r.external_id) }));
  }

  async upsert(rows: IntervalsActivityRow[]) {
    for (let i = 0; i < rows.length; i += CHUNK) {
      this.ok(await this.sb.from("activities").upsert(rows.slice(i, i + CHUNK), { onConflict: "user_id,provenance,external_id" }));
    }
  }

  async remove(ids: string[]) {
    for (let i = 0; i < ids.length; i += CHUNK) {
      this.ok(await this.sb.from("activities").delete().eq("user_id", this.userId).eq("provenance", "intervals").in("id", ids.slice(i, i + CHUNK)));
    }
  }
}
