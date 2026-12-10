"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { getRepository, type StrideRepository } from "@/lib/repo";
import { STORAGE_PREFIX } from "@/lib/repo/storage";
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
}

interface Ctx {
  repo: StrideRepository;
  data: StrideData | null;
  status: "loading" | "ready" | "error";
  error: string | null;
  reload: () => Promise<void>;
}

const StrideContext = createContext<Ctx | null>(null);

export const SNAPSHOT_KEY = `${STORAGE_PREFIX}cache:snapshot`;

function safeParse(raw: string | null): StrideData | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as StrideData;
  } catch {
    return null;
  }
}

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

async function load(repo: StrideRepository): Promise<StrideData> {
  const [profile, race, availability, preferences, activities, checkins, versions, predictions] = await Promise.all([
    repo.getProfile(),
    repo.getRace(),
    repo.getAvailability(),
    repo.getPreferences(),
    repo.listActivities(),
    repo.listCheckins(),
    repo.listPlanVersions().catch(() => [] as PlanVersion[]),
    repo.listPredictions(),
  ]);
  const today = dateInTz(new Date(), profile?.timezone ?? DEFAULT_TZ);
  let plan = await repo.getActivePlan();

  // Keep the 14-day window current: regenerate when missing or a week stale.
  const first = plan?.items[0]?.date;
  if (!plan || !first || diffDays(first, today) >= 7) {
    const items = buildPlan({ today, race, availability, preferences, activities });
    plan = await repo.savePlanVersion(items, plan ? "Actualització automàtica de la finestra de 14 dies" : "Pla inicial");
  }

  const prediction = race ? predictRace(activities, race.distanceM, today) : null;
  let preds = predictions;
  const lastPred = predictions.at(-1);
  if (prediction && (!lastPred || diffDays(lastPred.createdAt.slice(0, 10), today) >= 7)) {
    const snap = toPredictionSnapshot(prediction, `pred_${today}`, new Date().toISOString());
    await repo.addPrediction(snap);
    preds = [...predictions, snap];
  }

  const activeCount = versions.filter((v) => v.revertedAt == null).length;
  return {
    today,
    profile,
    race,
    availability,
    preferences,
    activities,
    checkins,
    plan,
    canUndo: Math.max(activeCount, 1) > 1,
    predictions: preds,
    prediction,
    lastSync: await repo.getLastSync(),
  };
}

export function StrideProvider({ children }: { children: ReactNode }) {
  const repo = useMemo(() => getRepository(), []);
  const [data, setData] = useState<StrideData | null>(null);
  const [status, setStatus] = useState<Ctx["status"]>("loading");
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      const d = await load(repo);
      setData(d);
      setStatus("ready");
      setError(null);
      if (repo.mode === "supabase") {
        // Private on-device copy of the last snapshot for offline use (cleared at logout).
        try {
          localStorage.setItem(SNAPSHOT_KEY, JSON.stringify(d));
        } catch {
          /* quota / private mode */
        }
      }
    } catch (e) {
      const cached = repo.mode === "supabase" ? safeParse(localStorage.getItem(SNAPSHOT_KEY)) : null;
      if (cached) {
        setData(cached);
        setStatus("ready");
        return;
      }
      setError(e instanceof Error ? e.message : String(e));
      setStatus("error");
    }
  }, [repo]);

  useEffect(() => {
    // Initial load from the local/remote store (external system → state).
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void reload();
  }, [reload]);

  const value = useMemo(() => ({ repo, data, status, error, reload }), [repo, data, status, error, reload]);
  return <StrideContext.Provider value={value}>{children}</StrideContext.Provider>;
}

export function useStride(): Ctx {
  const ctx = useContext(StrideContext);
  if (!ctx) throw new Error("useStride must be used inside <StrideProvider>");
  return ctx;
}
