/**
 * Does this route suit the session? Pure rules over measurements; the UI turns the codes into words.
 * Anything not measured is "unknown": it can lower the verdict, never raise it.
 */
import type { NormalizedRouteRequest, RouteFit, RouteFitReason, RoutePurpose, RouteStretch, RouteSummary } from "./types";

export const FIT_RULES = {
  version: "fit-1.0.0",
  /** Hard-work sessions: the stretch where the work is done. */
  work: {
    good: { turnsPerKm: 3, climbPerKm: 6 },
    fair: { turnsPerKm: 6.5, climbPerKm: 14 },
    /** Share of loose surface (unpaved / other) above which fast running is only "fair" / not suited. */
    looseGood: 0.15,
    looseFair: 0.5,
    minStretchM: 300,
    maxStretchM: 5_000,
    /** Without a known bout length: this share of the route. */
    defaultShare: 0.4,
  },
  stepsFairM: 30,
  stepsPoorM: 150,
  majorFair: 0.1,
  majorPoor: 0.3,
  repeatedFair: 0.1,
  repeatedPoor: 0.35,
  variedMax: 0.05,
  pedestrianGood: 0.6,
  turnsHigh: 8,
  flatPerKm: 6,
  hillyPerKm: 14,
  /** "Like the race" when within this many m/km of the race course. */
  raceToleranceM: 5,
  pavedGood: 0.85,
} as const;

/** Sessions with fast work in them. */
export const isWorkPurpose = (p: RoutePurpose): boolean => p === "quality" || p === "intervals";

/** Length of the stretch one bout needs. */
export function stretchLengthM(req: Pick<NormalizedRouteRequest, "purpose" | "workM">, distanceM: number): number {
  const R = FIT_RULES.work;
  const wanted = req.workM ?? distanceM * R.defaultShare;
  return Math.min(distanceM * 0.8, Math.max(R.minStretchM, Math.min(R.maxStretchM, wanted)));
}

export interface FitInput {
  purpose: RoutePurpose;
  summary: RouteSummary;
  stretch: RouteStretch | null;
  raceGainPerKm: number | null;
  shape: "loop" | "out_and_back" | "point_to_point";
  passesStart: boolean;
}

type Verdict = "good" | "fair" | "poor";
const worse = (a: Verdict, b: Verdict): Verdict => (a === "poor" || b === "poor" ? "poor" : a === "fair" || b === "fair" ? "fair" : "good");

export interface FitResult extends Omit<RouteFit, "verdict"> {
  verdict: Verdict;
  /** Added to the hard score. */
  penalty: number;
}

export function assessFit(i: FitInput): FitResult {
  const R = FIT_RULES;
  const { summary: s, purpose } = i;
  const reasons: RouteFitReason[] = [];
  let verdict: Verdict = "good";
  let penalty = 0;
  const lower = (v: Verdict, code: RouteFitReason) => { verdict = worse(verdict, v); reasons.push(code); };

  const gainPerKm = s.ascentM === null ? null : s.ascentM / (s.distanceM / 1000);
  const loose = s.surface && s.surface.knownRatio > 0.5 ? (s.surface.ratios.unpaved + s.surface.ratios.other) / s.surface.knownRatio : null;
  const major = Math.max(s.majorRoadRatio ?? 0, s.stateRoadRatio ?? 0);
  const steps = s.stepsM;

  if (isWorkPurpose(purpose)) {
    const { good, fair } = R.work;
    if (!i.stretch) lower("poor", "no_clean_stretch");
    else {
      const t = i.stretch.turnsPerKm;
      const c = i.stretch.climbPerKm;
      if (t <= good.turnsPerKm) reasons.push("continuous");
      else lower(t <= fair.turnsPerKm ? "fair" : "poor", t <= fair.turnsPerKm ? "some_turns" : "many_turns");
      if (c === null) lower("fair", "climb_unknown");
      else if (c <= good.climbPerKm) reasons.push("flat");
      else lower(c <= fair.climbPerKm ? "fair" : "poor", c <= fair.climbPerKm ? "some_climb" : "too_hilly");
      penalty += t * 0.12 + (c ?? good.climbPerKm) * 0.06;
    }
    if (gainPerKm !== null && gainPerKm > R.hillyPerKm) lower("fair", "hilly");
    if (s.laps) reasons.push("laps");
    else if (i.shape === "out_and_back") reasons.push("out_and_back");
    if (loose === null) reasons.push("surface_unknown");
    else if (loose > R.work.looseFair) lower("poor", "loose_surface");
    else if (loose > R.work.looseGood) lower("fair", "loose_surface");
    else if (s.surface!.ratios.paved >= R.pavedGood) reasons.push("firm_surface");
    penalty += (loose ?? 0.2) * 1.5;
  } else if (purpose !== "any") {
    if (s.turnsPerKm > R.turnsHigh) reasons.push("some_turns");
    penalty += Math.max(0, s.turnsPerKm - 4) * 0.06;
    if (i.shape !== "out_and_back") {
      if (s.repetitionRatio > R.repeatedPoor) lower("poor", "repeated");
      else if (s.repetitionRatio > R.repeatedFair) lower("fair", "repeated");
      else if (s.repetitionRatio <= R.variedMax) reasons.push("varied");
    }
    if (purpose === "race_long" && i.raceGainPerKm !== null) {
      if (gainPerKm === null) lower("fair", "climb_unknown");
      else {
        const diff = Math.abs(gainPerKm - i.raceGainPerKm);
        if (diff <= R.raceToleranceM) reasons.push("like_race");
        else lower("fair", gainPerKm > i.raceGainPerKm ? "hillier_than_race" : "flatter_than_race");
        penalty += diff * 0.05;
      }
    } else if (gainPerKm !== null && gainPerKm <= R.flatPerKm) reasons.push("flat");
    else if (gainPerKm !== null && gainPerKm >= R.hillyPerKm) { if (purpose === "easy") lower("fair", "hilly"); else reasons.push("hilly"); }
    if (s.pedestrianRatio !== null) {
      if (s.pedestrianRatio >= R.pedestrianGood) reasons.push("pedestrian");
      penalty += (1 - s.pedestrianRatio) * (purpose === "easy" ? 0.5 : 0.3);
    }
  }
  if (i.passesStart) reasons.push("passes_start");
  if (purpose !== "any") {
    if (steps !== null && steps > R.stepsPoorM) lower("poor", "steps");
    else if (steps !== null && steps > R.stepsFairM) lower("fair", "steps");
    if (major > R.majorPoor) lower("poor", "major_roads");
    else if (major > R.majorFair) lower("fair", "major_roads");
    penalty += ((steps ?? 0) / 100) * 0.4 + major * 2;
  }
  return { purpose, verdict, reasons, stretch: i.stretch, penalty };
}
