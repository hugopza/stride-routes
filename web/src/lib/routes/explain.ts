import { FIT_RULES, type GeneratedRoute, type RouteFitReason } from "@stride/routing";
import { t } from "@/i18n";
import { formatKm } from "@/lib/format";

const ORDER: RouteFitReason[] = [
  "flat", "continuous", "like_race", "varied", "pedestrian", "firm_surface",
];
const CAUTION: RouteFitReason[] = [
  "too_hilly", "hilly", "some_climb", "many_turns", "some_turns", "steps", "major_roads", "loose_surface", "repeated",
  "hillier_than_race", "flatter_than_race", "climb_unknown", "surface_unknown",
];

const list = (xs: string[]) => (xs.length < 2 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} i ${xs[xs.length - 1]}`);
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** One plain sentence on why the route suits the session, plus what does not or is not known. */
export function explainRoute(route: GeneratedRoute): { why: string; but: string | null; stretch: string | null } | null {
  const fit = route.fit;
  if (!fit) return null;
  const w = t.routes.fit;
  const codes = new Set(fit.reasons);
  const { laps } = route.summary;
  const shape = laps
    ? w.laps(laps.count, formatKm(laps.lapM))
    : codes.has("passes_start")
      ? w.passesStart
      : route.shape === "out_and_back"
        ? w.outAndBack
        : w.loop;
  // For fast work "flat" was judged on the fast stretch only: say so when the rest is not flat.
  const { ascentM, distanceM } = route.summary;
  const flatAll = ascentM != null && ascentM / (distanceM / 1000) <= FIT_RULES.flatPerKm;
  const good = ORDER.filter((c) => codes.has(c)).slice(0, 3).map((c) => (c === "flat" && !flatAll ? w.flatStretch : w.good[c as keyof typeof w.good]));
  const cautions = CAUTION.filter((c) => codes.has(c)).slice(0, 2).map((c) => w.but[c as keyof typeof w.but]);
  return {
    why: `${capital(good.length ? `${shape} ${list(good)}` : shape)}.`,
    but: cautions.length ? `${capital(list(cautions))}.` : null,
    stretch: fit.stretch ? w.stretch(kmMark(fit.stretch.fromM), kmMark(fit.stretch.toM)) : null,
  };
}

const kmMark = (m: number) => (m / 1000).toLocaleString("ca-ES", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
