import type { AddActivityResult, NewCheckIn, StrideRepository } from "./types";
import { STORAGE_PREFIX, type KeyValueStore } from "./storage";
import { DEMO_USER_ID, seedDemo, type DemoDB } from "../demo/seed";
import { activeVersion, carryStatuses, planRedo, planUndo, type HistoryMove } from "../plan-history";
import { findDuplicate } from "../duplicates";
import { ENGINE_VERSION } from "../engine";
import { dateInTz } from "../time";
import type {
  Activity,
  Availability,
  CheckIn,
  EffortPatch,
  ExportBundle,
  NewActivityInput,
  NewPlanVersion,
  PlanItemStatus,
  PlanVersion,
  Preferences,
  PredictionSnapshot,
  Profile,
  Race,
} from "../types";

export const DEMO_KEY = `${STORAGE_PREFIX}demo:v1`;
/** Bumped when the stored shape changes (2 = @stride/core plan versions and snapshots). */
export const DEMO_SCHEMA = 2;
const MAX_LOCAL_VERSIONS = 30;

function uid(prefix: string) {
  const rand =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}_${rand}`;
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/** Local-only repository (localStorage). Seeds a synthetic runner on first use. */
export class DemoRepository implements StrideRepository {
  readonly mode = "demo" as const;

  async currentUserId(): Promise<string | null> {
    return DEMO_USER_ID;
  }

  constructor(
    private readonly store: KeyValueStore,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private read(): DemoDB {
    const raw = this.store.get(DEMO_KEY);
    if (raw) {
      try {
        const db = JSON.parse(raw) as DemoDB;
        if (db.schema === DEMO_SCHEMA) return db;
      } catch {
        /* fall through to reseed */
      }
    }
    const db = seedDemo(dateInTz(this.now()), this.now().toISOString());
    this.store.set(DEMO_KEY, JSON.stringify(db));
    return db;
  }

  private write(mutate: (db: DemoDB) => void): DemoDB {
    const db = this.read();
    mutate(db);
    db.lastWriteAt = this.now().toISOString();
    this.store.set(DEMO_KEY, JSON.stringify(db));
    return db;
  }

  async getProfile(): Promise<Profile | null> {
    return clone(this.read().profile);
  }
  async saveProfile(profile: Profile) {
    this.write((db) => void (db.profile = { ...profile, updatedAt: this.now().toISOString() }));
  }

  async getRace(): Promise<Race | null> {
    return clone(this.read().race);
  }
  async saveRace(race: Race) {
    this.write((db) => void (db.race = race));
  }

  async getAvailability(): Promise<Availability> {
    return clone(this.read().availability);
  }
  async saveAvailability(availability: Availability) {
    this.write((db) => void (db.availability = availability));
  }

  async getPreferences(): Promise<Preferences> {
    return clone(this.read().preferences);
  }
  async savePreferences(preferences: Preferences) {
    this.write((db) => void (db.preferences = preferences));
  }

  async listActivities(): Promise<Activity[]> {
    return clone(this.read().activities)
      .map((a) => ({ ...a, stoppedEarly: a.stoppedEarly === true }))
      .sort((a, b) => b.startLocal.localeCompare(a.startLocal));
  }

  async addActivity(input: NewActivityInput, opts?: { allowDuplicate?: boolean }): Promise<AddActivityResult> {
    const db = this.read();
    const dup = findDuplicate(input, db.activities);
    if (dup && !opts?.allowDuplicate) return { status: "duplicate", duplicateOf: clone(dup) };
    const activity: Activity = {
      id: uid("act"),
      provenance: "manual",
      externalId: null,
      startLocal: input.startLocal,
      distanceM: input.distanceM,
      movingTimeSec: input.movingTimeSec,
      elapsedTimeSec: null,
      avgHr: input.avgHr,
      rpeMin: input.rpeMin,
      rpeMax: input.rpeMax,
      notes: input.notes,
      sport: input.sport ?? "run",
      createdAt: this.now().toISOString(),
      maxHr: input.maxHr ?? null,
      effort: input.effort ?? null,
    };
    this.write((d) => void d.activities.push(activity));
    return { status: "saved", activity: clone(activity) };
  }

  async deleteActivity(id: string) {
    this.write((db) => void (db.activities = db.activities.filter((a) => a.id !== id)));
  }

  async setActivityEffort(id: string, patch: EffortPatch) {
    this.write((db) => {
      const a = db.activities.find((x) => x.id === id);
      if (a) Object.assign(a, patch);
    });
  }

  async listCheckins(): Promise<CheckIn[]> {
    return clone(this.read().checkins);
  }
  async addCheckin(input: NewCheckIn): Promise<CheckIn> {
    const checkin: CheckIn = { ...input, id: uid("ci"), createdAt: this.now().toISOString() };
    this.write((db) => void db.checkins.push(checkin));
    return clone(checkin);
  }

  async updateCheckin(id: string, patch: Partial<NewCheckIn>) {
    this.write((db) => {
      const c = db.checkins.find((x) => x.id === id);
      if (c) Object.assign(c, patch);
    });
  }

  async listPlanVersions(): Promise<PlanVersion[]> {
    return clone(this.read().planVersions);
  }
  async getActivePlan(): Promise<PlanVersion | null> {
    const a = activeVersion(this.read().planVersions);
    return a ? clone(a) : null;
  }
  async savePlanVersion(input: NewPlanVersion): Promise<PlanVersion> {
    const db = this.read();
    const activeNow = activeVersion(db.planVersions);
    const v: PlanVersion = {
      id: input.core.id,
      version: db.planVersions.reduce((m, x) => Math.max(m, x.version), 0) + 1,
      createdAt: this.now().toISOString(),
      reason: input.reason,
      engineVersion: ENGINE_VERSION,
      revertedAt: null,
      basedOnId: activeNow?.id ?? null,
      items: clone(input.items),
      core: clone(input.core),
      source: input.source,
      safetyKey: input.safetyKey,
    };
    // Same core id twice (e.g. a retried save) must not duplicate history.
    if (db.planVersions.some((x) => x.id === v.id)) v.id = `${v.id}_${v.version}`;
    // The device keeps some weeks of versions: a whole preparation would not fit.
    this.write((d) => void (d.planVersions = [...d.planVersions, v].slice(-MAX_LOCAL_VERSIONS)));
    return clone(v);
  }
  private move(m: HistoryMove | null, mark: "undo" | "redo"): PlanVersion | null {
    if (!m) return null;
    const at = this.now().toISOString();
    this.write((d) => {
      const from = d.planVersions.find((x) => x.id === m.from.id);
      const to = d.planVersions.find((x) => x.id === m.to.id);
      if (!from || !to) return;
      if (mark === "undo") from.revertedAt = at; // kept as history, never deleted
      else to.revertedAt = null;
      to.items = carryStatuses(from.items, to.items);
    });
    return clone(activeVersion(this.read().planVersions));
  }
  async undoPlanVersion(today: string): Promise<PlanVersion | null> {
    return this.move(planUndo(this.read().planVersions, today), "undo");
  }
  async redoPlanVersion(today: string, safetyKey: string | null): Promise<PlanVersion | null> {
    return this.move(planRedo(this.read().planVersions, today, safetyKey), "redo");
  }
  async setPlanItemStatus(itemId: string, status: PlanItemStatus) {
    this.write((db) => {
      const active = activeVersion(db.planVersions);
      const item = active?.items.find((i) => i.id === itemId);
      if (item) item.status = status;
    });
  }

  async listPredictions(): Promise<PredictionSnapshot[]> {
    return clone(this.read().predictions);
  }
  async addPrediction(snapshot: PredictionSnapshot) {
    // Snapshots are immutable: append only.
    this.write((db) => void db.predictions.push(snapshot));
  }

  async getLastSync(): Promise<string | null> {
    return this.read().lastWriteAt;
  }

  async isSynthetic(): Promise<boolean> {
    return this.read().personal !== true;
  }

  async importAll(bundle: ExportBundle) {
    const at = this.now().toISOString();
    const b = clone(bundle);
    if (!b.profile) throw new Error("import: profile missing");
    const db: DemoDB = {
      schema: DEMO_SCHEMA,
      personal: !b.activities.some((a) => a.provenance === "demo"),
      seededAt: at,
      lastWriteAt: at,
      profile: b.profile,
      race: b.race,
      availability: b.availability,
      preferences: b.preferences,
      activities: b.activities,
      checkins: b.checkins,
      planVersions: b.planVersions,
      predictions: b.predictions,
    };
    // Write first (it may throw on quota), then drop leftovers of the previous runner (safety decisions…).
    this.store.set(DEMO_KEY, JSON.stringify(db));
    for (const k of this.store.keys()) if (k.startsWith(STORAGE_PREFIX) && k !== DEMO_KEY) this.store.remove(k);
  }

  async exportAll(): Promise<ExportBundle> {
    const db = this.read();
    return {
      exportedAt: this.now().toISOString(),
      schema: "stride-export-v1",
      mode: "demo",
      profile: db.profile,
      race: db.race,
      availability: db.availability,
      preferences: db.preferences,
      activities: db.activities,
      checkins: db.checkins,
      planVersions: db.planVersions,
      predictions: db.predictions,
    };
  }

  async deleteAllLocal() {
    for (const k of this.store.keys()) if (k.startsWith(STORAGE_PREFIX)) this.store.remove(k);
  }
}
