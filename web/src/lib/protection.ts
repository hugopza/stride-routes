/**
 * Protections: what the plan never negotiates, and the way out of each one. The core decides what
 * is active (`evaluateRecovery`); here it gets words, a next step and the paused look of a session.
 * Sporting advice (tiredness, a low day, a plain cold) is not here: see safety-consent.ts.
 */
import { DEFAULT_RULES, suspendedBySafety, type RecoveryStatus } from "@stride/core";
import { t } from "@/i18n";
import type { CheckIn, ISODate, PlanVersion } from "./types";
import { addDays, diffDays, formatShortDate } from "./time";

const P = DEFAULT_RULES.load.pain;
const I = DEFAULT_RULES.load.illness;
const GATE = DEFAULT_RULES.training.tests.gate;
const days = (hours: number) => Math.max(1, Math.ceil(hours / 24));

export type ProtectionLevel = "red_flag" | "illness" | "heat" | "heat_return" | "stop" | "return" | "illness_return" | "worse" | "mild";

/** The most serious protection active now; null = none. */
export function protectionOf(r: RecoveryStatus): ProtectionLevel | null {
  if (r.hold.active) return r.hold.kind ?? "red_flag";
  if (r.runningSuspended) return "stop";
  if (r.maxRunMinutes != null) return "return";
  if (r.reasons.some((x) => x.key === "illness.return")) return "illness_return";
  if (r.reasons.some((x) => x.key === "heat.return")) return "heat_return";
  if (r.qualityPaused || r.evaluationRecommended) return "worse";
  return r.intensityPaused ? "mild" : null;
}

export interface ReturnSteps {
  /** What is missing, in order. Empty only when nothing is paused. */
  steps: string[];
  /** The answer that counts today; null = none would change anything yet. */
  action: "clearance" | "symptomFree" | "walking" | "painFreeRun" | "heat" | null;
  /** First day on which that answer counts, when it is still early. */
  from: ISODate | null;
}

/** What is missing to get the paused sessions back, one line per step. */
export function returnSteps(r: RecoveryStatus, today: ISODate, now: number = Date.now()): ReturnSteps {
  const S = t.protection.steps;
  const param = (key: string, name: string) => r.reasons.find((x) => x.key === key)?.params?.[name];
  const early = (date: unknown, wait: number) => {
    const from = typeof date === "string" ? addDays(date, wait) : null;
    return from && diffDays(today, from) > 0 ? from : null;
  };
  const when = (from: ISODate | null) => (from ? S.from(formatShortDate(from)) : "");
  const runs = (done: number) => S.runs(P.returnPainFreeRuns, P.returnTestRunMin, done);
  const test = S.test(GATE.painFreeDays, GATE.painFreeRuns);
  switch (protectionOf(r)) {
    case "red_flag":
      return { steps: [S.clearance], action: "clearance", from: null };
    case "illness": {
      const at = param("illness.hold", "at");
      const open = typeof at === "string" ? Date.parse(at) + I.illnessSymptomFreeHours * 3_600_000 : null;
      const from = early(param("illness.hold", "date"), days(I.illnessSymptomFreeHours));
      // The day has come but not the hour: the answer would not count yet.
      if (!from && open !== null && now < open) {
        return { steps: [S.symptomFree(I.illnessSymptomFreeHours) + S.fromHour(new Date(open).toLocaleTimeString("ca-ES", { hour: "2-digit", minute: "2-digit" })), S.afterIllness(I.illnessReturnDays)], action: null, from: null };
      }
      return { steps: [S.symptomFree(I.illnessSymptomFreeHours) + when(from), S.afterIllness(I.illnessReturnDays)], action: from ? null : "symptomFree", from };
    }
    case "illness_return":
      return { steps: [S.untilDay(formatShortDate(String(param("illness.return", "until"))))], action: null, from: null };
    case "heat": {
      const from = early(param("heat.exhaustion", "date"), 1);
      const well = param("heat.exhaustion", "symptomFree") === true;
      return { steps: [...(well ? [] : [S.heatSymptoms + when(from)]), S.heatConditions, S.heatFirst], action: from ? null : "heat", from };
    }
    case "heat_return":
      return { steps: [S.heatToday], action: null, from: null };
    case "stop": {
      const from = early(param("pain.stop", "date"), days(P.stopReviewHours));
      const level = param("pain.stop", "unknownOnly") === true ? [S.level] : [];
      return { steps: [...level, S.walking + when(from), runs(0), S.then, test], action: from ? null : "walking", from };
    }
    case "return":
      return { steps: [runs(Number(param("pain.return", "okRuns") ?? 0)), S.then, test], action: "painFreeRun", from: null };
    case "worse":
      return { steps: [S.worse(P.returnPainFreeRuns), S.see, test], action: null, from: null };
    case "mild":
      return { steps: [S.mild, test], action: null, from: null };
    default:
      return { steps: [], action: null, from: null };
  }
}

/** Reports a protection comes from. Answers of the daily question belong to the first report. */
export function protectionKey(level: ProtectionLevel, checkins: CheckIn[], today?: ISODate): string {
  const from = checkins.filter((c) => (c.pain && !c.painDetails?.followUp) || c.illness?.length || c.heat).sort((a, b) => a.date.localeCompare(b.date)).at(-1);
  // The conditions change every day, so the question comes back every day.
  return `protection:${level}:${from?.id ?? ""}${level === "heat" && today ? `:${today}` : ""}`;
}

/**
 * The plan as it may be shown: what a protection covers is paused from today on, whatever the
 * stored or cached version says. Display only; nothing is removed. The last line of defence for
 * a copy kept on the device or a plan that could not be brought up to date.
 */
export function applyProtection(plan: PlanVersion | null, r: RecoveryStatus, today: ISODate): PlanVersion | null {
  if (!plan) return null;
  const core = new Map((plan.core?.items ?? []).map((i) => [i.id, i]));
  const paused = (i: PlanVersion["items"][number]): boolean => {
    if (i.date < today || i.status === "done" || i.type === "rest") return false;
    if (r.hold.active) return true;
    const kind = i.type === "gym" ? "strength" : i.type === "race" ? "race" : "run";
    const c = core.get(i.id);
    const as = c ?? { kind, date: i.date, isHard: ["intervals", "tempo", "long", "race"].includes(i.type), sessionType: i.type === "long" ? "long" : i.type === "race" ? "race" : i.type === "intervals" ? "intervals" : "easy" };
    if (suspendedBySafety(r, as as Parameters<typeof suspendedBySafety>[1])) return true;
    const limited = r.maxRunMinutes != null && (r.limitsUntil == null || i.date <= r.limitsUntil);
    return kind === "run" && limited && i.targetDurationSec != null && i.targetDurationSec > (r.maxRunMinutes as number) * 60;
  };
  return { ...plan, items: plan.items.map((i) => (!i.blockedBySafety && paused(i) ? { ...i, blockedBySafety: true } : i)) };
}
