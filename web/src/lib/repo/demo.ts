import type { AddActivityResult, NewCheckIn, StrideRepository } from "./types";
import { STORAGE_PREFIX, type KeyValueStore } from "./storage";
import { DEMO_USER_ID, seedDemo, type DemoDB } from "../demo/seed";
import { composeUndo } from "../plan-history";
import { findDuplicate } from "../duplicates";
import { ENGINE_VERSION } from "../engine";
import { dateInTz } from "../time";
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
} from "../types";

export const DEMO_KEY = `${STORAGE_PREFIX}demo:v1`;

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
        if (db.schema === 1) return db;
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
    return clone(this.read().activities).sort((a, b) => b.startLocal.localeCompare(a.startLocal));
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
    };
    this.write((d) => void d.activities.push(activity));
    return { status: "saved", activity: clone(activity) };
  }

  async deleteActivity(id: string) {
    this.write((db) => void (db.activities = db.activities.filter((a) => a.id !== id)));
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
    const versions = this.read().planVersions.filter((v) => v.revertedAt == null);
    return versions.length ? clone(versions[versions.length - 1]) : null;
  }
  async savePlanVersion(items: PlanItem[], reason: string): Promise<PlanVersion> {
    const db = this.read();
    const activeNow = db.planVersions.filter((x) => x.revertedAt == null).at(-1);
    const v: PlanVersion = {
      id: uid("plan"),
      version: db.planVersions.length + 1,
      createdAt: this.now().toISOString(),
      reason,
      engineVersion: ENGINE_VERSION,
      revertedAt: null,
      basedOnId: activeNow?.id ?? null,
      items: clone(items),
    };
    this.write((d) => void d.planVersions.push(v));
    return clone(v);
  }
  async undoLastPlanVersion(today: string): Promise<PlanVersion | null> {
    const db = this.read();
    const current = db.planVersions.filter((v) => v.revertedAt == null).at(-1);
    const target = current?.basedOnId ? db.planVersions.find((v) => v.id === current.basedOnId) : undefined;
    if (!current || !target) return null; // nothing to undo (initial plan)
    const undoVersion: PlanVersion = {
      id: uid("plan"),
      version: db.planVersions.length + 1,
      createdAt: this.now().toISOString(),
      reason: `Desfer: ${current.reason}`,
      engineVersion: ENGINE_VERSION,
      revertedAt: null,
      // Next undo continues from where the restored version came from.
      basedOnId: target.basedOnId ?? null,
      items: composeUndo(current.items, target.items, today),
    };
    this.write((d) => {
      const v = d.planVersions.find((x) => x.id === current.id);
      if (v) v.revertedAt = this.now().toISOString(); // kept as history, never deleted
      d.planVersions.push(undoVersion);
    });
    return clone(undoVersion);
  }
  async setPlanItemStatus(itemId: string, status: PlanItemStatus) {
    this.write((db) => {
      const active = db.planVersions.filter((v) => v.revertedAt == null).at(-1);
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
