/**
 * Consent over sporting advice (owner decision, 2026-12-13; replaces the one in
 * docs/reviews/integration-notes.md): "Mantén el pla" may set aside advice, never a protection.
 *
 * Advice, asked about and can be kept: a low feeling (1-2 of 5), "tired", "heavy legs", and a
 * plain head cold without fever. Protections, applied at once and with no "keep" button: any pain,
 * systemic illness, heat symptoms and alarm symptoms (SAFE-001, SAFE-008, SAFE-009). Each of those
 * ends on its own criteria (see protection.ts); an alarm symptom, only with a later medical clearance.
 *
 * "Keep the plan" is implemented by building the plan from check-ins without the advice the user
 * declined. The check-ins themselves are stored unchanged. Decisions stored by earlier versions
 * of the app are read the same way: an old "kept" about a pain lifts nothing.
 */
import type { PlanChange } from "@stride/core";
import type { CheckIn, ISODate } from "./types";
import { STORAGE_PREFIX, type KeyValueStore } from "./repo/storage";

export type SafetyCause = "pain" | "illness" | "heat" | "fatigue" | "red_flag";

export interface DecisionChange {
  itemId: string;
  date: ISODate;
  type: PlanChange["type"];
  title: string;
}

export interface SafetyDecision {
  /** Stable key of the proposal (fingerprints of the check-ins it answered). */
  key: string;
  decision: "accepted" | "kept" | "acknowledged";
  at: string;
  date: ISODate;
  cause: SafetyCause;
  fingerprints: string[];
  changes: DecisionChange[];
}

/** Safety-relevant content of a check-in (attestations excluded). */
function safetyContent(c: CheckIn) {
  return {
    f: c.feeling != null && c.feeling <= 2 ? c.feeling : null,
    r: [...c.reasons].sort(),
    p: c.pain ? { n: c.painNote ?? null, d: c.painDetails ?? null } : null,
    s: c.symptoms?.length ? [...c.symptoms].sort() : null,
    i: c.illness?.length ? [...c.illness].sort() : null,
    h: c.heat === true,
  };
}

/** Fingerprint of a check-in's safety content, or null when it has none. */
export function safetyFingerprint(c: CheckIn): string | null {
  const s = safetyContent(c);
  const has = s.f != null || s.r.length > 0 || s.p != null || s.s != null || s.i != null || s.h;
  return has ? `${c.id}:${JSON.stringify(s)}` : null;
}

/** Symptoms beyond a plain cold: rest until they are gone (SAFE-008). */
const systemicIllness = (c: CheckIn) => !!c.illness?.some((x) => x !== "head_cold");

/** What the runner may set aside. */
export function hasAdvice(c: CheckIn): boolean {
  return (c.feeling != null && c.feeling <= 2) || c.reasons.length > 0 || (!!c.illness?.length && !systemicIllness(c));
}

/** Copy of a check-in without the advice in it (planning only). Protections and a mood of 3 or more stay. */
export function stripAdvice(c: CheckIn): CheckIn {
  return {
    ...c,
    feeling: c.feeling != null && c.feeling <= 2 ? null : c.feeling,
    reasons: [],
    illness: systemicIllness(c) ? c.illness : [],
  };
}

export function hasRedFlag(c: CheckIn): boolean {
  return !!c.symptoms?.length;
}

/** What a proposal is about: the advice in these check-ins. */
export function causeOf(checkins: CheckIn[]): SafetyCause {
  return checkins.some((c) => c.illness?.length && !systemicIllness(c)) ? "illness" : "fatigue";
}

export interface ConsentSplit {
  /** Check-ins for the plan in force: every protection, and the advice the user accepted. */
  planCheckins: CheckIn[];
  /** The same plus the advice still waiting for an answer. */
  proposalCheckins: CheckIn[];
  /** Check-ins with advice not answered yet. */
  pending: CheckIn[];
  pendingFingerprints: string[];
}

export function splitByConsent(checkins: CheckIn[], decisions: SafetyDecision[]): ConsentSplit {
  const of = (decision: SafetyDecision["decision"]) => new Set(decisions.filter((d) => d.decision === decision).flatMap((d) => d.fingerprints));
  const [accepted, kept] = [of("accepted"), of("kept")];
  const out: ConsentSplit = { planCheckins: [], proposalCheckins: [], pending: [], pendingFingerprints: [] };
  for (const c of [...checkins].sort((a, b) => a.date.localeCompare(b.date))) {
    const fp = safetyFingerprint(c);
    const asked = fp !== null && hasAdvice(c) && !accepted.has(fp);
    const answered = asked && kept.has(fp);
    out.planCheckins.push(asked ? stripAdvice(c) : c);
    out.proposalCheckins.push(answered ? stripAdvice(c) : c);
    if (asked && !answered) {
      out.pending.push(c);
      out.pendingFingerprints.push(fp);
    }
  }
  return out;
}

export function proposalKey(fingerprints: string[]): string {
  return [...fingerprints].sort().join("|");
}

/* ---------------------------- storage ---------------------------- */

export const DECISIONS_PREFIX = `${STORAGE_PREFIX}decisions:`;
const MAX_DECISIONS = 200;

export function readDecisions(store: KeyValueStore, scope: string): SafetyDecision[] {
  try {
    const raw = store.get(DECISIONS_PREFIX + scope);
    const v = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(v) ? (v as SafetyDecision[]) : [];
  } catch {
    return [];
  }
}

export function writeDecision(store: KeyValueStore, scope: string, d: SafetyDecision): void {
  const list = readDecisions(store, scope).filter((x) => !(x.key === d.key && x.decision === d.decision));
  list.push(d);
  try {
    store.set(DECISIONS_PREFIX + scope, JSON.stringify(list.slice(-MAX_DECISIONS)));
  } catch {
    /* quota / private mode */
  }
}

/* ----------------------------- tags ------------------------------ */

export interface SessionTag {
  text: string;
  tone: "info" | "warn";
}

const CAUSE_WORD: Record<SafetyCause, string> = {
  pain: "molèstia",
  illness: "malaltia",
  heat: "malestar",
  fatigue: "cansament",
  red_flag: "seguretat",
};

/** The answered report (see `safetyFingerprint`) had a protection in it. */
function protects(fingerprint: string): boolean {
  try {
    const s = JSON.parse(fingerprint.slice(fingerprint.indexOf(":{") + 1)) as ReturnType<typeof safetyContent>;
    return s.p != null || s.s != null || s.h || !!s.i?.some((x) => x !== "head_cold");
  } catch {
    return false;
  }
}

/** Small tags for a day / session derived from the user's decisions. */
export function tagsFor(decisions: SafetyDecision[], date: ISODate, itemId?: string): SessionTag[] {
  const out: SessionTag[] = [];
  const seen = new Set<string>();
  for (const d of decisions) {
    // Kept by an earlier version of the app in spite of a protection: it does not hold any more.
    if (d.decision === "kept" && d.fingerprints.some(protects)) continue;
    for (const c of d.changes) {
      if (c.date !== date || (itemId && c.itemId !== itemId && c.type !== "removed")) continue;
      let text: string;
      let tone: SessionTag["tone"] = "info";
      if (d.decision === "kept") {
        text = `Mantinguda tot i la ${CAUSE_WORD[d.cause]}`;
        tone = "warn";
      } else if (d.cause === "illness" || d.cause === "heat") {
        text = `Suspesa per ${CAUSE_WORD[d.cause]}`;
      } else if (c.type === "removed") {
        text = `Posposada per ${CAUSE_WORD[d.cause]}`;
      } else {
        text = `Suavitzada per ${CAUSE_WORD[d.cause]}`;
      }
      if (seen.has(text)) continue;
      seen.add(text);
      out.push({ text, tone });
    }
  }
  return out;
}

export function causeWord(c: SafetyCause): string {
  return CAUSE_WORD[c];
}
