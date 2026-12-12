import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { StravaError, type ConnectedAthlete, type LockedTokenStore, type StravaTokens, type TokenCipher } from "@stride/strava";
import type { StravaActivityRow } from "./map";

export interface StoredState {
  hash: string;
  issuedAtMs: number;
  expiresAtMs: number;
  includePrivate: boolean;
}

export interface StravaConnection {
  id: string;
  /** "error" = the user must reconnect. */
  status: "pending" | "active" | "revoked" | "error";
  athleteId: string | null;
  scopes: string[];
  lastSyncedAt: string | null;
  createdAt: string;
}

/** Backend persistence. Every method is scoped to one user id. */
export interface StravaStore extends LockedTokenStore {
  saveState(userId: string, state: StoredState): Promise<void>;
  readState(userId: string): Promise<StoredState | null>;
  /** Atomically delete the state if it matches. True only for the first caller. */
  consumeState(userId: string, hash: string): Promise<boolean>;
  getConnection(userId: string): Promise<StravaConnection | null>;
  saveConnection(userId: string, athlete: ConnectedAthlete): Promise<void>;
  readRefreshToken(userId: string): Promise<string | null>;
  markNeedsReauth(userId: string): Promise<void>;
  /** False when that connection no longer exists (disconnected meanwhile). */
  markSynced(userId: string, connectionId: string, atIso: string): Promise<boolean>;
  deleteConnection(userId: string): Promise<void>;
  upsertActivities(rows: StravaActivityRow[]): Promise<void>;
  /** Delete synced rows; with `fetchedBefore`, only those not refreshed since. */
  deleteActivities(userId: string, opts?: { fetchedBefore?: string; expiredAt?: string }): Promise<void>;
  /** Delete plan versions and predictions computed since `sinceIso` (they may derive from synced data). */
  deleteDerived(userId: string, sinceIso: string): Promise<void>;
}

export class StravaStoreError extends Error {
  constructor(readonly code: "storage" | "busy") {
    super(code === "busy" ? "Strava connection is busy" : "Strava storage failed");
  }
}

const LOCK_MS = 60_000;
const LOCK_TRIES = 10;

type Row = Record<string, unknown>;

export class SupabaseStravaStore implements StravaStore {
  constructor(
    private readonly sb: SupabaseClient,
    private readonly cipher: TokenCipher,
    private readonly wait: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  ) {}

  /** Database errors may quote row contents: never propagate their text. */
  private ok<T>(res: { data: T; error: unknown }): T {
    if (res.error) throw new StravaStoreError("storage");
    return res.data;
  }

  private connections() {
    return this.sb.from("source_connections");
  }

  async saveState(userId: string, s: StoredState) {
    this.ok(
      await this.sb.from("strava_oauth_states").upsert({
        user_id: userId,
        state_hash: s.hash,
        issued_at: new Date(s.issuedAtMs).toISOString(),
        expires_at: new Date(s.expiresAtMs).toISOString(),
        include_private: s.includePrivate,
      }),
    );
  }

  async readState(userId: string): Promise<StoredState | null> {
    const r = this.ok(await this.sb.from("strava_oauth_states").select("*").eq("user_id", userId).maybeSingle()) as Row | null;
    if (!r) return null;
    return {
      hash: String(r.state_hash),
      issuedAtMs: Date.parse(String(r.issued_at)),
      expiresAtMs: Date.parse(String(r.expires_at)),
      includePrivate: r.include_private === true,
    };
  }

  async consumeState(userId: string, hash: string): Promise<boolean> {
    const rows = this.ok(await this.sb.from("strava_oauth_states").delete().eq("user_id", userId).eq("state_hash", hash).select("user_id")) as Row[];
    return rows.length === 1;
  }

  async getConnection(userId: string): Promise<StravaConnection | null> {
    const r = this.ok(
      await this.connections().select("id,status,external_athlete_id,scopes,last_synced_at,created_at").eq("user_id", userId).eq("provider", "strava").maybeSingle(),
    ) as Row | null;
    if (!r) return null;
    return {
      id: String(r.id),
      status: r.status as StravaConnection["status"],
      athleteId: r.external_athlete_id == null ? null : String(r.external_athlete_id),
      scopes: (r.scopes as string[]) ?? [],
      lastSyncedAt: r.last_synced_at == null ? null : String(r.last_synced_at),
      createdAt: String(r.created_at),
    };
  }

  private tokenRow(userId: string, t: StravaTokens): Row {
    return {
      access_token_encrypted: this.cipher.encryptToken(t.accessToken, userId, "access"),
      refresh_token_encrypted: this.cipher.encryptToken(t.refreshToken, userId, "refresh"),
      token_expires_at: new Date(t.expiresAt * 1000).toISOString(),
      key_version: 1,
      status: "active",
    };
  }

  async saveConnection(userId: string, a: ConnectedAthlete) {
    this.ok(
      await this.connections().upsert(
        {
          user_id: userId,
          provider: "strava",
          external_athlete_id: a.athleteId,
          scopes: [...a.scopes],
          ...this.tokenRow(userId, a),
          // Takes over from any refresh still running with the previous tokens.
          refresh_lock_id: null,
          refresh_lock_until: null,
          last_synced_at: null,
        },
        { onConflict: "user_id,provider" },
      ),
    );
  }

  async readRefreshToken(userId: string): Promise<string | null> {
    const r = this.ok(await this.connections().select("refresh_token_encrypted").eq("user_id", userId).eq("provider", "strava").maybeSingle()) as Row | null;
    if (!r?.refresh_token_encrypted) return null;
    return this.cipher.decryptToken(String(r.refresh_token_encrypted), userId, "refresh");
  }

  async markNeedsReauth(userId: string) {
    this.ok(await this.connections().update({ status: "error" }).eq("user_id", userId).eq("provider", "strava"));
  }

  async markSynced(userId: string, connectionId: string, atIso: string): Promise<boolean> {
    const rows = this.ok(await this.connections().update({ last_synced_at: atIso }).eq("user_id", userId).eq("id", connectionId).select("id")) as Row[];
    return rows.length === 1;
  }

  async deleteConnection(userId: string) {
    this.ok(await this.connections().delete().eq("user_id", userId).eq("provider", "strava"));
  }

  async upsertActivities(rows: StravaActivityRow[]) {
    if (rows.length) this.ok(await this.sb.from("activities").upsert(rows, { onConflict: "user_id,provenance,external_id" }));
  }

  async deleteActivities(userId: string, opts: { fetchedBefore?: string; expiredAt?: string } = {}) {
    let q = this.sb.from("activities").delete().eq("user_id", userId).eq("provenance", "strava");
    if (opts.fetchedBefore) q = q.or(`fetched_at.is.null,fetched_at.lt.${opts.fetchedBefore}`);
    if (opts.expiredAt) q = q.lte("expires_at", opts.expiredAt);
    this.ok(await q);
  }

  async deleteDerived(userId: string, sinceIso: string) {
    for (const table of ["prediction_snapshots", "fitness_snapshots", "plan_versions"]) {
      this.ok(await this.sb.from(table).delete().eq("user_id", userId).gte("created_at", sinceIso));
    }
  }

  /**
   * Cross-worker lease taken with one conditional UPDATE. Refresh requests time
   * out well before the lease ends, and writes require still holding it.
   */
  async withLockedTokens(userId: string, run: Parameters<LockedTokenStore["withLockedTokens"]>[1]): Promise<StravaTokens> {
    const lockId = randomUUID();
    let row: Row | undefined;
    for (let i = 0; i < LOCK_TRIES && !row; i++) {
      if (i > 0) await this.wait(300);
      const now = Date.now();
      row = (
        this.ok(
          await this.connections()
            .update({ refresh_lock_id: lockId, refresh_lock_until: new Date(now + LOCK_MS).toISOString() })
            .eq("user_id", userId)
            .eq("provider", "strava")
            .or(`refresh_lock_until.is.null,refresh_lock_until.lt.${new Date(now).toISOString()}`)
            .select("access_token_encrypted,refresh_token_encrypted,token_expires_at"),
        ) as Row[]
      )[0];
    }
    if (!row) throw new StravaStoreError("busy");

    const held = (patch: Row) => this.connections().update(patch).eq("user_id", userId).eq("refresh_lock_id", lockId).select("id");
    try {
      const current: StravaTokens = {
        accessToken: this.cipher.decryptToken(String(row.access_token_encrypted ?? ""), userId, "access"),
        refreshToken: this.cipher.decryptToken(String(row.refresh_token_encrypted ?? ""), userId, "refresh"),
        expiresAt: Math.floor(Date.parse(String(row.token_expires_at)) / 1000),
      };
      return await run(current, async (next) => {
        const saved = this.ok(await held(this.tokenRow(userId, next))) as Row[];
        if (saved.length !== 1) throw new StravaStoreError("storage");
      });
    } catch (e) {
      if (e instanceof StravaError && (e.code === "reauthorization_required" || e.code === "invalid_ciphertext")) {
        await held({ status: "error" });
        throw new StravaError("reauthorization_required");
      }
      throw e;
    } finally {
      // Best effort: an unreleased lease expires by itself.
      await held({ refresh_lock_id: null, refresh_lock_until: null });
    }
  }
}
