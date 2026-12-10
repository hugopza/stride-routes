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

export type AddActivityResult =
  | { status: "saved"; activity: Activity }
  | { status: "duplicate"; duplicateOf: Activity };

export type NewCheckIn = Omit<CheckIn, "id" | "createdAt">;

/**
 * Single data API used by the UI. Implemented by the local demo store and by
 * Supabase (RLS-protected). Components never talk to storage directly.
 */
export interface StrideRepository {
  readonly mode: "demo" | "supabase";

  /** Locally known signed-in user id (no network). null = signed out. */
  currentUserId(): Promise<string | null>;

  getProfile(): Promise<Profile | null>;
  saveProfile(profile: Profile): Promise<void>;

  getRace(): Promise<Race | null>;
  saveRace(race: Race): Promise<void>;

  getAvailability(): Promise<Availability>;
  saveAvailability(availability: Availability): Promise<void>;

  getPreferences(): Promise<Preferences>;
  savePreferences(preferences: Preferences): Promise<void>;

  listActivities(): Promise<Activity[]>;
  addActivity(input: NewActivityInput, opts?: { allowDuplicate?: boolean }): Promise<AddActivityResult>;
  deleteActivity(id: string): Promise<void>;

  listCheckins(): Promise<CheckIn[]>;
  addCheckin(checkin: NewCheckIn): Promise<CheckIn>;
  updateCheckin(id: string, patch: Partial<NewCheckIn>): Promise<void>;

  listPlanVersions(): Promise<PlanVersion[]>;
  getActivePlan(): Promise<PlanVersion | null>;
  savePlanVersion(items: PlanItem[], reason: string): Promise<PlanVersion>;
  /**
   * Undo the active version's change as a NEW version: past days (< today)
   * and completed sessions are preserved; only today/future revert.
   */
  undoLastPlanVersion(today: string): Promise<PlanVersion | null>;
  setPlanItemStatus(itemId: string, status: PlanItemStatus): Promise<void>;

  listPredictions(): Promise<PredictionSnapshot[]>;
  addPrediction(snapshot: PredictionSnapshot): Promise<void>;

  /** ISO datetime of last successful sync with the source of truth (null = never). */
  getLastSync(): Promise<string | null>;

  exportAll(): Promise<ExportBundle>;
  /** Removes data held on this device (demo store or private caches). */
  deleteAllLocal(): Promise<void>;
}
