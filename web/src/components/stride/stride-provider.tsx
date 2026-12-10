"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { getRepository, type StrideRepository } from "@/lib/repo";
import { browserStore } from "@/lib/repo/storage";
import { getBrowserSupabase } from "@/lib/supabase/client";
import { isConnectivityError, isOnline, purgeCache, readCached, writeCached } from "@/lib/offline-cache";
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
import { computeEngineState, lastChange, refreshPlan, snapshotIfChanged, type EngineState, type PlanUpdate } from "@/lib/engine";
import type { RecoveryStatus } from "@stride/core";
import { causeOf, proposalKey, readDecisions, splitByConsent, type SafetyCause, type SafetyDecision } from "@/lib/safety-consent";
import { planRedo, planUndo } from "@/lib/plan-history";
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
  canUndo: boolean;
  canRedo: boolean;
  /** What the active version changed vs its parent (from today), when it was an automatic change made today. */
  autoChange: { reason: string; diff: PlanDiff } | null;
  predictions: PredictionSnapshot[];
  /**
   * @stride/core state for the plan the user agreed to: classification, load,
   * recovery (safety), fitness, prediction. Safety reports still awaiting a
   * decision, or that the user chose not to act on, are not applied here
   * (red flags always are).
   */
  engine: EngineState;
  /** Recovery status from ALL reported check-ins (used for discreet warnings). */
  reportedRecovery: RecoveryStatus;
  /** Pending safety proposal (pain / illness / heat / low feeling), awaiting accept / keep. */
  proposal: SafetyProposal | null;
  /** The user's stored safety decisions (accept / keep / red-flag acknowledgement). */
  decisions: SafetyDecision[];
  /** Scope used to store decisions on this device. */
  decisionScope: string;
  lastSync: string | null;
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
export function engineFor(d: Pick<StrideData, "today" | "profile" | "race" | "availability" | "preferences" | "activities" | "checkins">): EngineState {
  return computeEngineState({
    today: d.today,
    nowIso: new Date().toISOString(),
    timezone: d.profile?.timezone ?? DEFAULT_TZ,
    race: d.race,
    availability: d.availability,
    preferences: d.preferences,
    activities: d.activities,
    checkins: d.checkins,
  });
}

async function load(repo: StrideRepository, scope: string): Promise<StrideData> {
  const [profile, race, availability, preferences, activities, checkins, predictions] = await Promise.all([
    repo.getProfile(),
    repo.getRace(),
    repo.getAvailability(),
    repo.getPreferences(),
    repo.listActivities(),
    repo.listCheckins(),
    repo.listPredictions(),
  ]);
  const today = currentDate(profile?.timezone);
  const nowIso = new Date().toISOString();
  const base = { today, profile, race, availability, preferences, activities };
  const full = engineFor({ ...base, checkins });
  const decisions = readDecisions(browserStore(), scope);
  const redFlag = full.recovery.hold.active && full.recovery.hold.kind === "red_flag";

  // User consent over automatic safety changes (except red flags, applied as before).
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

  let plan = await repo.getActivePlan();
  let history = await repo.listPlanVersions();
  // Rolling window, agreed safety changes, missed / extra sessions.
  const update = refreshPlan(engine, plan, history, nowIso);
  if (update) {
    plan = await repo.savePlanVersion(update.next);
    history = await repo.listPlanVersions();
  }

  let proposal: SafetyProposal | null = null;
  if (proposalEngine && plan) {
    const preview = refreshPlan(proposalEngine, plan, history, nowIso);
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
  const snap = snapshotIfChanged(engine, predictions.at(-1), nowIso);
  if (snap) {
    await repo.addPrediction(snap);
    preds = [...predictions, snap];
  }

  const diff = plan?.source === "auto" && plan.createdAt.slice(0, 10) === nowIso.slice(0, 10) ? lastChange(plan, history, today) : null;
  return {
    today,
    profile,
    race,
    availability,
    preferences,
    activities,
    checkins,
    plan,
    history,
    canUndo: planUndo(history, today) != null,
    canRedo: planRedo(history, today, engine.safetyKey) != null,
    autoChange: plan && diff && diff.changes.length > 0 ? { reason: plan.reason, diff } : null,
    predictions: preds,
    engine,
    reportedRecovery: full.recovery,
    proposal,
    decisions,
    decisionScope: scope,
    lastSync: await repo.getLastSync(),
  };
}

export function StrideProvider({ children, repository }: { children: ReactNode; repository?: StrideRepository }) {
  const repo = useMemo(() => repository ?? getRepository(), [repository]);
  const [data, setData] = useState<StrideData | null>(null);
  const [status, setStatus] = useState<Ctx["status"]>("loading");
  const [error, setError] = useState<string | null>(null);
  const [today, setToday] = useState<ISODate | null>(null);
  // Incremented on logout/account change: results of older loads are discarded.
  const generation = useRef(0);

  const reload = useCallback(async () => {
    const gen = generation.current;
    const store = browserStore();
    let userId: string | null = null;
    try {
      userId = await repo.currentUserId();
      if (repo.mode === "supabase" && !userId) throw new Error("not-authenticated");
      const d = await load(repo, userId ?? repo.mode);
      if (gen !== generation.current) return; // session changed meanwhile
      setData(d);
      setStatus("ready");
      setError(null);
      if (repo.mode === "supabase" && userId) writeCached(store, "snapshot", userId, JSON.stringify(d));
    } catch (e) {
      if (gen !== generation.current) return;
      // Offline fallback: only on connectivity failure, only this user's own cache.
      if (repo.mode === "supabase" && userId && isConnectivityError(e, isOnline())) {
        const raw = readCached(store, "snapshot", userId);
        if (raw) {
          try {
            const cached = JSON.parse(raw) as StrideData;
            setData({ ...cached, today: currentDate(cached.profile?.timezone), fromCache: true });
            setStatus("ready");
            return;
          } catch {
            /* corrupted cache: fall through */
          }
        }
      }
      setData(null);
      setError(e instanceof Error ? e.message : String(e));
      setStatus("error");
    }
  }, [repo]);

  const resetSession = useCallback(() => {
    generation.current++;
    setData(null);
    setError(null);
    setStatus("loading");
  }, []);

  useEffect(() => {
    // Initial load from the local/remote store (external system → state).
    // eslint-disable-next-line react-hooks/set-state-in-effect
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
      if (event === "SIGNED_OUT" || (lastUser !== undefined && uid !== lastUser)) {
        resetSession();
        purgeCache(browserStore());
        if (uid) {
          void reload();
        } else {
          setStatus("error");
          setError("not-authenticated");
        }
      }
      lastUser = uid;
    });
    return () => sub.subscription.unsubscribe();
  }, [repo, reload, resetSession]);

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
    const onVis = () => document.visibilityState === "visible" && tick();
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
