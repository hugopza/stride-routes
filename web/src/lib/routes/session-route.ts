import { ROUTE_PURPOSES, type RoutePurpose } from "@stride/routing";
import type { PlanItem as CorePlanItem, RunBlock } from "@stride/core";
import type { PlanItem, SessionType } from "@/lib/types";
import { workBlocks } from "@/lib/core-mapping";

/** What the route generator needs to know about a session of the plan. Travels in the URL. */
export interface SessionRoute {
  distanceM: number;
  purpose: RoutePurpose;
  /** Longest single bout of hard work (m). Null when the session has none or it is unknown. */
  workM: number | null;
  warmupM: number | null;
  title: string | null;
}

const PURPOSE: Partial<Record<SessionType, RoutePurpose>> = { easy: "easy", recovery: "easy", long: "long", tempo: "quality", intervals: "intervals" };

const mid = (r: { min: number; max: number } | null | undefined) => (r ? (r.min + r.max) / 2 : null);

function boutM(b: RunBlock): number | null {
  if (b.workDistanceM != null) return b.workDistanceM;
  const pace = mid(b.paceSPerKm);
  return b.workMin != null && pace ? ((b.workMin * 60) / pace) * 1000 : null;
}

/** Null when the session is not a run that needs a route. */
export function sessionRoute(item: PlanItem, core: CorePlanItem | null): SessionRoute | null {
  const purpose = PURPOSE[item.type];
  if (!purpose || item.targetDistanceM == null || item.blockedBySafety) return null;
  const bouts = workBlocks(core).map(boutM).filter((m): m is number => m != null);
  const workM = bouts.length ? Math.round(Math.max(...bouts)) : null;
  const easy = mid(core?.run?.paceSPerKm);
  const warmupM = workM != null && core?.run?.warmupMin && easy ? Math.round(((core.run.warmupMin * 60) / easy) * 1000) : null;
  // A test is one long effort: it needs the continuous route of goal-pace work, not short repeats.
  const single = purpose === "intervals" && (core?.run?.type === "test" || (workM ?? 0) >= 1500);
  return { distanceM: Math.round(item.targetDistanceM), purpose: single ? "quality" : purpose, workM, warmupM, title: item.title };
}

export function sessionRouteHref(s: SessionRoute): string {
  const q = new URLSearchParams({ distancia: String(s.distanceM), per: s.purpose });
  if (s.workM) q.set("feina", String(s.workM));
  if (s.warmupM) q.set("escalfament", String(s.warmupM));
  if (s.title) q.set("sessio", s.title);
  return `/rutes?${q}`;
}

const metres = (v: string | null): number | null => {
  const n = Number(v);
  return v && Number.isFinite(n) && n > 0 && n <= 50_000 ? Math.round(n) : null;
};

/** Reads the URL back. Anything malformed is ignored. */
export function parseSessionRoute(q: { get(name: string): string | null }): SessionRoute | null {
  const distanceM = metres(q.get("distancia"));
  if (!distanceM) return null;
  const purpose = q.get("per") as RoutePurpose | null;
  return {
    distanceM,
    purpose: purpose && ROUTE_PURPOSES.includes(purpose) ? purpose : "any",
    workM: metres(q.get("feina")),
    warmupM: metres(q.get("escalfament")),
    title: q.get("sessio")?.slice(0, 80) || null,
  };
}
