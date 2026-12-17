import { engineFor, type StrideData } from "@/components/stride/stride-provider";
import { t } from "@/i18n";
import { rebuildPlan } from "./engine";
import type { StrideRepository } from "./repo/types";
import { splitByConsent } from "./safety-consent";
import { dateInTz } from "./time";
import type { Activity } from "./types";

/** From this many runs on, the plan already has a history of its own and one more old run changes little. */
const THIN_HISTORY_RUNS = 12;

/**
 * Someone who starts without history and then writes down what they ran before: the plan was made
 * knowing nothing of it, so it is made again (undoable). Only for an account with few runs, and only
 * for runs from before its first plan: what happens during a plan is handled by the daily update.
 */
export async function saveEarlierRun(repo: StrideRepository, data: StrideData, run: Activity): Promise<boolean> {
  const first = data.history[0];
  if (repo.mode !== "supabase" || !data.plan?.core || !first || run.sport !== "run") return false;
  if (run.startLocal.slice(0, 10) >= dateInTz(new Date(first.createdAt), data.profile?.timezone)) return false;
  const others = data.activities.filter((a) => a.id !== run.id);
  if (others.filter((a) => a.sport === "run").length >= THIN_HISTORY_RUNS) return false;
  const engine = engineFor({ ...data, activities: [run, ...others], checkins: splitByConsent(data.checkins, data.decisions).planCheckins });
  await repo.savePlanVersion(rebuildPlan(engine, data.plan, data.history, new Date().toISOString(), t.setup.historyReason).next);
  return true;
}
