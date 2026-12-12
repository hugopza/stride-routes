/** Following a reported pain until the runner says it is gone (core SAFE-001). */
import { DEFAULT_RULES, openPainEpisodes, type PainEpisode, type RecoveryStatus } from "@stride/core";
import { t } from "@/i18n";
import { UNSPECIFIED_PAIN_LOCATION, toCoreCheckIns } from "./core-mapping";
import type { NewCheckIn } from "./repo/types";
import type { Activity, CheckIn, ISODate, PainDetails } from "./types";
import { diffDays } from "./time";
import { STORAGE_PREFIX, type KeyValueStore } from "./repo/storage";

const P = DEFAULT_RULES.load.pain;
/** From this level on running stops (SAFE-001 Tier S). */
export const ACUTE_PAIN = P.acutePainNrs;

/** Everyday words for a 0–10 level. Criterion of the app; "moderate" starts where the rule stops running. */
export function painWord(n: number): "none" | "mild" | "moderate" | "strong" {
  return n === 0 ? "none" : n < ACUTE_PAIN ? "mild" : n < 7 ? "moderate" : "strong";
}

/** Something other than the level that already stops running. */
export const hasStopFlag = (d: PainDetails | null | undefined) => !!(d?.altersGait || d?.cannotBearWeight || d?.swelling || d?.numbness);

const site = (note: string | null | undefined) => (note?.trim() || UNSPECIFIED_PAIN_LOCATION).toLowerCase();
export const sameSite = (a: string | null | undefined, b: string | null | undefined) => site(a) === site(b);

export interface PainQuestion extends PainEpisode {
  /** Location as typed; null when it was not given. */
  note: string | null;
  /** The level that is missing belongs to this check-in. */
  withoutLevel: CheckIn | null;
  /** Only the walking re-check is missing. */
  onlyRecheck: boolean;
  /** Runs logged since the last report with no pain noted. Informative: they close nothing. */
  cleanRuns: number;
  /** Nobody has answered for days: one quiet line instead of the question. */
  quiet: boolean;
}

/**
 * What to ask today: one question per open site, never on the day of the report and at most once a
 * day. After `persistentDays` without an answer it stops asking, except while running is (or is
 * proposed to be) on hold because of that pain: then a quiet line stays, so nothing is on hold unseen.
 */
export function painQuestions(checkins: CheckIn[], activities: Activity[], today: ISODate, onHold: boolean): PainQuestion[] {
  const out: PainQuestion[] = [];
  for (const e of openPainEpisodes(toCoreCheckIns(checkins), today)) {
    const own = checkins.filter((c) => sameSite(c.painNote, e.location) && (c.pain || c.painDetails?.gone));
    if (e.lastDate >= today || own.some((c) => c.date === today)) continue;
    // Said to be gone, too early for the re-check: ask again when it counts.
    if (e.goneSince && e.reviewFrom && today < e.reviewFrom) continue;
    const reports = own.filter((c) => c.pain).sort((a, b) => a.date.localeCompare(b.date));
    const silent = diffDays(e.goneSince ?? e.lastDate, today);
    const quiet = silent > P.persistentDays;
    if (quiet && !(e.stop && onHold)) continue;
    const painful = new Set(checkins.filter((c) => c.pain && c.activityId).map((c) => c.activityId));
    out.push({
      ...e,
      note: e.location === UNSPECIFIED_PAIN_LOCATION ? null : e.location,
      withoutLevel: e.unknownLevel ? ([...reports].reverse().find((c) => c.painDetails?.severity == null) ?? null) : null,
      onlyRecheck: e.stop && e.goneSince !== null && !e.unknownLevel,
      cleanRuns: activities.filter((a) => a.sport === "run" && a.startLocal.slice(0, 10) > e.lastDate && !painful.has(a.id)).length,
      quiet,
    });
  }
  return out;
}

export type PainTrend = "same" | "better" | "worse";
const base = (today: ISODate, note: string | null): NewCheckIn => ({ date: today, kind: "pre", feeling: null, reasons: [], pain: false, painNote: note, rpe: null, activityId: null });

/** Today's answer when it still hurts. */
export function stillHurts(today: ISODate, note: string | null, trend: PainTrend, d: Pick<PainDetails, "severity" | "altersGait">): NewCheckIn {
  return { ...base(today, note), pain: true, painDetails: { ...d, ...(trend === "worse" ? { worsening: true } : {}), followUp: true } };
}
/** Today's answer when it does not. `walking`: walks without pain or limp (the re-check). */
export function painGone(today: ISODate, note: string | null, walking = false): NewCheckIn {
  return { ...base(today, note), painDetails: { gone: true, followUp: true }, ...(walking ? { walkingPainFree: true } : {}) };
}

/** One sentence: why a pain proposal says what it says. null = not about pain. */
export function painWhy(r: RecoveryStatus): string | null {
  const stop = r.reasons.find((x) => x.key === "pain.stop");
  if (stop) {
    const level = stop.params?.severity;
    if (stop.params?.unknownOnly) return t.pain.why.unknown;
    return typeof level === "number" && level >= ACUTE_PAIN ? t.pain.why.level(level, ACUTE_PAIN) : t.pain.why.flag;
  }
  if (r.reasons.some((x) => x.key === "pain.return")) return t.pain.why.comeback;
  return r.redFlags.some((x) => x.key === "pain.persistent") ? t.pain.why.persistent : null;
}

/* Skipped for today (this device). */
const SKIP = `${STORAGE_PREFIX}pain-skip:`;
export const painSkipped = (store: KeyValueStore, scope: string, today: ISODate) => store.get(SKIP + scope) === today;
export function skipPain(store: KeyValueStore, scope: string, today: ISODate) {
  try {
    store.set(SKIP + scope, today);
  } catch {
    /* private mode */
  }
}
