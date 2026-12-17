/**
 * What a plan was told about pain. A reported pain slows the weeks that are planned after it, and
 * those sessions stay in the plan. When the runner corrects the report later (the level was missing,
 * or it was 0), the plan is made again once. A pain that simply gets old changes nothing here.
 */
import { DEFAULT_RULES, type CheckIn as CoreCheckIn } from "@stride/core";
import type { CheckIn, ISODate, PlanVersion } from "./types";
import { addDays } from "./time";

/** Worst pain of each day: 1 = mild (1-3), 2 = stronger, with signs of alarm, or without a level. */
export type PainBasis = Record<ISODate, 1 | 2>;

export const CORRECTED_PAIN = "Pla refet amb el nivell real d'una molèstia passada";

const recent = (date: ISODate, today: ISODate) => date <= today && date >= addDays(today, -DEFAULT_RULES.training.season.afterPainDays);

export function painBasis(checkIns: CoreCheckIn[], today: ISODate): PainBasis {
  const out: PainBasis = {};
  for (const { date, pain } of checkIns) {
    if (!pain || !recent(date, today)) continue;
    const flagged = pain.altersGait || pain.cannotBearWeight || pain.swelling || pain.numbness;
    const level = pain.severity ?? null;
    if (level === 0 && !flagged) continue;
    const rank = !flagged && level !== null && level < DEFAULT_RULES.load.pain.acutePainNrs ? 1 : 2;
    out[date] = Math.max(out[date] ?? 1, rank) as 1 | 2;
  }
  return out;
}

/** The pains a later version was told about, keeping what its sessions were planned with. */
export const carriedBasis = (then: PainBasis | undefined, now: PainBasis): PainBasis | undefined => then && { ...now, ...then };

/** The active plan still carries a pain that the runner has corrected since. Once: undoing the new plan keeps it undone. */
export function planNeedsCorrection(active: PlanVersion, history: PlanVersion[], checkins: CheckIn[], now: PainBasis, today: ISODate): boolean {
  const then = active.core?.painBasis;
  const days = then
    ? Object.keys(then).filter((d) => recent(d, today) && (now[d] ?? 0) < then[d])
    : // Plans made before this was written down: only a level of 0 tells that the report was corrected.
      checkins.filter((c) => c.pain && c.painDetails?.severity === 0 && recent(c.date, today) && !now[c.date]).map((c) => c.date);
  const done = (d: ISODate) => history.some((v) => v.core?.reason === CORRECTED_PAIN && v.core.startDate >= d && (v.core.painBasis?.[d] ?? 0) <= (now[d] ?? 0));
  return days.some((d) => !done(d));
}
