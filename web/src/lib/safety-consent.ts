/**
 * Safety consent (product decision, see docs/reviews/integration-notes.md):
 * a pain / illness / heat / low-feeling report produces a PROPOSAL; the user
 * accepts it or keeps the plan. Red-flag symptoms are the exception: the core
 * hold is applied automatically and only an attested medical clearance lifts it.
 *
 * "Keep the plan" is implemented by building the plan from check-ins whose
 * safety content the user declined to act on (that content is stripped for
 * planning only; the check-ins themselves are stored unchanged).
 */
import type { PlanChange } from "@stride/core";
import { ACUTE_PAIN, sameSite } from "./pain";
import type { CheckIn, ISODate, PainDetails } from "./types";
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

/** Copy of a check-in without its safety content (planning only). Mood ≥ 3 is kept. */
export function stripSafety(c: CheckIn): CheckIn {
  return {
    ...c,
    feeling: c.feeling != null && c.feeling <= 2 ? null : c.feeling,
    reasons: [],
    pain: false,
    painNote: null,
    painDetails: null,
    symptoms: [],
    illness: [],
    heat: false,
  };
}

export function hasRedFlag(c: CheckIn): boolean {
  return !!c.symptoms?.length;
}

/** Most serious cause among the given check-ins. */
export function causeOf(checkins: CheckIn[]): SafetyCause {
  if (checkins.some(hasRedFlag)) return "red_flag";
  if (checkins.some((c) => c.illness?.length)) return "illness";
  if (checkins.some((c) => c.heat)) return "heat";
  if (checkins.some((c) => c.pain)) return "pain";
  return "fatigue";
}

export interface ConsentSplit {
  /** Check-ins for the plan the user agreed to (pending and kept content stripped). */
  planCheckins: CheckIn[];
  /** Check-ins for the proposal (only kept content stripped). */
  proposalCheckins: CheckIn[];
  /** Check-ins with safety content not answered yet. */
  pending: CheckIn[];
  pendingFingerprints: string[];
}

/**
 * The daily answer about a pain that is not worse than the one already decided about follows that
 * decision: "the same as yesterday" is not a new proposal every day. Anything worse asks again.
 */
function followsDecision(c: CheckIn, earlier: CheckIn): boolean {
  const [d, e] = [c.painDetails, earlier.painDetails ?? {}];
  if (!c.pain || !d?.followUp || !sameSite(c.painNote, earlier.painNote) || d.worsening) return false;
  if (c.feeling != null || c.reasons.length || c.illness?.length || c.heat) return false;
  const level = (x: PainDetails) => x.severity ?? ACUTE_PAIN;
  return level(d) <= level(e) && STOP_FLAGS.every((f) => !d[f] || e[f] === true);
}
const STOP_FLAGS = ["altersGait", "cannotBearWeight", "swelling", "numbness"] as const;

export function splitByConsent(checkins: CheckIn[], decisions: SafetyDecision[]): ConsentSplit {
  const accepted = new Set(decisions.filter((d) => d.decision === "accepted").flatMap((d) => d.fingerprints));
  const kept = new Set(decisions.filter((d) => d.decision === "kept").flatMap((d) => d.fingerprints));
  const decided: { c: CheckIn; kept: boolean }[] = [];
  const pending: CheckIn[] = [];
  const pendingFingerprints: string[] = [];
  const planCheckins: CheckIn[] = [];
  const proposalCheckins: CheckIn[] = [];
  // Oldest first: a daily answer can follow what was decided about the pain it belongs to.
  for (const c of [...checkins].sort((a, b) => a.date.localeCompare(b.date))) {
    const fp = safetyFingerprint(c);
    const before = fp && !accepted.has(fp) && !kept.has(fp) ? decided.findLast((d) => followsDecision(c, d.c)) : undefined;
    if (c.pain && fp && (before || accepted.has(fp) || kept.has(fp))) decided.push({ c, kept: before?.kept ?? kept.has(fp) });
    // Red flags keep the core hold semantics: always applied, never "kept".
    if (!fp || accepted.has(fp) || hasRedFlag(c) || before?.kept === false) {
      planCheckins.push(c);
      proposalCheckins.push(c);
    } else if (kept.has(fp) || before) {
      planCheckins.push(stripSafety(c));
      proposalCheckins.push(stripSafety(c));
    } else {
      pending.push(c);
      pendingFingerprints.push(fp);
      planCheckins.push(stripSafety(c));
      proposalCheckins.push(c);
    }
  }
  return { planCheckins, proposalCheckins, pending, pendingFingerprints };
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

/** Small tags for a day / session derived from the user's decisions. */
export function tagsFor(decisions: SafetyDecision[], date: ISODate, itemId?: string): SessionTag[] {
  const out: SessionTag[] = [];
  const seen = new Set<string>();
  for (const d of decisions) {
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
