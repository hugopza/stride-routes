import { isAuthRetryableFetchError } from "@supabase/supabase-js";
import { SessionUnavailableError } from "../supabase/session-error";
import { storedUserId } from "../supabase/session-cookies";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { AddActivityResult, MergeResult, NewCheckIn, StrideRepository } from "./types";
import { mergeBundle } from "./merge-bundle";
import { STORAGE_PREFIX, type KeyValueStore } from "./storage";
import { findDuplicate } from "../duplicates";
import { activeVersion, carryStatuses, planRedo, planUndo, type HistoryMove } from "../plan-history";
import { isConnectivityError, isOnline, readCached, writeCached } from "../offline-cache";
import { ENGINE_VERSION } from "../engine";
import { SYNCED_IN_ENGINE, hideSyncedDuplicates, isSynced } from "../sync/synced-activities";
import { demoAvailability, demoPreferences } from "../demo/seed";
import { SPLITS_VERSION, type PlanVersion as CorePlanVersion, type PredictionSnapshot as CorePredictionSnapshot, type RunDetail } from "@stride/core";
import type {
  Activity,
  Availability,
  CheckIn,
  EffortPatch,
  ExportBundle,
  NewActivityInput,
  NewPlanVersion,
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
    maxHr: num(r.max_hr),
    effort: (str(r.declared_effort) as Activity["effort"]) ?? null,
    // Column of migration 0006: absent until it is applied, and then the option is not offered.
    ...("stopped_early" in r ? { stoppedEarly: r.stopped_early === true } : {}),
  };
}

function toPlanItem(r: Row): PlanItem {
  return {
    // The engine's stable key (core item id) is the identity the UI and engine use.
    id: String(r.client_key ?? r.id),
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
    kind: (str(r.kind) as PlanItem["kind"]) ?? undefined,
    blockedBySafety: Boolean(r.blocked_by_safety),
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
    painDetails: (r.pain_details as CheckIn["painDetails"]) ?? null,
    symptoms: (r.symptoms as CheckIn["symptoms"]) ?? [],
    illness: (r.illness as CheckIn["illness"]) ?? [],
    heat: Boolean(r.heat),
    symptomFree: Boolean(r.symptom_free),
    medicalClearance: Boolean(r.medical_clearance),
    walkingPainFree: Boolean(r.walking_pain_free),
    painFreeRun: Boolean(r.pain_free_run),
  };
}

/** Safety columns of manual_checkins (migration 0002). Only keys present in `c` are written. */
function checkinSafetyRow(c: Partial<NewCheckIn>): Row {
  const row: Row = {};
  if (c.painDetails !== undefined) row.pain_details = c.painDetails;
  if (c.symptoms !== undefined) row.symptoms = c.symptoms;
  if (c.illness !== undefined) row.illness = c.illness;
  if (c.heat !== undefined) row.heat = c.heat;
  if (c.symptomFree !== undefined) row.symptom_free = c.symptomFree;
  if (c.medicalClearance !== undefined) row.medical_clearance = c.medicalClearance;
  if (c.walkingPainFree !== undefined) row.walking_pain_free = c.walkingPainFree;
  if (c.painFreeRun !== undefined) row.pain_free_run = c.painFreeRun;
  return row;
}

function toPrediction(r: Row): PredictionSnapshot {
  return {
    id: String(r.id),
    createdAt: String(r.created_at),
    distanceM: Number(r.distance_m),
    status: (r.status as PredictionSnapshot["status"]) ?? "ok",
    estimateSec: num(r.estimate_sec),
    lowSec: num(r.low_sec),
    highSec: num(r.high_sec),
    confidence: r.confidence as PredictionSnapshot["confidence"],
    basis: String(r.basis),
    engineVersion: String(r.engine_version),
    inputHash: str(r.inputs_hash),
    core: (r.core as CorePredictionSnapshot | null) ?? null,
  };
}

/** Plan versions whose sessions are read together: about 45 sessions each at most. */
const VERSIONS_PER_READ = 20;
const SESSION_WAIT_MS = 4000;
/** The most rows one answer holds. */
const ROWS_PER_READ = 1000;

/**
 * Supabase-backed repository. All queries run with the user's session and are
 * isolated by RLS. The last active plan is cached on-device (private cache,
 * cleared on logout) so planning works offline.
 */
export class SupabaseRepository implements StrideRepository {
  readonly mode = "supabase" as const;

  /**
   * The signed-in account. An expired session is renewed first; when that cannot be done now, the
   * session is still there and this throws `SessionUnavailableError`. null = really signed out.
   */
  async currentUserId(): Promise<string | null> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    // auth-js insists for up to 30 seconds: the runner sees the saved plan meanwhile.
    const late = new Promise<null>((r) => (timer = setTimeout(() => r(null), SESSION_WAIT_MS)));
    const id = await Promise.race([this.sb.auth.getSession().then(({ data }) => data.session?.user.id ?? null), late]);
    clearTimeout(timer);
    if (id) return id;
    // A refused session has been deleted by now; one that is still stored only waits.
    const stored = await storedUserId(this.sb);
    if (stored) throw new SessionUnavailableError(stored);
    return null;
  }

  constructor(
    private readonly sb: SupabaseClient,
    private readonly cache: KeyValueStore,
  ) {}

  private async uid(): Promise<string> {
    const { data, error } = await this.sb.auth.getUser();
    if (error && (isAuthRetryableFetchError(error) || error.status === 429)) throw new SessionUnavailableError(await storedUserId(this.sb));
    if (error || !data.user) throw new Error("not-authenticated");
    return data.user.id;
  }

  private check<T>(res: { data: T; error: { message: string } | null }): T {
    if (res.error) throw new Error(res.error.message);
    return res.data;
  }

  private async markSynced() {
    const uid = await this.currentUserId();
    if (uid) writeCached(this.cache, "lastSync", uid, new Date().toISOString());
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
  async availabilityAnswered(): Promise<boolean> {
    return (this.check(await this.sb.from("availability").select("weekday").limit(1)) as Row[]).length > 0;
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

  async listActivities(limit = 500): Promise<Activity[]> {
    const rows = this.check(
      await this.sb.from("activities").select("*").order("start_local", { ascending: false }).limit(limit),
    ) as Row[];
    await this.markSynced();
    // Synced rows past their retention deadline are not shown; the sync renews or deletes them.
    const now = Date.now();
    const live = rows.filter((r) => r.expires_at == null || Date.parse(String(r.expires_at)) > now);
    const details = await this.runDetails(now);
    // Deleted copies are read only to hide the same workout from another source.
    const deleted = live.filter((r) => r.deleted_at != null).map(toActivity);
    const all = live.filter((r) => r.deleted_at == null).map(toActivity).map((a) => (details.has(a.id) ? { ...a, detail: details.get(a.id) } : a));
    if (!all.some(isSynced)) return all;
    const linked = this.check(await this.sb.from("manual_checkins").select("activity_id").not("activity_id", "is", null)) as Row[];
    return hideSyncedDuplicates(all, new Set(linked.map((c) => String(c.activity_id))), deleted);
  }
  /** Splits by activity id. An extra: without migration 0007, or if it cannot be read, the app goes on without them. */
  private async runDetails(now: number): Promise<Map<string, RunDetail>> {
    const res = await this.sb.from("activity_splits").select("activity_id,version,detail,expires_at").eq("status", "ok").limit(500);
    if (res.error) return new Map();
    return new Map(
      (res.data as Row[])
        .filter((r) => Number(r.version) === SPLITS_VERSION && (r.expires_at == null || Date.parse(String(r.expires_at)) > now))
        .map((r) => [String(r.activity_id), r.detail as RunDetail]),
    );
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
          max_hr: input.maxHr ?? null,
          declared_effort: input.effort ?? null,
        })
        .select("*")
        .single(),
    ) as Row;
    return { status: "saved", activity: toActivity(row) };
  }
  async deleteActivity(id: string) {
    // A synced activity is only hidden: the next sync would bring a deleted row back.
    this.check(await this.sb.from("activities").update({ deleted_at: new Date().toISOString() }).eq("id", id).neq("provenance", "manual"));
    this.check(await this.sb.from("activities").delete().eq("id", id).eq("provenance", "manual"));
  }

  async setActivityEffort(id: string, patch: EffortPatch) {
    const row: Row = { declared_effort: patch.effort };
    if (patch.stoppedEarly !== undefined) row.stopped_early = patch.stoppedEarly;
    this.check(await this.sb.from("activities").update(row).eq("id", id));
  }

  /** All of them: an alarm symptom or a pain without its answer still counts, however old it is. Oldest first, so one written meanwhile does not move the pages. */
  async listCheckins(): Promise<CheckIn[]> {
    const rows: Row[] = [];
    for (let page: Row[] | null = null; page === null || page.length === ROWS_PER_READ; ) {
      page = this.check(await this.sb.from("manual_checkins").select("*").order("date").order("id").range(rows.length, rows.length + ROWS_PER_READ - 1)) as Row[];
      rows.push(...page);
    }
    return rows.reverse().map(toCheckin);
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
          ...checkinSafetyRow(c),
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
    Object.assign(row, checkinSafetyRow(patch));
    this.check(await this.sb.from("manual_checkins").update(row).eq("id", id));
  }

  private async versionsWithItems(rows: Row[]): Promise<PlanVersion[]> {
    if (!rows.length) return [];
    // In groups: one answer holds 1000 rows at most, and a whole preparation has more sessions than that.
    const ids = rows.map((r) => r.id as string);
    const groups = Array.from({ length: Math.ceil(ids.length / VERSIONS_PER_READ) }, (_, k) => ids.slice(k * VERSIONS_PER_READ, (k + 1) * VERSIONS_PER_READ));
    const items = (await Promise.all(groups.map(async (g) => this.check(await this.sb.from("plan_items").select("*").in("plan_version_id", g).order("date")) as Row[]))).flat();
    return rows.map((r) => ({
      id: String(r.id),
      version: Number(r.version),
      createdAt: String(r.created_at),
      reason: String(r.reason),
      engineVersion: String(r.engine_version),
      revertedAt: str(r.reverted_at),
      basedOnId: str(r.parent_version_id),
      items: items.filter((i) => i.plan_version_id === r.id).map(toPlanItem),
      core: (r.core as CorePlanVersion | null) ?? null,
      source: (r.source as PlanVersion["source"]) ?? "auto",
      safetyKey: str(r.safety_key),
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
      const uid = await this.currentUserId();
      if (uid) writeCached(this.cache, "plan", uid, JSON.stringify(plan));
      await this.markSynced();
      return plan;
    } catch (e) {
      // Offline only, and only the plan cached for the locally signed-in user.
      if (isConnectivityError(e, isOnline())) {
        const cached = readCached(this.cache, "plan", await this.currentUserId());
        if (cached) return JSON.parse(cached) as PlanVersion | null;
      }
      throw e;
    }
  }

  /**
   * Insert a version (inactive) with its items, then activate it. If the item
   * insert fails the new version is deleted and the previous one stays active.
   * Not a DB transaction yet (TODO: move to an RPC with row locking).
   */
  private async insertVersion(input: NewPlanVersion, parentId: string | null): Promise<string> {
    const { items, reason } = input;
    const user_id = await this.uid();
    const last = this.check(
      await this.sb.from("plan_versions").select("version").order("version", { ascending: false }).limit(1),
    ) as Row[];
    const v = this.check(
      await this.sb
        .from("plan_versions")
        .insert({
          user_id,
          version: (Number(last[0]?.version) || 0) + 1,
          reason,
          engine_version: ENGINE_VERSION,
          parent_version_id: parentId,
          status: "superseded",
          core_id: input.core.id,
          core: input.core,
          source: input.source,
          safety_key: input.safetyKey,
          rules_version: input.core.rulesVersion,
        })
        .select("id")
        .single(),
    ) as Row;
    const vid = String(v.id);
    const ins = await this.sb.from("plan_items").insert(
      items.map((i) => ({
        user_id,
        plan_version_id: vid,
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
        kind: i.kind ?? null,
        blocked_by_safety: i.blockedBySafety === true,
      })),
    );
    if (ins.error) {
      await this.sb.from("plan_versions").delete().eq("id", vid);
      throw new Error(ins.error.message);
    }
    return vid;
  }

  private async activate(newId: string, previous: { id: string; status: "superseded" | "reverted" } | null) {
    if (previous) {
      this.check(
        await this.sb
          .from("plan_versions")
          .update(previous.status === "reverted" ? { status: "reverted", reverted_at: new Date().toISOString() } : { status: "superseded" })
          .eq("id", previous.id),
      );
    }
    this.check(await this.sb.from("plan_versions").update({ status: "active" }).eq("id", newId));
  }

  async savePlanVersion(input: NewPlanVersion): Promise<PlanVersion> {
    const active = this.check(await this.sb.from("plan_versions").select("id").eq("status", "active").limit(1)) as Row[];
    const prevId = (active[0]?.id as string | undefined) ?? null;
    const vid = await this.insertVersion(input, prevId);
    await this.activate(vid, prevId ? { id: prevId, status: "superseded" } : null);
    const plan = await this.getActivePlan();
    if (!plan) throw new Error("plan-save-failed");
    return plan;
  }

  /** Move the current pointer (core undo/redo). Not a DB transaction yet (TODO: RPC with row locking). */
  private async move(m: HistoryMove | null, mark: "undo" | "redo"): Promise<PlanVersion | null> {
    if (!m) return null;
    if (mark === "undo") {
      this.check(await this.sb.from("plan_versions").update({ status: "reverted", reverted_at: new Date().toISOString() }).eq("id", m.from.id));
      this.check(await this.sb.from("plan_versions").update({ status: "active" }).eq("id", m.to.id));
    } else {
      this.check(await this.sb.from("plan_versions").update({ status: "superseded" }).eq("id", m.from.id));
      this.check(await this.sb.from("plan_versions").update({ status: "active", reverted_at: null }).eq("id", m.to.id));
    }
    // User statuses are tracking data: carry them to the version that becomes current.
    const carried = carryStatuses(m.from.items, m.to.items).filter((i, k) => i.status !== m.to.items[k]?.status);
    for (const status of ["done", "missed"] as const) {
      const keys = carried.filter((i) => i.status === status).map((i) => i.id);
      if (keys.length) this.check(await this.sb.from("plan_items").update({ status }).eq("plan_version_id", m.to.id).in("client_key", keys));
    }
    return this.getActivePlan();
  }

  async undoPlanVersion(today: string): Promise<PlanVersion | null> {
    return this.move(planUndo(await this.listPlanVersions(), today), "undo");
  }

  async redoPlanVersion(today: string, safetyKey: string | null): Promise<PlanVersion | null> {
    return this.move(planRedo(await this.listPlanVersions(), today, safetyKey), "redo");
  }

  async setPlanItemStatus(itemId: string, status: PlanItemStatus) {
    const active = activeVersion(await this.listPlanVersions());
    if (!active) return;
    this.check(await this.sb.from("plan_items").update({ status }).eq("plan_version_id", active.id).eq("client_key", itemId));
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
        status: s.status,
        estimate_sec: s.estimateSec,
        low_sec: s.lowSec,
        high_sec: s.highSec,
        confidence: s.confidence,
        basis: s.basis,
        engine_version: s.engineVersion,
        inputs_hash: s.inputHash,
        core: s.core,
        reason: s.core?.reason ?? null,
        rules_version: s.core?.rulesVersion ?? null,
      }),
    );
  }

  async getLastSync(): Promise<string | null> {
    return readCached(this.cache, "lastSync", await this.currentUserId());
  }

  async isSynthetic(): Promise<boolean> {
    return false;
  }

  async exportAll(): Promise<ExportBundle> {
    // Strava API rows are excluded until their export is verified against the API
    // terms. While a Strava account is connected, plans and predictions may derive
    // from them: excluded too (the plan is rebuilt on import).
    const [profile, race, availability, preferences, activities, checkins, planVersions, predictions, kept] = await Promise.all([
      this.getProfile(),
      this.getRace(),
      this.getAvailability(),
      this.getPreferences(),
      this.listActivities(1000),
      this.listCheckins(),
      this.listPlanVersions(),
      this.listPredictions(),
      this.sb.from("kept_routes").select("name,profile,purpose,distance_m,ascent_m,geometry,created_at").limit(1000),
    ]);
    const { data: connection, error } = await this.sb.from("source_connections").select("id").eq("provider", "strava").limit(1);
    const derived = SYNCED_IN_ENGINE && (!!error || !!connection?.length || activities.some((a) => a.provenance === "strava"));
    return {
      exportedAt: new Date().toISOString(),
      schema: "stride-export-v1",
      mode: "supabase",
      profile,
      race,
      availability,
      preferences,
      // Splits are read again from the source.
      activities: activities.filter((a) => a.provenance !== "strava").map((a) => ({ ...a, detail: undefined })),
      checkins,
      planVersions: derived ? [] : planVersions,
      predictions: derived ? [] : predictions,
      keptRoutes: (kept.data as Row[] | null) ?? [],
    };
  }

  async mergeAll(bundle: ExportBundle): Promise<MergeResult> {
    return mergeBundle(this.sb, await this.uid(), bundle);
  }

  async deleteAllLocal() {
    for (const k of this.cache.keys()) if (k.startsWith(STORAGE_PREFIX)) this.cache.remove(k);
  }
}
