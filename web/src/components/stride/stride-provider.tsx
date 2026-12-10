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
import { dateInTz, diffDays, DEFAULT_TZ } from "@/lib/time";
import {
  generatePlan,
  predictRace,
  recentWeeklyM,
  toPredictionSnapshot,
  type Prediction,
} from "@/lib/engine";

export interface StrideData {
  today: ISODate;
  profile: Profile | null;
  race: Race | null;
  availability: Availability;
  preferences: Preferences;
  activities: Activity[];
  checkins: CheckIn[];
  plan: PlanVersion | null;
  canUndo: boolean;
  predictions: PredictionSnapshot[];
  prediction: Prediction | null;
  lastSync: string | null;
  /** True when shown from the per-user offline cache. */
  fromCache?: boolean;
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

/** Build a fresh plan from current inputs (engine adapter). */
export function buildPlan(d: Pick<StrideData, "today" | "race" | "availability" | "preferences" | "activities">) {
  const goalPace = d.race?.goalTimeSec != null ? d.race.goalTimeSec / (d.race.distanceM / 1000) : null;
  const predicted = d.race ? predictRace(d.activities, d.race.distanceM, d.today) : null;
  return generatePlan({
    today: d.today,
    race: d.race,
    availability: d.availability,
    preferences: d.preferences,
    recentWeeklyM: recentWeeklyM(d.activities, d.today),
    racePaceSecPerKm: goalPace ?? (predicted && d.race ? predicted.estimateSec / (d.race.distanceM / 1000) : null),
  });
}

function currentDate(tz: string | undefined): ISODate {
  return dateInTz(new Date(), tz ?? DEFAULT_TZ);
}

async function load(repo: StrideRepository): Promise<StrideData> {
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
  let plan = await repo.getActivePlan();

  // Keep the 14-day window current: regenerate when missing or a week stale.
  const first = plan?.items[0]?.date;
  if (!plan || !first || diffDays(first, today) >= 7) {
    const fresh = buildPlan({ today, race, availability, preferences, activities });
    // Past days of the previous plan are kept verbatim (history is never rewritten).
    const past = plan ? plan.items.filter((i) => i.date < today) : [];
    plan = await repo.savePlanVersion([...past, ...fresh], plan ? "Actualització automàtica de la finestra de 14 dies" : "Pla inicial");
  }

  const prediction = race ? predictRace(activities, race.distanceM, today) : null;
  let preds = predictions;
  const lastPred = predictions.at(-1);
  if (prediction && (!lastPred || diffDays(lastPred.createdAt.slice(0, 10), today) >= 7)) {
    const snap = toPredictionSnapshot(prediction, `pred_${today}`, new Date().toISOString());
    await repo.addPrediction(snap);
    preds = [...predictions, snap];
  }

  return {
    today,
    profile,
    race,
    availability,
    preferences,
    activities,
    checkins,
    plan,
    canUndo: plan?.basedOnId != null,
    predictions: preds,
    prediction,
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
      const d = await load(repo);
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
