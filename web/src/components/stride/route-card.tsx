"use client";

import { Heart, Share } from "lucide-react";
import { toast } from "sonner";
import { GPX_MIME_TYPE, gpxFileName, pointAt, routeToGpx, type DataQualityFlag, type GeneratedRoute, type SurfaceClass } from "@stride/routing";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { formatDuration, formatKm } from "@/lib/format";
import { explainRoute } from "@/lib/routes/explain";
import { HIGHLIGHT_COLOR } from "./route-map";

const SURFACE_ORDER: SurfaceClass[] = ["paved", "compacted", "unpaved", "other", "unknown"];
const SURFACE_COLOR: Record<SurfaceClass, string> = {
  paved: "bg-foreground",
  compacted: "bg-foreground/60",
  unpaved: "bg-foreground/35",
  other: "bg-foreground/20",
  unknown: "bg-muted-foreground/30",
};

function SurfaceBar({ route }: { route: GeneratedRoute }) {
  const s = route.summary.surface;
  if (!s) return <p className="text-xs text-muted-foreground">{t.routes.quality.surface_data_missing}</p>;
  const parts = SURFACE_ORDER.filter((k) => s.ratios[k] > 0.005);
  const label = (k: SurfaceClass) => `${t.routes.surfaces[k]} ${Math.round(s.ratios[k] * 100)} %`;
  return (
    <div>
      <div className="flex h-2 overflow-hidden rounded-full" role="img" aria-label={parts.map(label).join(", ")}>
        {parts.map((k) => (
          <span key={k} className={SURFACE_COLOR[k]} style={{ width: `${s.ratios[k] * 100}%` }} />
        ))}
      </div>
      <ul className="mt-1 flex flex-wrap gap-x-3 text-[11px] text-muted-foreground">
        {parts.map((k) => (
          <li key={k} className="flex items-center gap-1">
            <span className={cn("inline-block size-2 rounded-full", SURFACE_COLOR[k])} /> {label(k)}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** GPX of the route, with the start and end of the fast part as named points. */
export function routeGpx(route: GeneratedRoute, demo: boolean): { name: string; gpx: string } {
  const name = `${demo ? "Stride demo" : "Stride"} ${formatKm(route.summary.distanceM)}`;
  const stretch = route.fit?.stretch;
  const from = stretch && pointAt(route.geometry, stretch.fromM);
  const to = stretch && pointAt(route.geometry, stretch.toM);
  return {
    name,
    gpx: routeToGpx(route.geometry, {
      name,
      description: demo ? `${t.routes.demoLabel}. ${t.routes.demoNote}` : t.routes.safety,
      attribution: route.attribution,
      waypoints: from && to ? [{ ...from, name: t.routes.workStart }, { ...to, name: t.routes.workEnd }] : [],
    }),
  };
}

/** Phones: the share sheet, where the watch app is one tap away. Elsewhere: a download. */
async function sendGpx(route: GeneratedRoute, demo: boolean): Promise<void> {
  const { name, gpx } = routeGpx(route, demo);
  const fileName = gpxFileName(name, new Date());
  const touch = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
  if (touch && typeof navigator.canShare === "function") {
    const file = new File([gpx], fileName, { type: GPX_MIME_TYPE });
    if (navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file] });
        return;
      } catch (e) {
        if ((e as Error)?.name === "AbortError") return; // closed by the runner
      }
    }
  }
  const url = URL.createObjectURL(new Blob([gpx], { type: GPX_MIME_TYPE }));
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

const oneDecimal = (n: number) => n.toLocaleString("ca-ES", { maximumFractionDigits: 1 });

export function RouteCard({
  route,
  demo,
  selected,
  kept,
  onSelect,
  onToggleKept,
}: {
  route: GeneratedRoute;
  demo: boolean;
  selected: boolean;
  kept: boolean;
  onSelect: () => void;
  onToggleKept: () => void;
}) {
  const s = route.summary;
  const why = explainRoute(route);
  // Already said in the sentence: do not repeat it as a warning.
  const said = new Set(["repeated_segments", "major_roads_present", "discouraged_way", "surface_unknown_high", "elevation_missing"]);
  const flags = [...new Set<string>([...s.dataQuality, ...route.warnings.map((w) => w.code)])].filter((f) => !(why && said.has(f)));
  const labels = flags.map((f) => t.routes.quality[f as DataQualityFlag]).filter(Boolean);
  return (
    <li
      className={cn(
        "w-[88%] shrink-0 snap-center rounded-[1.5rem] border bg-card p-4 shadow-(--shadow-card) transition only:w-full",
        selected ? "border-foreground" : "border-border",
      )}
      data-testid="route-card"
      aria-current={selected || undefined}
      onClick={onSelect}
    >
      {demo && <p className="mb-2 w-fit rounded-full bg-accent px-2 py-0.5 text-[10px] font-bold text-accent-foreground">{t.routes.demoLabel}</p>}
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="num-display text-[2.1rem] leading-none" data-testid="route-distance">
            {formatKm(s.distanceM)}
          </p>
          <p className="mt-1.5 text-sm text-muted-foreground tabular">
            {t.routes.ascent}: {s.ascentM == null ? t.routes.unknown.toLowerCase() : `${s.ascentM} m`}
            {s.estimatedDurationS != null && ` · ${formatDuration(s.estimatedDurationS)}`}
          </p>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            aria-pressed={kept}
            aria-label={kept ? t.routes.unsave : t.routes.save}
            data-testid="keep-route"
            onClick={(e) => {
              e.stopPropagation();
              onToggleKept();
            }}
            className="-mt-1.5 -mr-1.5 flex size-11 items-center justify-center rounded-full"
          >
            <Heart className={cn("size-5", kept && "fill-current")} aria-hidden />
          </button>
        </div>
      </div>
      {why && (
        <div className="mt-2 space-y-1 text-sm leading-snug" data-testid="route-why">
          <p>
            {why.why}
            {why.but && <span className="text-muted-foreground"> {why.but}</span>}
          </p>
          {why.stretch && (
            <p className="flex gap-2">
              <span className="mt-[0.45em] h-1 w-4 shrink-0 rounded-full" style={{ background: HIGHLIGHT_COLOR }} aria-hidden />
              {why.stretch}
            </p>
          )}
        </div>
      )}
      {labels.length > 0 && <p className="mt-2 text-xs text-muted-foreground">{labels.join(". ")}.</p>}
      <Button
        size="lg"
        className="mt-3 h-12 w-full text-base"
        data-testid="download-gpx"
        onClick={(e) => {
          e.stopPropagation();
          onSelect();
          sendGpx(route, demo).catch(() => toast.error(t.routes.gpxError));
        }}
      >
        <Share aria-hidden /> {t.routes.gpx}
      </Button>
      <details className="mt-2 text-sm" onClick={(e) => e.stopPropagation()}>
        <summary className="flex min-h-9 cursor-pointer items-center text-xs text-muted-foreground underline underline-offset-4">
          {t.routes.details}
        </summary>
        <div className="space-y-2 pb-1">
          <p className="text-xs text-muted-foreground tabular">
            {t.routes.turns}: {t.routes.turnsPerKm(oneDecimal(s.turnsPerKm))}
            {s.deviationPct != null && ` · ${t.routes.deviation}: ${s.deviationPct > 0 ? "+" : ""}${oneDecimal(s.deviationPct)} %`}
          </p>
          <SurfaceBar route={route} />
          <p className="text-xs text-muted-foreground">{t.routes.disclaimer}</p>
        </div>
      </details>
    </li>
  );
}
