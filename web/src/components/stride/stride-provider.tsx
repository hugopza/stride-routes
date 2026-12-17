"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { getRepository, type StrideRepository } from "@/lib/repo";
import { browserStore } from "@/lib/repo/storage";
import { getBrowserSupabase } from "@/lib/supabase/client";
import { SessionUnavailableError } from "@/lib/supabase/session-error";
import { claimCache, isConnectivityError, isOnline, purgeCache, readCached, writeCached } from "@/lib/offline-cache";
import type {
  Activity,
  Availability,
  CheckIn,
  ISODate,
  PlanVersion,
  Preferences,
  PredictionSnapshot,
  Profile,
  Race,
} from "@/lib/types";
import { dateInTz, DEFAULT_TZ } from "@/lib/time";
import { computeEngineState, lastChange, rebuildPlan, refreshPlan, safetyKeyOf, snapshotIfChanged, type EngineState, type PlanUpdate } from "@/lib/engine";
import { computeLoad, evaluateRecovery, type RecoveryStatus, withoutPainSetAside } from "@stride/core";
import { toCoreCheckIns } from "@/lib/core-mapping";
import { applyProtection } from "@/lib/protection";
import { causeOf, proposalKey, readDecisions, splitByConsent, type SafetyCause, type SafetyDecision } from "@/lib/safety-consent";
import { withActualStatus } from "@/lib/day-activity";
import { SYNCED_IN_ENGINE, engineActivities, isSynced, planWithSyncedDone } from "@/lib/sync/synced-activities";
import { AUTO_SYNC_MS, type ActivitySync } from "@/lib/sync/activity-sync";
import { combineSyncs } from "@/lib/sync/combined-sync";
import { browserStravaSync } from "@/lib/strava/sync-client";
import { browserIntervalsSync } from "@/lib/intervals/sync-client";
import type { PlanDiff } from "@stride/core";

export interface StrideData {
  today: ISODate;
  profile: Profile | null;
  race: Race | null;
  availability: Availability;
  preferences: Preferences;
  activities: Activity[];
  checkins: CheckIn[];
  plan: PlanVersion | null;
  /** All plan versions (history is never deleted). */
  history: PlanVersion[];
  /** What the active version changed vs its parent (from today), when it was an automatic change made today. */
  autoChange: { reason: string; diff: PlanDiff } | null;
  predictions: PredictionSnapshot[];
  /**
   * @stride/core state for the plan the user agreed to: classification, load,
   * recovery (safety), fitness, prediction. Sporting advice still awaiting a
   * decision, or that the user chose not to follow, is not applied here;
   * protections (pain, illness, heat, alarm symptoms) always are.
   */
  engine: EngineState;
  /** Recovery status from ALL reported check-ins (used for discreet warnings). */
  reportedRecovery: RecoveryStatus;
  /** Pending advice (low feeling, tiredness, a plain cold), awaiting accept / keep. */
  proposal: SafetyProposal | null;
  /** The user's stored safety decisions (accept / keep / red-flag acknowledgement). */
  decisions: SafetyDecision[];
  /** Scope used to store decisions on this device. */
  decisionScope: string;
  lastSync: string | null;
  /** The fictional demo runner (false = the user's own data). */
  synthetic: boolean;
  /** The account has no plan yet: the first-time setup asks before one is made. */
  setup?: { daysAnswered: boolean } | null;
  /** True when shown from the per-user offline cache. */
  fromCache?: boolean;
}

export interface SafetyProposal {
  key: string;
  cause: SafetyCause;
  fingerprints: string[];
  update: PlanUpdate;
  /** Recovery evaluated with the reported content (reasons/advice for the card). */
  recovery: RecoveryStatus;
}

interface Ctx {
  repo: StrideRepository;
  data: StrideData | null;
  status: "loading" | "ready" | "error";
  error: string | null;
  reload: () => Promise<void>;
  /** Drop all in-memory private state and discard in-flight loads (logout / account switch). */
  resetSession: () => void;
}

const StrideContext = createContext<Ctx | null>(null);

function currentDate(tz: string | undefined): ISODate {
  return dateInTz(new Date(), tz ?? DEFAULT_TZ);
}

/** Inputs needed to (re)compute engine state for the current data. */
export function engineFor(d: Pick<StrideData, "today" | "profile" | "race" | "availability" | "preferences" | "activities" | "checkins"> & { plan?: PlanVersion | null }): EngineState {
  return computeEngineState({
    today: d.today,
    nowIso: new Date().toISOString(),
    timezone: d.profile?.timezone ?? DEFAULT_TZ,
    race: d.race,
    availability: d.availability,
    preferences: d.preferences,
    activities: engineActivities(d.activities),
    checkins: d.checkins,
    plan: d.plan?.core ?? null,
  });
}

/** Offline copy without the earlier plans and without Strava activities: their retention limit cannot be enforced on a device that stays offline. */
export function withoutSynced(d: StrideData): StrideData {
  const own = <T,>(list: T[], source: (x: T) => string) => list.filter((x) => source(x) !== "strava");
  const { engine } = d;
  const mine = own(engine.classified, (a) => a.source);
  const ownDates = new Set(mine.map((a) => a.localDate));
  const { runByDate, runStarts } = computeLoad(mine, engine.today);
  const load = { ...engine.load, runDates: engine.load.runDates.filter((x) => ownDates.has(x)), runByDate, runStarts };
  return {
    ...d,
    activities: own(d.activities, (a) => a.provenance),
    // Nothing can be changed without connection, and weeks of versions do not fit on the device.
    history: [],
    engine: {
      ...engine,
      classified: mine,
      load,
      predictionInput: engine.predictionInput && { ...engine.predictionInput, load, efforts: own(engine.predictionInput.efforts, (a) => a.source) },
      inputs: { ...engine.inputs, activities: own(engine.inputs.activities, (a) => a.provenance) },
    },
  };
}

/**
 * A copy read without connection: the protections are worked out again for today from its own
 * check-ins. It may be days old, or written by a version of the app that let them be set aside.
 */
export function protectedCopy(d: StrideData, today: ISODate): StrideData {
  const checkIns = withoutPainSetAside(toCoreCheckIns(splitByConsent(d.checkins, d.decisions ?? []).planCheckins), today);
  // Copies made before 0.4.0 and 0.5.0 have fewer fields.
  const old = d.engine.load;
  const load = { ...old, runDates: old.runDates ?? [], runByDate: old.runByDate ?? {}, bestWeeklyRunDistanceM: old.bestWeeklyRunDistanceM ?? old.peakWeeklyRunDistanceM };
  const recovery = evaluateRecovery(checkIns, today, undefined, { runDates: load.runDates, runStarts: load.runStarts });
  return {
    ...d,
    today,
    engine: { ...d.engine, load, checkIns, recovery, safetyKey: safetyKeyOf(recovery) },
    plan: applyProtection(d.plan, recovery, today),
    // Nothing can be answered from a copy.
    proposal: null,
  };
}

/** Intervals.icu, plus Strava for whoever connected it. */
const browserSync = combineSyncs([browserIntervalsSync, browserStravaSync]);

interface LoadOptions {
  /**
   * The synced history is out of date: show what there is, but do not let the
   * engine roll the plan, record missed sessions or store predictions from it.
   * Safety changes are still applied.
   */
  historyStale?: boolean;
  /** First import: rebuild the plan (undoable) so that the new history counts from today. */
  firstImport?: boolean;
}

/** Everything a screen needs, with the plan brought up to date. Exported for the season test, which lives day by day through it. */
export async function load(repo: StrideRepository, scope: string, { historyStale = false, firstImport = false }: LoadOptions = {}): Promise<StrideData> {
  const [profile, race, availability, preferences, activities, checkins, predictions, active] = await Promise.all([
    repo.getProfile(),
    repo.getRace(),
    repo.getAvailability(),
    repo.getPreferences(),
    repo.listActivities(),
    repo.listCheckins(),
    repo.listPredictions(),
    repo.getActivePlan(),
  ]);
  const today = currentDate(profile?.timezone);
  const nowIso = new Date().toISOString();
  const base = { today, profile, race, availability, preferences, activities, plan: active };
  const full = engineFor({ ...base, checkins });
  const decisions = readDecisions(browserStore(), scope);
  const redFlag = full.recovery.hold.active && full.recovery.hold.kind === "red_flag";

  // The user decides about sporting advice; protections are in both and wait for nobody.
  let engine = full;
  let proposalEngine: EngineState | null = null;
  const split = splitByConsent(checkins, decisions);
  if (!redFlag) {
    const agreed = engineFor({ ...base, checkins: split.planCheckins });
    const withPending = split.pending.length ? engineFor({ ...base, checkins: split.proposalCheckins }) : agreed;
    if (split.pending.length && withPending.safetyKey !== agreed.safetyKey) {
      engine = agreed;
      proposalEngine = withPending;
    } else {
      // Pending content without safety impact (e.g. a low mood that changes nothing) is used as is.
      engine = withPending;
    }
  }

  let plan = active;
  let history = await repo.listPlanVersions();
  // A new account: nothing is planned on answers nobody has given.
  const setup = repo.mode === "supabase" && !plan && history.length === 0 ? { daysAnswered: (await repo.availabilityAnswered?.()) ?? false } : null;
  // Rolling window, agreed safety changes, missed / extra sessions.
  const frozen = historyStale && plan != null && plan.safetyKey === engine.safetyKey;
  const importHistory = firstImport && SYNCED_IN_ENGINE && plan?.core != null && activities.some(isSynced);
  const known = planWithSyncedDone(plan, activities, today);
  const update = frozen || setup
    ? null
    : importHistory
      ? rebuildPlan(engine, known, history, nowIso, "Historial importat incorporat al pla")
      : refreshPlan(engine, known, history, nowIso);
  if (update) {
    plan = await repo.savePlanVersion(update.next);
    history = await repo.listPlanVersions();
  }

  let proposal: SafetyProposal | null = null;
  if (proposalEngine && plan) {
    const preview = refreshPlan(proposalEngine, planWithSyncedDone(plan, activities, today), history, nowIso);
    if (preview && preview.diff && preview.diff.changes.length > 0) {
      proposal = {
        key: proposalKey(split.pendingFingerprints),
        cause: causeOf(split.pending),
        fingerprints: split.pendingFingerprints,
        update: { ...preview, next: { ...preview.next, source: "user" } },
        recovery: proposalEngine.recovery,
      };
    }
  }

  // Immutable prediction snapshots: only on material change or periodically.
  let preds = predictions;
  const snap = historyStale || setup ? null : snapshotIfChanged(engine, predictions.at(-1), nowIso);
  if (snap) {
    await repo.addPrediction(snap);
    preds = [...predictions, snap];
  }

  // Whatever the stored version says, what a protection covers is shown paused.
  const shown = applyProtection(withActualStatus(plan, activities, today), engine.recovery, today);

  const diff = plan?.source === "auto" && plan.createdAt.slice(0, 10) === nowIso.slice(0, 10) ? lastChange(plan, history, today) : null;
  return {
    today,
    profile,
    race,
    availability,
    preferences,
    activities,
    checkins,
    plan: shown,
    history,
    autoChange: plan && diff && diff.changes.length > 0 ? { reason: plan.reason, diff } : null,
    predictions: preds,
    engine,
    reportedRecovery: full.recovery,
    proposal,
    decisions,
    decisionScope: scope,
    lastSync: await repo.getLastSync(),
    synthetic: await repo.isSynthetic(),
    setup,
  };
}

/** While a load has failed, how often it is tried again with the app open. */
const RETRY_MS = 15_000;

interface LoadQueue {
  gen: number;
  running: Promise<void>;
  /** Single follow-up load shared by every call made while `running` is in flight. */
  next: Promise<void> | null;
}

export function StrideProvider({ children, repository, activitySync }: { children: ReactNode; repository?: StrideRepository; activitySync?: ActivitySync }) {
  const repo = useMemo(() => repository ?? getRepository(), [repository]);
  const source = activitySync ?? (repo.mode === "supabase" ? browserSync : null);
  /** Last automatic sync attempt (ms) and whether an account is connected. */
  const autoSync = useRef({ attemptedAt: 0, connected: false });
  const [data, setData] = useState<StrideData | null>(null);
  const [status, setStatus] = useState<Ctx["status"]>("loading");
  const [error, setError] = useState<string | null>(null);
  const [today, setToday] = useState<ISODate | null>(null);
  // Incremented on logout/account change: results of older loads are discarded.
  const generation = useRef(0);
  const queue = useRef<LoadQueue | null>(null);
  const reloadRef = useRef<() => Promise<void>>(async () => {});
  /** The last load failed for want of a connection: nothing shown is up to date. */
  const [waiting, setWaiting] = useState(false);
  /** Account whose data is on screen. */
  const shownFor = useRef<string | null>(null);

  const loadNow = useCallback(async () => {
    const gen = generation.current;
    const store = browserStore();
    let userId: string | null = null;
    try {
      userId = await repo.currentUserId();
      if (repo.mode === "supabase" && !userId) throw new Error("not-authenticated");
      const scope = userId ?? repo.mode;
      // Before anything is read or shown: what another account left on this device goes.
      if (repo.mode === "supabase" && userId) {
        try {
          claimCache(store, userId);
        } catch {
          /* storage unavailable: nothing is kept on this device */
        }
      }

      // Bring synced activities up to date BEFORE computing the plan.
      const options: LoadOptions = {};
      const connection = source ? await source.state().catch(() => null) : null;
      autoSync.current.connected = connection != null;
      const last = connection?.lastSyncedAt ?? null;
      if (source && connection && (connection.due ?? (last == null || Date.now() - Date.parse(last) >= AUTO_SYNC_MS))) {
        // Since an earlier day: yesterday's session may exist without us knowing.
        options.historyStale = connection.active && (last == null || dateInTz(new Date(last)) < dateInTz(new Date()));
        if (Date.now() - autoSync.current.attemptedAt >= AUTO_SYNC_MS) {
          autoSync.current.attemptedAt = Date.now();
          let preview: StrideData;
          try {
            preview = await load(repo, scope, options);
          } catch (e) {
            autoSync.current.attemptedAt = 0; // nothing was synced: the next load may try
            throw e;
          }
          if (gen !== generation.current) return;
          setData(preview);
          shownFor.current = userId;
          setStatus("ready");
          setError(null);
          if (await source.run()) {
            options.historyStale = false;
            options.firstImport = last == null;
          }
          if (gen !== generation.current) return;
        }
      }

      const d = await load(repo, scope, options);
      if (gen !== generation.current) return; // session changed meanwhile
      setData(d);
      shownFor.current = userId;
      setStatus("ready");
      setError(null);
      setWaiting(false);
      if (repo.mode === "supabase" && userId) writeCached(store, "snapshot", userId, JSON.stringify(withoutSynced(d)));
    } catch (e) {
      if (gen !== generation.current) return;
      // Offline fallback: only on connectivity failure, only this user's own cache.
      const unavailable = e instanceof SessionUnavailableError;
      if (unavailable) userId = e.userId;
      const waits = repo.mode === "supabase" && (unavailable || (userId != null && isConnectivityError(e, isOnline())));
      setWaiting(waits);
      if (waits && userId) {
        // What this account already has on screen is newer than its copy.
        if (shownFor.current === userId) {
          setStatus("ready");
          return;
        }
        const raw = readCached(store, "snapshot", userId);
        if (raw) {
          try {
            const cached = JSON.parse(raw) as StrideData;
            setData({ ...protectedCopy(cached, currentDate(cached.profile?.timezone)), fromCache: true });
            setStatus("ready");
            setError(null);
            return;
          } catch {
            /* corrupted cache: fall through */
          }
        }
      }
      setData(null);
      shownFor.current = null;
      setError(e instanceof Error ? e.message : String(e));
      setStatus("error");
    }
  }, [repo, source]);

  /**
   * One load at a time: a load may save a plan version, and two at once collide
   * in the database. Calls made while one runs share a single follow-up load,
   * so every caller still sees data read after its call. A new session never
   * waits for the previous one.
   */
  const reload = useCallback((): Promise<void> => {
    const gen = generation.current;
    const q = queue.current;
    if (!q || q.gen !== gen) {
      const entry: LoadQueue = { gen, running: Promise.resolve(), next: null };
      queue.current = entry;
      entry.running = loadNow().finally(() => {
        if (queue.current === entry && !entry.next) queue.current = null;
      });
      return entry.running;
    }
    q.next ??= q.running.then(() => {
      if (queue.current === q) queue.current = null;
      return gen === generation.current ? reloadRef.current() : undefined;
    });
    return q.next;
  }, [loadNow]);
  useEffect(() => {
    reloadRef.current = reload;
  }, [reload]);

  const resetSession = useCallback(() => {
    generation.current++;
    queue.current = null;
    shownFor.current = null;
    setWaiting(false);
    setData(null);
    setError(null);
    setStatus("loading");
  }, []);

  useEffect(() => {
    // Initial load from the local/remote store (external system → state).
    void reload();
  }, [reload]);

  // Auth transitions (incl. other tabs): reset private state, purge caches on account change.
  useEffect(() => {
    if (repo.mode !== "supabase") return;
    const sb = getBrowserSupabase();
    if (!sb) return;
    let lastUser: string | null | undefined;
    const { data: sub } = sb.auth.onAuthStateChange((event, session) => {
      const uid = session?.user.id ?? null;
      // Without a session but not signed out: it could not be renewed yet (`loadNow` decides).
      if (!uid && event !== "SIGNED_OUT") return;
      if (event === "SIGNED_OUT" || (lastUser !== undefined && uid !== lastUser)) {
        resetSession();
        purgeCache(browserStore());
        if (uid) {
          void reload();
        } else {
          setStatus("error");
          setError("not-authenticated");
        }
      } else if (lastUser === undefined && uid !== shownFor.current) {
        // First session seen, with nothing of this account on screen but perhaps its copy.
        void reload();
      }
      lastUser = uid;
    });
    return () => sub.subscription.unsubscribe();
  }, [repo, reload, resetSession]);

  // Nothing is lost by a missing connection: try again when it, or the app, is back.
  useEffect(() => {
    if (!waiting) return;
    const retry = () => {
      if (document.visibilityState === "visible") void reload();
    };
    const id = setInterval(retry, RETRY_MS);
    window.addEventListener("online", retry);
    document.addEventListener("visibilitychange", retry);
    return () => {
      clearInterval(id);
      window.removeEventListener("online", retry);
      document.removeEventListener("visibilitychange", retry);
    };
  }, [waiting, reload]);

  // "Today" follows the clock (profile timezone): midnight rollover and app resume.
  const lastToday = useRef<ISODate | null>(null);
  useEffect(() => {
    const tick = () => {
      const now = currentDate(data?.profile?.timezone);
      const prev = lastToday.current;
      lastToday.current = now;
      setToday(now);
      if (prev && prev !== now) void reload();
    };
    tick();
    const id = setInterval(tick, 60_000);
    const onVis = () => {
      if (document.visibilityState !== "visible") return;
      tick();
      const { connected, attemptedAt } = autoSync.current;
      if (connected && Date.now() - attemptedAt >= AUTO_SYNC_MS) void reload();
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [data?.profile?.timezone, reload]);

  const effective = useMemo(() => (data && today ? { ...data, today } : data), [data, today]);
  const value = useMemo(
    () => ({ repo, data: effective, status, error, reload, resetSession }),
    [repo, effective, status, error, reload, resetSession],
  );
  return <StrideContext.Provider value={value}>{children}</StrideContext.Provider>;
}

export function useStride(): Ctx {
  const ctx = useContext(StrideContext);
  if (!ctx) throw new Error("useStride must be used inside <StrideProvider>");
  return ctx;
}
