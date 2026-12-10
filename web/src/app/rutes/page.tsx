"use client";

import { Suspense, useState } from "react";
import dynamic from "next/dynamic";
import { useSearchParams } from "next/navigation";
import { Download, Flag, Loader2, LocateFixed, MapPin, Mountain, SlidersHorizontal, Sparkles } from "lucide-react";
import {
  GPX_MIME_TYPE,
  ROUTE_PROFILES,
  gpxFileName,
  routeToGpx,
  type DataQualityFlag,
  type ElevationPreference,
  type GeneratedRoute,
  type LatLng,
  type RouteProfile,
  type RouteRequest,
  type RouteShape,
  type SurfaceClass,
} from "@stride/routing";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { isDemoMode } from "@/lib/config";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { LoadingState, PageTitle } from "@/components/stride/states";
import { formatDuration, formatKm, parseDuration } from "@/lib/format";

const RouteMap = dynamic(() => import("@/components/stride/route-map").then((m) => m.RouteMap), {
  ssr: false,
  loading: () => <div className="h-[48vh] min-h-80 w-full animate-pulse bg-surface-2" />,
});

interface ApiResult {
  routes: GeneratedRoute[];
  notes: string[];
  demo?: { label: string; park: string; note: string };
}
interface ApiError {
  code: string;
  message: string;
}

const SURFACE_ORDER: SurfaceClass[] = ["paved", "compacted", "unpaved", "other", "unknown"];
const SURFACE_COLOR: Record<SurfaceClass, string> = {
  paved: "bg-foreground",
  compacted: "bg-foreground/60",
  unpaved: "bg-foreground/35",
  other: "bg-foreground/20",
  unknown: "bg-muted-foreground/30",
};

function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <fieldset>
      <legend className="mb-1.5 text-sm font-medium">{label}</legend>
      <div className="grid gap-1 rounded-xl bg-surface-2 p-1" style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0,1fr))` }}>
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            aria-pressed={value === o.value}
            onClick={() => onChange(o.value)}
            className={cn(
              "min-h-10 rounded-lg px-1 text-xs font-medium transition",
              value === o.value ? "bg-card font-semibold shadow-sm ring-1 ring-border" : "text-muted-foreground",
            )}
          >
            {o.label}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

function SurfaceBar({ route }: { route: GeneratedRoute }) {
  const s = route.summary.surface;
  if (!s) return <p className="text-xs text-muted-foreground">{t.routes.quality.surface_data_missing}</p>;
  const parts = SURFACE_ORDER.filter((k) => s.ratios[k] > 0.005);
  return (
    <div>
      <div className="flex h-2.5 overflow-hidden rounded-full" role="img" aria-label={parts.map((k) => `${t.routes.surfaces[k]} ${Math.round(s.ratios[k] * 100)}%`).join(", ")}>
        {parts.map((k) => (
          <span key={k} className={SURFACE_COLOR[k]} style={{ width: `${s.ratios[k] * 100}%` }} />
        ))}
      </div>
      <ul className="mt-1 flex flex-wrap gap-x-3 text-[11px] text-muted-foreground">
        {parts.map((k) => (
          <li key={k} className="flex items-center gap-1">
            <span className={cn("inline-block size-2 rounded-full", SURFACE_COLOR[k])} />
            {t.routes.surfaces[k]} {Math.round(s.ratios[k] * 100)}%
          </li>
        ))}
      </ul>
    </div>
  );
}

function downloadGpx(route: GeneratedRoute, demo: boolean) {
  const name = `${demo ? "Stride demo" : "Stride"} ${formatKm(route.summary.distanceM)}`;
  const gpx = routeToGpx(route.geometry, {
    name,
    description: demo ? `${t.routes.demoLabel}. ${t.routes.demoNote}` : t.routes.safety,
    attribution: route.attribution,
  });
  const blob = new Blob([gpx], { type: GPX_MIME_TYPE });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = gpxFileName(name, new Date());
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function RoutesInner() {
  const params = useSearchParams();
  const prefDistance = Number(params.get("distancia"));
  const prefProfile = params.get("perfil") as RouteProfile | null;
  const fromSession = Number.isFinite(prefDistance) && prefDistance > 0;

  const [profile, setProfile] = useState<RouteProfile>(prefProfile && ROUTE_PROFILES.includes(prefProfile) ? prefProfile : "run_urban");
  const [mode, setMode] = useState<"distance" | "duration">("distance");
  const [distanceKm, setDistanceKm] = useState(fromSession ? String(Math.round(prefDistance / 100) / 10).replace(".", ",") : "8");
  const [duration, setDuration] = useState("45");
  const [pace, setPace] = useState("5:45");
  const [shape, setShape] = useState<RouteShape>("loop");
  const [elevation, setElevation] = useState<ElevationPreference>("any");
  const [alternatives, setAlternatives] = useState(2);
  // Location is kept in memory only — never persisted.
  const [start, setStart] = useState<LatLng | null>(null);
  const [end, setEnd] = useState<LatLng | null>(null);
  const [picking, setPicking] = useState<"start" | "end">("start");
  const [locating, setLocating] = useState(false);
  const [seed, setSeed] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ApiResult | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  function requestMyLocation() {
    // Geolocation is requested only after this explicit tap.
    if (!("geolocation" in navigator)) return setError(t.routes.locationError);
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setStart({ lat: pos.coords.latitude, lng: pos.coords.longitude });
        setLocating(false);
      },
      () => {
        setError(t.routes.locationError);
        setLocating(false);
      },
      { enableHighAccuracy: true, timeout: 10_000, maximumAge: 60_000 },
    );
  }

  function buildRequest(nextSeed: number): RouteRequest | string {
    const s = start ?? (isDemoMode ? { lat: 41.3881, lng: 2.1873 } : null);
    if (!s) return t.routes.noStart;
    if (shape === "point_to_point" && !end) return t.routes.noEnd;
    const req: RouteRequest = { profile, shape, start: s, elevation, alternatives, seed: nextSeed };
    if (shape === "point_to_point" && end) req.end = end;
    if (mode === "distance") {
      const km = Number(distanceKm.replace(",", "."));
      if (shape !== "point_to_point" || distanceKm.trim()) {
        if (!Number.isFinite(km) || km <= 0) return t.activities.invalid;
        req.targetDistanceM = Math.round(km * 1000);
      }
    } else {
      const d = parseDuration(duration);
      const p = parseDuration(pace);
      if (!d || !p) return t.activities.invalid;
      req.targetDurationS = d;
      req.paceSecPerKm = p;
    }
    return req;
  }

  async function generate(nextSeed = seed) {
    const req = buildRequest(nextSeed);
    if (typeof req === "string") return setError(req);
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/routes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(req),
        cache: "no-store",
      });
      const body = (await res.json()) as ApiResult | ApiError;
      if (!res.ok || !("routes" in body)) {
        setResult(null);
        setError(("message" in body && body.message) || t.routes.error);
        return;
      }
      setResult(body);
      setSelectedId(body.routes[0]?.id ?? null);
    } catch {
      setError(t.routes.error);
    } finally {
      setBusy(false);
    }
  }

  const demo = result?.demo != null;

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">{t.routes.intro}</p>
      {isDemoMode && (
        <p className="rounded-2xl bg-accent/90 p-3 text-xs leading-relaxed text-accent-foreground" role="note">
          <strong>{t.routes.demoLabel}.</strong> {t.routes.demoNote}
        </p>
      )}

      {/* Full-bleed map with floating controls */}
      <div className="-mx-4">
        <RouteMap
          start={start}
          end={end}
          routes={(result?.routes ?? []).map((r) => ({ id: r.id, geometry: r.geometry }))}
          selectedId={selectedId}
          onPick={(p) => (picking === "start" ? setStart(p) : setEnd(p))}
          className="h-[48vh] min-h-80 rounded-none border-x-0"
        >
          <div className="pointer-events-none absolute inset-x-0 top-0 z-10 flex items-start justify-between gap-2 p-3" role="group" aria-label={t.routes.mapControls}>
            <div className="pointer-events-auto flex flex-wrap gap-1.5">
              <button
                type="button"
                aria-pressed={picking === "start"}
                onClick={() => setPicking("start")}
                className={cn(
                  "inline-flex min-h-10 items-center gap-1.5 rounded-full px-3.5 text-xs font-bold shadow-lg backdrop-blur-md transition",
                  picking === "start" ? "bg-foreground text-background" : "bg-card/90 text-foreground",
                )}
              >
                <MapPin className="size-4" aria-hidden /> {t.routes.pickStart}
              </button>
              {shape === "point_to_point" && (
                <button
                  type="button"
                  aria-pressed={picking === "end"}
                  onClick={() => setPicking("end")}
                  className={cn(
                    "inline-flex min-h-10 items-center gap-1.5 rounded-full px-3.5 text-xs font-bold shadow-lg backdrop-blur-md transition",
                    picking === "end" ? "bg-foreground text-background" : "bg-card/90 text-foreground",
                  )}
                >
                  <Flag className="size-4" aria-hidden /> {t.routes.pickEnd}
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={requestMyLocation}
              disabled={locating}
              aria-label={locating ? t.routes.locating : t.routes.useLocation}
              title={t.routes.useLocation}
              className="pointer-events-auto flex size-11 shrink-0 items-center justify-center rounded-full bg-card/90 text-foreground shadow-lg backdrop-blur-md disabled:opacity-60"
            >
              <LocateFixed className={cn("size-5", locating && "animate-pulse")} aria-hidden />
            </button>
          </div>
          <div className="pointer-events-none absolute inset-x-0 bottom-6 z-10 flex justify-center px-4">
            <Button
              type="button"
              size="lg"
              className="pointer-events-auto h-12 rounded-full px-6 text-base shadow-xl"
              disabled={busy}
              onClick={() => void generate()}
              data-testid="generate-routes"
            >
              {busy ? <Loader2 className="animate-spin" aria-hidden /> : <Sparkles aria-hidden />}
              {busy ? t.routes.generating : t.routes.generate}
            </Button>
          </div>
        </RouteMap>
      </div>
      <p className="text-xs text-muted-foreground">
        {picking === "start" ? t.routes.tapStart : t.routes.tapEnd} · {t.routes.privacy}
      </p>
      {error && (
        <p role="alert" className="rounded-2xl border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">
          {error}
        </p>
      )}

      {busy && (
        <div className="flex gap-3 overflow-hidden" role="status" aria-label={t.routes.generating}>
          {[0, 1].map((i) => (
            <div key={i} className="h-56 w-[84%] shrink-0 animate-pulse rounded-[1.5rem] bg-surface-2" />
          ))}
        </div>
      )}

      {result && !busy && (
        <section aria-label={t.routes.results} className="space-y-2" data-testid="route-results">
          <div className="flex items-baseline justify-between">
            <h2 className="text-lg font-bold tracking-tight">{t.routes.results}</h2>
            {result.routes.length > 1 && <p className="text-xs text-muted-foreground">{t.routes.swipeHint}</p>}
          </div>
          {result.notes.length > 0 && <p className="text-xs text-muted-foreground">{result.notes.join(" ")}</p>}
          <ul className="no-scrollbar -mx-4 flex snap-x snap-mandatory gap-3 overflow-x-auto scroll-smooth px-4 pb-2">
            {result.routes.map((r) => (
              <li
                key={r.id}
                className={cn(
                  "w-[84%] shrink-0 snap-center overflow-hidden rounded-[1.5rem] border bg-card p-4 shadow-(--shadow-card) transition",
                  r.id === selectedId ? "border-type-race/70 ring-2 ring-type-race/40" : "border-border",
                )}
                data-testid="route-card"
              >
                <div className="flex items-center justify-between gap-2">
                  <p className="flex items-center gap-2 text-sm font-bold">
                    <span className="flex size-7 items-center justify-center rounded-full bg-type-race/15 text-xs text-type-race tabular">{r.rank}</span>
                    {t.routes.profiles[r.profile]}
                  </p>
                  {demo && <span className="rounded-full bg-accent px-2 py-0.5 text-[10px] font-bold text-accent-foreground">{t.routes.demoLabel}</span>}
                </div>
                <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2 tabular">
                  <div className="col-span-2">
                    <dt className="eyebrow">{t.routes.distance}</dt>
                    <dd className="num-display text-[2.1rem]" data-testid="route-distance">
                      {formatKm(r.summary.distanceM, 2)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[10px] font-semibold text-muted-foreground uppercase">{t.routes.ascent}</dt>
                    <dd className="flex items-center gap-1 font-bold">
                      <Mountain className="size-3.5 text-muted-foreground" aria-hidden />
                      {r.summary.ascentM == null ? "—" : `${Math.round(r.summary.ascentM)} m`}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[10px] font-semibold text-muted-foreground uppercase">{t.routes.estimated}</dt>
                    <dd className="font-bold">{formatDuration(r.summary.estimatedDurationS)}</dd>
                  </div>
                  <div className="col-span-2">
                    <dt className="text-[10px] font-semibold text-muted-foreground uppercase">{t.routes.deviation}</dt>
                    <dd className="font-bold">
                      {r.summary.deviationPct == null ? "—" : `${r.summary.deviationPct > 0 ? "+" : ""}${r.summary.deviationPct.toFixed(1)} %`}
                    </dd>
                  </div>
                </dl>
                <div className="mt-3">
                  <p className="mb-1 text-[10px] font-semibold text-muted-foreground uppercase">{t.routes.surface}</p>
                  <SurfaceBar route={r} />
                </div>
                {(r.summary.dataQuality.length > 0 || r.warnings.length > 0) && (
                  <ul className="mt-2 space-y-0.5 text-xs text-amber-800 dark:text-amber-300">
                    {r.summary.dataQuality.map((f: DataQualityFlag) => (
                      <li key={f}>⚠ {t.routes.quality[f] ?? f}</li>
                    ))}
                    {r.warnings
                      .filter((w) => !r.summary.dataQuality.includes(w.code as DataQualityFlag))
                      .map((w) => (
                        <li key={w.code}>⚠ {t.routes.quality[w.code as DataQualityFlag] ?? w.code.replaceAll("_", " ")}</li>
                      ))}
                  </ul>
                )}
                <div className="mt-3 grid grid-cols-2 gap-2">
                  <Button variant="secondary" size="lg" onClick={() => setSelectedId(r.id)}>
                    {t.routes.select}
                  </Button>
                  <Button size="lg" onClick={() => downloadGpx(r, demo)} data-testid="download-gpx">
                    <Download aria-hidden /> {t.routes.gpx}
                  </Button>
                </div>
              </li>
            ))}
          </ul>
          <Button
            variant="ghost"
            className="w-full"
            onClick={() => {
              const next = seed + 1;
              setSeed(next);
              void generate(next);
            }}
          >
            {t.routes.regenerate}
          </Button>
          <p className="text-xs text-muted-foreground" data-testid="route-safety">{t.routes.safety}</p>
          {result.routes[0] && <p className="text-[11px] text-muted-foreground">{result.routes[0].attribution}</p>}
        </section>
      )}

      <section className="surface space-y-4 rounded-[1.5rem] p-4" aria-labelledby="route-settings">
        <h2 id="route-settings" className="flex items-center gap-2 text-base font-bold tracking-tight">
          <SlidersHorizontal className="size-4 text-muted-foreground" aria-hidden /> {t.routes.settings}
        </h2>
        <div className="space-y-1.5">
          <Label htmlFor="rt-profile">{t.routes.profile}</Label>
          <select
            id="rt-profile"
            className="h-12 w-full rounded-xl border border-input bg-background px-2 text-sm"
            value={profile}
            onChange={(e) => setProfile(e.target.value as RouteProfile)}
          >
            {ROUTE_PROFILES.map((p) => (
              <option key={p} value={p}>{t.routes.profiles[p]}</option>
            ))}
          </select>
        </div>

        <Segmented
          label={t.routes.target}
          value={mode}
          onChange={setMode}
          options={[
            { value: "distance", label: t.routes.byDistance },
            { value: "duration", label: t.routes.byDuration },
          ]}
        />
        {mode === "distance" ? (
          <div className="space-y-1.5">
            <Label htmlFor="rt-dist">{t.routes.distanceKm}</Label>
            <Input id="rt-dist" inputMode="decimal" className="h-12 rounded-xl" value={distanceKm} onChange={(e) => setDistanceKm(e.target.value)} />
            {fromSession && <p className="text-xs text-muted-foreground">{t.routes.fromSession}</p>}
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="rt-dur">{t.routes.duration}</Label>
              <Input id="rt-dur" inputMode="numeric" className="h-12 rounded-xl" value={duration} onChange={(e) => setDuration(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="rt-pace">{t.routes.pace}</Label>
              <Input id="rt-pace" inputMode="numeric" className="h-12 rounded-xl" value={pace} onChange={(e) => setPace(e.target.value)} />
            </div>
          </div>
        )}

        <Segmented
          label={t.routes.shape}
          value={shape}
          onChange={(v) => {
            setShape(v);
            if (v !== "point_to_point") {
              setEnd(null);
              setPicking("start");
            }
          }}
          options={(["loop", "out_and_back", "point_to_point"] as const).map((v) => ({ value: v, label: t.routes.shapes[v] }))}
        />
        <Segmented
          label={t.routes.elevation}
          value={elevation}
          onChange={setElevation}
          options={(["flat", "any", "hilly"] as const).map((v) => ({ value: v, label: t.routes.elevations[v] }))}
        />
        <Segmented
          label={t.routes.alternatives}
          value={String(alternatives) as "1" | "2" | "3"}
          onChange={(v) => setAlternatives(Number(v))}
          options={(["1", "2", "3"] as const).map((v) => ({ value: v, label: v }))}
        />
      </section>
    </div>
  );
}

export default function RoutesPage() {
  return (
    <>
      <PageTitle>{t.routes.title}</PageTitle>
      <Suspense fallback={<LoadingState />}>
        <RoutesInner />
      </Suspense>
    </>
  );
}
