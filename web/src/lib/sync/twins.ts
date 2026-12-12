/**
 * The same workout can arrive from Intervals.icu and from Strava. Both rows are kept, only one is
 * shown (see `hideSyncedDuplicates`), and what the runner added lives on the Intervals.icu one: it
 * has no retention limit, so nothing depends on Strava staying connected.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Activity } from "../types";
import { sameRecording } from "./synced-activities";

export interface Twins {
  /**
   * Move effort marks and check-ins to the row that stays, in whatever order the two arrived.
   * `leaving`: ids of Intervals.icu rows about to be removed; their marks go to the Strava copy.
   * `onlyStrava`: Strava rows without a copy elsewhere.
   */
  handOver(leaving?: readonly string[]): Promise<{ onlyStrava: number }>;
}

type Row = Record<string, unknown>;
const MARKS = ["declared_effort", "rpe_min", "rpe_max"] as const;
const num = (v: unknown) => (v == null ? null : Number(v));
const local = (v: unknown) => String(v).replace(" ", "T").slice(0, 16);
const recording = (r: Row) =>
  ({ startLocal: local(r.start_local), sport: r.sport, distanceM: num(r.distance_m), movingTimeSec: num(r.moving_time_sec), elapsedTimeSec: num(r.elapsed_time_sec) }) as Activity;

/** [Strava row, its Intervals.icu copy or null]. Each copy is used once. */
export function pairTwins(strava: Row[], others: Row[]): [Row, Row | null][] {
  const free = new Set(others);
  return strava.map((s) => {
    const twin = [...free].find((o) => sameRecording(recording(s), recording(o))) ?? null;
    if (twin) free.delete(twin);
    return [s, twin];
  });
}

/** Every query is scoped to the user id, whatever client is used. */
export class SupabaseTwins implements Twins {
  constructor(
    private readonly sb: SupabaseClient,
    private readonly userId: string,
  ) {}

  private async read(provenance: string, from = "0001-01-01"): Promise<Row[]> {
    // "*": stopped_early does not exist before migration 0006.
    const { data, error } = await this.sb.from("activities").select("*").eq("user_id", this.userId).eq("provenance", provenance).gte("start_local", `${from}T00:00`).limit(1000);
    // Never the database text: it may quote the row.
    if (error) throw new Error("twins: storage");
    return data as Row[];
  }

  async pairs() {
    const strava = await this.read("strava");
    if (!strava.length) return [];
    const first = strava.map((r) => local(r.start_local)).sort()[0];
    return pairTwins(strava, await this.read("intervals", first.slice(0, 10)));
  }

  async handOver(leaving: readonly string[] = []) {
    const pairs = await this.pairs();
    for (const [strava, other] of pairs) {
      if (!other) continue;
      if (leaving.includes(String(other.id))) await this.move(other, strava);
      else await this.move(strava, other);
    }
    return { onlyStrava: pairs.filter(([, other]) => !other).length };
  }

  private async move(from: Row, to: Row) {
    const give: Row = {};
    const clear: Row = {};
    for (const k of MARKS) {
      if (from[k] == null) continue;
      if (to[k] == null) give[k] = from[k];
      clear[k] = null;
    }
    // A workout the runner deleted stays deleted in both.
    if (from.deleted_at != null && to.deleted_at == null) give.deleted_at = from.deleted_at;
    if (to.deleted_at != null && from.deleted_at == null) clear.deleted_at = to.deleted_at;
    if (from.stopped_early === true) {
      if (to.stopped_early !== true) give.stopped_early = true;
      clear.stopped_early = false;
    }
    const table = (name: string) => this.sb.from(name);
    const ok = ({ error }: { error: unknown }) => {
      if (error) throw new Error("twins: storage");
    };
    const linked = await table("manual_checkins").select("id").eq("user_id", this.userId).eq("activity_id", from.id).limit(50);
    ok(linked);
    if ((linked.data as Row[]).length) ok(await table("manual_checkins").update({ activity_id: to.id }).eq("user_id", this.userId).eq("activity_id", from.id));
    // Given first, cleared afterwards: a failure in between loses nothing.
    if (Object.keys(give).length) ok(await table("activities").update(give).eq("user_id", this.userId).eq("id", to.id));
    if (Object.keys(clear).length) ok(await table("activities").update(clear).eq("user_id", this.userId).eq("id", from.id));
  }
}
