"use client";

import { Suspense, useState } from "react";
import dynamic from "next/dynamic";
import { useSearchParams } from "next/navigation";
import { Download, LocateFixed, MapPin } from "lucide-react";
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
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { LoadingState, PageTitle } from "@/components/stride/states";
import { formatDuration, formatKm, parseDuration } from "@/lib/format";

const RouteMap = dynamic(() => import("@/components/stride/route-map").then((m) => m.RouteMap), {
  ssr: false,
  loading: () => <div className="h-72 w-full animate-pulse rounded-xl bg-muted" />,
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
  paved: "bg-slate-500",
  compacted: "bg-amber-500",
  unpaved: "bg-lime-700",
  other: "bg-violet-400",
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
      <div className="grid gap-1 rounded-xl bg-muted p-1" style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0,1fr))` }}>
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            aria-pressed={value === o.value}
            onClick={() => onChange(o.value)}
            className={cn(
              "min-h-10 rounded-lg px-1 text-xs font-medium transition",
              value === o.value ? "bg-background shadow-sm" : "text-muted-foreground",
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
        <p className="rounded-lg bg-accent p-3 text-sm text-accent-foreground" role="note">
          <strong>{t.routes.demoLabel}.</strong> {t.routes.demoNote}
        </p>
      )}

      <Card>
        <CardContent className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="rt-profile">{t.routes.profile}</Label>
            <select
              id="rt-profile"
              className="h-11 w-full rounded-lg border border-input bg-background px-2 text-sm"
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
              <Input id="rt-dist" inputMode="decimal" className="h-11" value={distanceKm} onChange={(e) => setDistanceKm(e.target.value)} />
              {fromSession && <p className="text-xs text-muted-foreground">{t.routes.fromSession}</p>}
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="rt-dur">{t.routes.duration}</Label>
                <Input id="rt-dur" inputMode="numeric" className="h-11" value={duration} onChange={(e) => setDuration(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="rt-pace">{t.routes.pace}</Label>
                <Input id="rt-pace" inputMode="numeric" className="h-11" value={pace} onChange={(e) => setPace(e.target.value)} />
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
        </CardContent>
      </Card>

      <Card>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant={picking === "start" ? "default" : "outline"} size="lg" onClick={() => setPicking("start")}>
              <MapPin aria-hidden /> {t.routes.pickStart}
            </Button>
            {shape === "point_to_point" && (
              <Button type="button" variant={picking === "end" ? "default" : "outline"} size="lg" onClick={() => setPicking("end")}>
                <MapPin aria-hidden /> {t.routes.pickEnd}
              </Button>
            )}
            <Button type="button" variant="outline" size="lg" onClick={requestMyLocation} disabled={locating}>
              <LocateFixed aria-hidden /> {locating ? t.routes.locating : t.routes.useLocation}
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            {picking === "start" ? t.routes.tapStart : t.routes.tapEnd} · {t.routes.privacy}
          </p>
          <RouteMap
            start={start}
            end={end}
            routes={(result?.routes ?? []).map((r) => ({ id: r.id, geometry: r.geometry }))}
            selectedId={selectedId}
            onPick={(p) => (picking === "start" ? setStart(p) : setEnd(p))}
          />
          <Button type="button" size="lg" className="h-12 w-full" disabled={busy} onClick={() => void generate()} data-testid="generate-routes">
            {busy ? t.routes.generating : t.routes.generate}
          </Button>
          {error && (
            <p role="alert" className="rounded-lg border border-destructive/30 p-3 text-sm text-destructive">
              {error}
            </p>
          )}
        </CardContent>
      </Card>

      {busy && <LoadingState label={t.routes.generating} />}

      {result && !busy && (
        <section aria-label={t.routes.results} className="space-y-3" data-testid="route-results">
          <h2 className="text-lg font-semibold">{t.routes.results}</h2>
          {result.notes.length > 0 && <p className="text-xs text-muted-foreground">{result.notes.join(" ")}</p>}
          {result.routes.map((r) => (
            <Card key={r.id} className={cn(r.id === selectedId && "ring-2 ring-primary")} data-testid="route-card">
              <CardHeader className="flex flex-row items-center justify-between">
                <CardTitle>
                  #{r.rank} · {t.routes.profiles[r.profile]}
                </CardTitle>
                {demo && (
                  <span className="rounded-full bg-accent px-2 py-0.5 text-xs font-medium text-accent-foreground">{t.routes.demoLabel}</span>
                )}
              </CardHeader>
              <CardContent className="space-y-3">
                <dl className="grid grid-cols-2 gap-2 text-sm tabular">
                  <div>
                    <dt className="text-xs text-muted-foreground">{t.routes.distance}</dt>
                    <dd className="text-lg font-semibold" data-testid="route-distance">{formatKm(r.summary.distanceM, 2)}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">{t.routes.deviation}</dt>
                    <dd className="text-lg font-semibold">
                      {r.summary.deviationPct == null ? "—" : `${r.summary.deviationPct > 0 ? "+" : ""}${r.summary.deviationPct.toFixed(1)} %`}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">{t.routes.ascent}</dt>
                    <dd>{r.summary.ascentM == null ? "—" : `${Math.round(r.summary.ascentM)} m`}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">{t.routes.estimated}</dt>
                    <dd>{formatDuration(r.summary.estimatedDurationS)}</dd>
                  </div>
                </dl>
                <div>
                  <p className="mb-1 text-xs text-muted-foreground">{t.routes.surface}</p>
                  <SurfaceBar route={r} />
                </div>
                {(r.summary.dataQuality.length > 0 || r.warnings.length > 0) && (
                  <ul className="space-y-0.5 text-xs text-amber-800 dark:text-amber-300">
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
                <div className="grid grid-cols-2 gap-2">
                  <Button variant="outline" size="lg" onClick={() => setSelectedId(r.id)}>
                    {t.routes.select}
                  </Button>
                  <Button size="lg" onClick={() => downloadGpx(r, demo)} data-testid="download-gpx">
                    <Download aria-hidden /> {t.routes.gpx}
                  </Button>
                </div>
              </CardContent>
            </Card>
          ))}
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
