import type { SupabaseClient } from "@supabase/supabase-js";
import type { AddActivityResult, NewCheckIn, StrideRepository } from "./types";
import { STORAGE_PREFIX, type KeyValueStore } from "./storage";
import { findDuplicate } from "../duplicates";
import { ENGINE_VERSION } from "../engine";
import { demoAvailability, demoPreferences } from "../demo/seed";
import type {
  Activity,
  Availability,
  CheckIn,
  ExportBundle,
  NewActivityInput,
  PlanItem,
  PlanItemStatus,
  PlanVersion,
  Preferences,
  PredictionSnapshot,
  Profile,
  Race,
  Weekday,
} from "../types";

/* Row shapes (subset of columns we read). */
type Row = Record<string, unknown>;
const num = (v: unknown): number | null => (v == null ? null : Number(v));
const str = (v: unknown): string | null => (v == null ? null : String(v));
const local16 = (v: unknown) => String(v).replace(" ", "T").slice(0, 16);

export const CACHE_PLAN_KEY = `${STORAGE_PREFIX}cache:plan`;
export const CACHE_SYNC_KEY = `${STORAGE_PREFIX}cache:lastSync`;

function toActivity(r: Row): Activity {
  return {
    id: String(r.id),
    provenance: r.provenance as Activity["provenance"],
    externalId: str(r.external_id),
    startLocal: local16(r.start_local),
    distanceM: num(r.distance_m),
    movingTimeSec: num(r.moving_time_sec),
    elapsedTimeSec: num(r.elapsed_time_sec),
    avgHr: num(r.avg_hr),
    rpeMin: num(r.rpe_min),
    rpeMax: num(r.rpe_max),
    notes: str(r.notes),
    sport: r.sport as Activity["sport"],
    createdAt: String(r.created_at),
  };
}

function toPlanItem(r: Row): PlanItem {
  return {
    id: String(r.id),
    date: String(r.date),
    type: r.type as PlanItem["type"],
    title: String(r.title),
    targetDistanceM: num(r.target_distance_m),
    targetDurationSec: num(r.target_duration_sec),
    paceMinSecPerKm: num(r.pace_min_sec_per_km),
    paceMaxSecPerKm: num(r.pace_max_sec_per_km),
    description: String(r.description ?? ""),
    reason: String(r.reason ?? ""),
    phase: r.phase as PlanItem["phase"],
    status: r.status as PlanItem["status"],
    key: Boolean(r.is_key),
  };
}

function toCheckin(r: Row): CheckIn {
  return {
    id: String(r.id),
    date: String(r.date),
    kind: r.kind as CheckIn["kind"],
    feeling: num(r.feeling) as CheckIn["feeling"],
    reasons: (r.reasons as CheckIn["reasons"]) ?? [],
    pain: Boolean(r.pain),
    painNote: str(r.pain_note),
    rpe: num(r.rpe),
    activityId: str(r.activity_id),
    createdAt: String(r.created_at),
  };
}

function toPrediction(r: Row): PredictionSnapshot {
  return {
    id: String(r.id),
    createdAt: String(r.created_at),
    distanceM: Number(r.distance_m),
    estimateSec: Number(r.estimate_sec),
    lowSec: Number(r.low_sec),
    highSec: Number(r.high_sec),
    confidence: r.confidence as PredictionSnapshot["confidence"],
    basis: String(r.basis),
    engineVersion: String(r.engine_version),
  };
}

/**
 * Supabase-backed repository. All queries run with the user's session and are
 * isolated by RLS. The last active plan is cached on-device (private cache,
 * cleared on logout) so planning works offline.
 */
export class SupabaseRepository implements StrideRepository {
  readonly mode = "supabase" as const;

  constructor(
    private readonly sb: SupabaseClient,
    private readonly cache: KeyValueStore,
  ) {}

  private async uid(): Promise<string> {
    const { data, error } = await this.sb.auth.getUser();
    if (error || !data.user) throw new Error("not-authenticated");
    return data.user.id;
  }

  private check<T>(res: { data: T; error: { message: string } | null }): T {
    if (res.error) throw new Error(res.error.message);
    return res.data;
  }

  private markSynced() {
    this.cache.set(CACHE_SYNC_KEY, new Date().toISOString());
  }

  async getProfile(): Promise<Profile | null> {
    const r = this.check(await this.sb.from("profiles").select("*").maybeSingle()) as Row | null;
    if (!r) return null;
    return {
      id: String(r.user_id),
      displayName: String(r.display_name ?? ""),
      timezone: String(r.timezone),
      locale: r.locale as Profile["locale"],
      birthYear: num(r.birth_year),
      maxHr: num(r.max_hr),
      restingHr: num(r.resting_hr),
      units: "metric",
      updatedAt: String(r.updated_at),
    };
  }
  async saveProfile(p: Profile) {
    const user_id = await this.uid();
    this.check(
      await this.sb.from("profiles").upsert({
        user_id,
        display_name: p.displayName,
        timezone: p.timezone,
        locale: p.locale,
        birth_year: p.birthYear,
        max_hr: p.maxHr,
        resting_hr: p.restingHr,
      }),
    );
  }

  async getRace(): Promise<Race | null> {
    const r = this.check(await this.sb.from("races").select("*").eq("is_primary", true).maybeSingle()) as Row | null;
    if (!r) return null;
    return {
      id: String(r.id),
      name: String(r.name),
      startLocal: local16(r.start_local),
      timezone: String(r.timezone),
      distanceM: Number(r.distance_m),
      goalTimeSec: num(r.goal_time_sec),
      notes: str(r.notes),
      isPrimary: true,
    };
  }
  async saveRace(race: Race) {
    const user_id = await this.uid();
    const isUuid = /^[0-9a-f-]{36}$/i.test(race.id);
    this.check(
      await this.sb.from("races").upsert({
        ...(isUuid ? { id: race.id } : {}),
        user_id,
        name: race.name,
        start_local: race.startLocal,
        timezone: race.timezone,
        distance_m: race.distanceM,
        goal_time_sec: race.goalTimeSec,
        notes: race.notes,
        is_primary: true,
      }),
    );
  }

  async getAvailability(): Promise<Availability> {
    const rows = this.check(await this.sb.from("availability").select("*").order("weekday")) as Row[];
    if (!rows.length) return demoAvailability().map((d) => ({ ...d, available: true, gym: false }));
    return rows.map((r) => ({
      weekday: Number(r.weekday) as Weekday,
      available: Boolean(r.available),
      maxMinutes: num(r.max_minutes),
      gym: Boolean(r.gym),
    }));
  }
  async saveAvailability(a: Availability) {
    const user_id = await this.uid();
    this.check(
      await this.sb.from("availability").upsert(
        a.map((d) => ({ user_id, weekday: d.weekday, available: d.available, max_minutes: d.maxMinutes, gym: d.gym })),
        { onConflict: "user_id,weekday" },
      ),
    );
  }

  async getPreferences(): Promise<Preferences> {
    const r = this.check(await this.sb.from("preferences").select("*").maybeSingle()) as Row | null;
    if (!r) return demoPreferences();
    return {
      longRunWeekday: Number(r.long_run_weekday) as Weekday,
      runDaysPerWeek: Number(r.run_days_per_week),
      gymSessionsPerWeek: Number(r.gym_sessions_per_week),
      theme: r.theme as Preferences["theme"],
    };
  }
  async savePreferences(p: Preferences) {
    const user_id = await this.uid();
    this.check(
      await this.sb.from("preferences").upsert({
        user_id,
        long_run_weekday: p.longRunWeekday,
        run_days_per_week: p.runDaysPerWeek,
        gym_sessions_per_week: p.gymSessionsPerWeek,
        theme: p.theme,
      }),
    );
  }

  async listActivities(): Promise<Activity[]> {
    const rows = this.check(
      await this.sb.from("activities").select("*").is("deleted_at", null).order("start_local", { ascending: false }).limit(500),
    ) as Row[];
    this.markSynced();
    return rows.map(toActivity);
  }
  async addActivity(input: NewActivityInput, opts?: { allowDuplicate?: boolean }): Promise<AddActivityResult> {
    const dup = findDuplicate(input, await this.listActivities());
    if (dup && !opts?.allowDuplicate) return { status: "duplicate", duplicateOf: dup };
    const user_id = await this.uid();
    const row = this.check(
      await this.sb
        .from("activities")
        .insert({
          user_id,
          provenance: "manual",
          sport: input.sport ?? "run",
          start_local: input.startLocal,
          distance_m: input.distanceM,
          moving_time_sec: input.movingTimeSec,
          avg_hr: input.avgHr,
          rpe_min: input.rpeMin,
          rpe_max: input.rpeMax,
          notes: input.notes,
        })
        .select("*")
        .single(),
    ) as Row;
    return { status: "saved", activity: toActivity(row) };
  }
  async deleteActivity(id: string) {
    this.check(await this.sb.from("activities").delete().eq("id", id));
  }

  async listCheckins(): Promise<CheckIn[]> {
    const rows = this.check(await this.sb.from("manual_checkins").select("*").order("date", { ascending: false }).limit(200)) as Row[];
    return rows.map(toCheckin);
  }
  async addCheckin(c: NewCheckIn): Promise<CheckIn> {
    const user_id = await this.uid();
    const row = this.check(
      await this.sb
        .from("manual_checkins")
        .insert({
          user_id,
          date: c.date,
          kind: c.kind,
          feeling: c.feeling,
          reasons: c.reasons,
          pain: c.pain,
          pain_note: c.painNote,
          rpe: c.rpe,
          activity_id: c.activityId,
        })
        .select("*")
        .single(),
    ) as Row;
    return toCheckin(row);
  }

  async updateCheckin(id: string, patch: Partial<NewCheckIn>) {
    const row: Row = {};
    if (patch.feeling !== undefined) row.feeling = patch.feeling;
    if (patch.reasons !== undefined) row.reasons = patch.reasons;
    if (patch.pain !== undefined) row.pain = patch.pain;
    if (patch.painNote !== undefined) row.pain_note = patch.painNote;
    if (patch.rpe !== undefined) row.rpe = patch.rpe;
    this.check(await this.sb.from("manual_checkins").update(row).eq("id", id));
  }

  private async versionsWithItems(rows: Row[]): Promise<PlanVersion[]> {
    if (!rows.length) return [];
    const items = this.check(
      await this.sb.from("plan_items").select("*").in("plan_version_id", rows.map((r) => r.id as string)).order("date"),
    ) as Row[];
    return rows.map((r) => ({
      id: String(r.id),
      version: Number(r.version),
      createdAt: String(r.created_at),
      reason: String(r.reason),
      engineVersion: String(r.engine_version),
      revertedAt: str(r.reverted_at),
      items: items.filter((i) => i.plan_version_id === r.id).map(toPlanItem),
    }));
  }

  async listPlanVersions(): Promise<PlanVersion[]> {
    const rows = this.check(await this.sb.from("plan_versions").select("*").order("version")) as Row[];
    return this.versionsWithItems(rows);
  }

  async getActivePlan(): Promise<PlanVersion | null> {
    try {
      const rows = this.check(
        await this.sb.from("plan_versions").select("*").eq("status", "active").order("version", { ascending: false }).limit(1),
      ) as Row[];
      const [plan = null] = await this.versionsWithItems(rows);
      this.cache.set(CACHE_PLAN_KEY, JSON.stringify(plan));
      this.markSynced();
      return plan;
    } catch (e) {
      const cached = this.cache.get(CACHE_PLAN_KEY);
      if (cached) return JSON.parse(cached) as PlanVersion | null;
      throw e;
    }
  }

  async savePlanVersion(items: PlanItem[], reason: string): Promise<PlanVersion> {
    const user_id = await this.uid();
    const last = this.check(
      await this.sb.from("plan_versions").select("id,version").order("version", { ascending: false }).limit(1),
    ) as Row[];
    const active = this.check(await this.sb.from("plan_versions").select("id").eq("status", "active")) as Row[];
    const v = this.check(
      await this.sb
        .from("plan_versions")
        .insert({
          user_id,
          version: (Number(last[0]?.version) || 0) + 1,
          reason,
          engine_version: ENGINE_VERSION,
          parent_version_id: (active[0]?.id as string | undefined) ?? null,
          status: "active",
        })
        .select("*")
        .single(),
    ) as Row;
    if (active.length) {
      this.check(await this.sb.from("plan_versions").update({ status: "superseded" }).in("id", active.map((a) => a.id as string)));
    }
    this.check(
      await this.sb.from("plan_items").insert(
        items.map((i) => ({
          user_id,
          plan_version_id: v.id,
          client_key: i.id,
          date: i.date,
          type: i.type,
          title: i.title,
          target_distance_m: i.targetDistanceM,
          target_duration_sec: i.targetDurationSec,
          pace_min_sec_per_km: i.paceMinSecPerKm,
          pace_max_sec_per_km: i.paceMaxSecPerKm,
          description: i.description,
          reason: i.reason,
          phase: i.phase,
          status: i.status,
          is_key: i.key,
        })),
      ),
    );
    const plan = await this.getActivePlan();
    if (!plan) throw new Error("plan-save-failed");
    return plan;
  }

  async undoLastPlanVersion(): Promise<PlanVersion | null> {
    const rows = this.check(
      await this.sb.from("plan_versions").select("id,parent_version_id").eq("status", "active").limit(1),
    ) as Row[];
    const current = rows[0];
    if (!current?.parent_version_id) return null;
    this.check(
      await this.sb.from("plan_versions").update({ status: "reverted", reverted_at: new Date().toISOString() }).eq("id", current.id as string),
    );
    this.check(await this.sb.from("plan_versions").update({ status: "active" }).eq("id", current.parent_version_id as string));
    return this.getActivePlan();
  }

  async setPlanItemStatus(itemId: string, status: PlanItemStatus) {
    this.check(await this.sb.from("plan_items").update({ status }).eq("id", itemId));
  }

  async listPredictions(): Promise<PredictionSnapshot[]> {
    const rows = this.check(await this.sb.from("prediction_snapshots").select("*").order("created_at")) as Row[];
    return rows.map(toPrediction);
  }
  async addPrediction(s: PredictionSnapshot) {
    const user_id = await this.uid();
    this.check(
      await this.sb.from("prediction_snapshots").insert({
        user_id,
        distance_m: s.distanceM,
        estimate_sec: s.estimateSec,
        low_sec: s.lowSec,
        high_sec: s.highSec,
        confidence: s.confidence,
        basis: s.basis,
        engine_version: s.engineVersion,
      }),
    );
  }

  async getLastSync(): Promise<string | null> {
    return this.cache.get(CACHE_SYNC_KEY);
  }

  async exportAll(): Promise<ExportBundle> {
    // Only first-party data (manual + derived). Strava-sourced rows are
    // excluded until export of API data is verified against the API terms.
    const [profile, race, availability, preferences, activities, checkins, planVersions, predictions] = await Promise.all([
      this.getProfile(),
      this.getRace(),
      this.getAvailability(),
      this.getPreferences(),
      this.listActivities(),
      this.listCheckins(),
      this.listPlanVersions(),
      this.listPredictions(),
    ]);
    return {
      exportedAt: new Date().toISOString(),
      schema: "stride-export-v1",
      mode: "supabase",
      profile,
      race,
      availability,
      preferences,
      activities: activities.filter((a) => a.provenance !== "strava"),
      checkins,
      planVersions,
      predictions,
    };
  }

  async deleteAllLocal() {
    for (const k of this.cache.keys()) if (k.startsWith(STORAGE_PREFIX)) this.cache.remove(k);
  }
}
