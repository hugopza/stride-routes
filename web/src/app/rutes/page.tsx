"use client";

import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import { useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { Flag, Loader2, LocateFixed, MapPin } from "lucide-react";
import {
  ROUTE_PROFILES,
  isWorkPurpose,
  sliceRoute,
  type ElevationPreference,
  type GeneratedRoute,
  type LatLng,
  type RequestedShape,
  type RouteProfile,
  type RoutePurpose,
  type RouteRequest,
} from "@stride/routing";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { isDemoMode } from "@/lib/config";
import { browserStore } from "@/lib/repo/storage";
import { getBrowserSupabase } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { LoadingState, PageTitle, WithData } from "@/components/stride/states";
import { RouteCard } from "@/components/stride/route-card";
import { FavouriteRow, Segmented, WatchHelp } from "@/components/stride/route-extras";
import { formatKm, parseDuration } from "@/lib/format";
import { parseSessionRoute } from "@/lib/routes/session-route";
import { forgetStart, readStart, saveStart } from "@/lib/routes/start-memory";
import { AccountFavourites, DeviceFavourites, matching, type FavouriteRoute, type FavouriteStore } from "@/lib/routes/favourites";

const RouteMap = dynamic(() => import("@/components/stride/route-map").then((m) => m.RouteMap), {
  ssr: false,
  loading: () => <div className="h-[44vh] min-h-72 w-full animate-pulse bg-surface-2" />,
});

/** Public park: in demo mode everything happens there. */
const DEMO_START: LatLng = { lat: 41.3881, lng: 2.1873 };
const PURPOSES = ["easy", "long", "quality", "intervals"] as const;
type ChosenPurpose = (typeof PURPOSES)[number];
const isChosen = (p: RoutePurpose): p is ChosenPurpose => (PURPOSES as readonly string[]).includes(p);

interface ApiResult {
  routes: GeneratedRoute[];
}
interface ApiFailure {
  message?: string;
  details?: { dominant?: string };
}
interface Failure {
  message: string;
  /** Nothing suits the session: an ordinary route can still be asked for. */
  unsuited?: boolean;
}

function RoutesInner() {
  const params = useSearchParams();
  const session = useMemo(() => parseSessionRoute(params), [params]);
  const device = useMemo(() => browserStore(), []);
  const favourites = useMemo<FavouriteStore>(() => {
    const local = new DeviceFavourites(device);
    const sb = isDemoMode ? null : getBrowserSupabase();
    return sb ? new AccountFavourites(sb, local) : local;
  }, [device]);

  const [purpose, setPurpose] = useState<RoutePurpose>(session?.purpose ?? "easy");
  const [profile, setProfile] = useState<RouteProfile>("run_urban");
  const [mode, setMode] = useState<"distance" | "duration">("distance");
  const [distanceKm, setDistanceKm] = useState(session ? String(Math.round(session.distanceM / 100) / 10).replace(".", ",") : "8");
  const [duration, setDuration] = useState("45");
  const [pace, setPace] = useState("5:45");
  const [shape, setShape] = useState<RequestedShape>("auto");
  const [elevation, setElevation] = useState<ElevationPreference>("any");
  const [halfway, setHalfway] = useState(false);
  // The start is only in memory unless the runner asks to remember it on this device.
  const [remembered, setRemembered] = useState<LatLng | null>(() => (isDemoMode ? null : readStart(device)));
  const [start, setStart] = useState<LatLng | null>(() => (isDemoMode ? DEMO_START : remembered));
  const [end, setEnd] = useState<LatLng | null>(null);
  const [picking, setPicking] = useState<"start" | "end">("start");
  const [locating, setLocating] = useState(false);
  const [seed, setSeed] = useState(0);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [routes, setRoutes] = useState<GeneratedRoute[] | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [kept, setKept] = useState<FavouriteRoute[]>([]);
  const [keptError, setKeptError] = useState(false);

  const loadKept = useCallback(
    () =>
      favourites.list().then(
        (l) => {
          setKept(l);
          setKeptError(false);
        },
        () => setKeptError(true),
      ),
    [favourites],
  );
  useEffect(() => void loadKept(), [loadKept]);

  function buildRequest(from: LatLng, nextSeed: number, as: RoutePurpose): RouteRequest | string {
    if (shape === "point_to_point" && !end) return t.routes.noEnd;
    const running = profile === "run_urban" || profile === "run_trail";
    const req: RouteRequest = { profile, shape, start: from, elevation, alternatives: 2, seed: nextSeed, purpose: running ? as : "any" };
    if (shape === "point_to_point" && end) req.end = end;
    if (halfway && as === "long" && (shape === "auto" || shape === "loop")) req.passStartHalfway = true;
    // The blocks describe the session, not another purpose chosen by hand.
    if (session && as === session.purpose) {
      if (session.workM) req.workM = session.workM;
      if (session.warmupM) req.warmupM = session.warmupM;
    }
    if (mode === "distance") {
      const km = Number(distanceKm.replace(",", "."));
      if (!Number.isFinite(km) || km <= 0) return t.routes.badDistance;
      req.targetDistanceM = Math.round(km * 1000);
    } else {
      const d = parseDuration(duration);
      const p = parseDuration(pace);
      if (!d || !p) return t.routes.badDuration;
      req.targetDurationS = d;
      req.paceSecPerKm = p;
    }
    return req;
  }

  async function generate(from: LatLng, opts: { seed?: number; as?: RoutePurpose } = {}) {
    const req = buildRequest(from, opts.seed ?? seed, opts.as ?? purpose);
    if (typeof req === "string") return setFailure({ message: req });
    if (navigator.onLine === false) return setFailure({ message: t.routes.offline });
    setBusy(true);
    setFailure(null);
    setRoutes(null);
    try {
      const res = await fetch("/api/routes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(req),
        cache: "no-store",
      });
      const body = (await res.json()) as ApiResult | ApiFailure;
      if (!res.ok || !("routes" in body)) {
        const e = body as ApiFailure;
        return setFailure({ message: e.message || t.routes.error, unsuited: e.details?.dominant === "unsuited_for_session" });
      }
      setRoutes(body.routes);
      setSelectedId(body.routes[0]?.id ?? null);
    } catch {
      setFailure({ message: t.routes.error });
    } finally {
      setBusy(false);
    }
  }

  // One tap from the session: with a known start the search begins on its own, once.
  useEffect(() => {
    if (!session || !start) return;
    const id = setTimeout(() => void generate(start), 0);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only on arrival
  }, []);

  function moveStart(p: LatLng) {
    setStart(p);
    setFailure(null);
    if (remembered && saveStart(device, p)) setRemembered(p);
  }

  /** The browser asks for permission only after this explicit tap. */
  function locate(thenSearch: boolean) {
    if (!("geolocation" in navigator)) return setFailure({ message: t.routes.locationError });
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const here = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        setLocating(false);
        moveStart(here);
        if (thenSearch) void generate(here);
      },
      (e) => {
        setLocating(false);
        setFailure({ message: e.code === 1 ? t.routes.locationDenied : t.routes.locationError });
      },
      { enableHighAccuracy: true, timeout: 10_000, maximumAge: 60_000 },
    );
  }

  function search() {
    if (!start) return locate(true);
    const next = routes ? seed + 1 : seed;
    setSeed(next);
    void generate(start, { seed: next });
  }

  function setRemember(on: boolean) {
    if (!on) {
      forgetStart(device);
      setRemembered(null);
      toast(t.routes.forgotten);
    } else if (start && saveStart(device, start)) setRemembered(start);
    else toast.error(t.routes.notRemembered);
  }

  async function toggleKept(route: GeneratedRoute) {
    try {
      if (kept.some((f) => f.key === route.id)) {
        await favourites.remove(route.id);
        toast(t.routes.removed);
      } else {
        const f = await favourites.save(route, session?.title ?? (isChosen(purpose) ? t.routes.purposes[purpose] : t.routes.profiles[route.profile]));
        toast(f.where === "account" ? t.routes.savedAccount : t.routes.savedDevice);
      }
      await loadKept();
    } catch (e) {
      toast.error((e as Error).message === "favourites-full" ? t.routes.saveFull : t.routes.saveError);
    }
  }

  async function removeKept(f: FavouriteRoute) {
    try {
      await favourites.remove(f.key);
      toast(t.routes.removed);
      await loadKept();
    } catch {
      toast.error(t.routes.saveError);
    }
  }

  function openKept(f: FavouriteRoute) {
    setFailure(null);
    setRoutes([f.route]);
    setStart(f.route.geometry[0]); // shown, not remembered
    setSelectedId(f.route.id);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  const wantedM = mode === "distance" ? Number(distanceKm.replace(",", ".")) * 1000 : NaN;
  const fits = session && Number.isFinite(wantedM) ? matching(kept, wantedM, purpose).filter((f) => !routes?.some((r) => r.id === f.key)) : [];
  const selected = routes?.find((r) => r.id === selectedId) ?? null;
  const highlight = useMemo(() => {
    const stretch = selected?.fit?.stretch;
    return selected && stretch ? sliceRoute(selected.geometry, stretch.fromM, stretch.toM) : null;
  }, [selected]);
  const mapRoutes = useMemo(() => (routes ?? []).map((r) => ({ id: r.id, geometry: r.geometry })), [routes]);
  const loopLike = shape === "auto" || shape === "loop";

  const distanceField = (
    <div className="space-y-1.5">
      <Label htmlFor="rt-dist">{t.routes.distanceKm}</Label>
      <Input id="rt-dist" inputMode="decimal" className="h-12 rounded-xl text-base" value={distanceKm} onChange={(e) => setDistanceKm(e.target.value)} />
    </div>
  );

  return (
    <div className="space-y-4">
      {session?.title && (
        <p className="text-sm text-muted-foreground" data-testid="route-session">
          {t.routes.forSession} <strong className="font-semibold text-foreground">{session.title}</strong> · {formatKm(session.distanceM)}
        </p>
      )}

      <div className="-mx-4">
        <RouteMap
          start={start}
          end={end}
          routes={mapRoutes}
          selectedId={selectedId}
          highlight={highlight}
          onPick={(p) => (picking === "end" ? setEnd(p) : moveStart(p))}
          className="h-[44vh] min-h-72 rounded-none border-x-0"
        >
          <div className="pointer-events-none absolute inset-x-0 top-0 z-10 flex items-start justify-between gap-2 p-3" role="group" aria-label={t.routes.mapControls}>
            <div className="pointer-events-auto flex flex-wrap gap-1.5">
              {shape === "point_to_point" &&
                (["start", "end"] as const).map((k) => (
                  <button
                    key={k}
                    type="button"
                    aria-pressed={picking === k}
                    onClick={() => setPicking(k)}
                    className={cn(
                      "inline-flex min-h-11 items-center gap-1.5 rounded-full px-3.5 text-xs font-bold shadow-lg",
                      picking === k ? "bg-foreground text-background" : "bg-card text-foreground",
                    )}
                  >
                    {k === "start" ? <MapPin className="size-4" aria-hidden /> : <Flag className="size-4" aria-hidden />}
                    {t.routes[k]}
                  </button>
                ))}
            </div>
            <button
              type="button"
              onClick={() => locate(false)}
              disabled={locating}
              aria-label={locating ? t.routes.locating : t.routes.useLocation}
              className="pointer-events-auto flex size-12 shrink-0 items-center justify-center rounded-full bg-card text-foreground shadow-lg disabled:opacity-60"
            >
              <LocateFixed className={cn("size-5", locating && "animate-pulse")} aria-hidden />
            </button>
          </div>
        </RouteMap>
      </div>

      {isDemoMode && (
        <p className="rounded-2xl bg-accent/90 p-3 text-xs leading-relaxed text-accent-foreground" role="note">
          <strong>{t.routes.demoLabel}.</strong> {t.routes.demoNote}
        </p>
      )}

      {picking === "end" && shape === "point_to_point" && !end ? (
        <p className="text-sm text-muted-foreground">{t.routes.tapEnd}</p>
      ) : (
        !start && <p className="text-sm text-muted-foreground">{t.routes.tapStart}</p>
      )}

      {failure && (
        <div role="alert" className="space-y-3 rounded-2xl border border-destructive/40 bg-destructive/5 p-3 text-sm">
          <p>{failure.message}</p>
          {failure.unsuited && start && (
            <Button variant="secondary" size="lg" className="h-11" onClick={() => void generate(start, { as: "any" })}>
              {t.routes.anyRoute}
            </Button>
          )}
        </div>
      )}

      {busy && (
        <div role="status" className="flex h-44 items-center justify-center gap-2 rounded-[1.5rem] bg-surface-2 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" aria-hidden /> {t.routes.generating}
        </div>
      )}

      {routes && !busy && (
        <section aria-label={t.routes.results} className="space-y-3" data-testid="route-results">
          <ul
            className="no-scrollbar -mx-4 flex snap-x snap-mandatory items-start gap-3 overflow-x-auto px-4 pb-1"
            onScroll={(e) => {
              // The card in view is the one drawn on the map.
              const ul = e.currentTarget;
              const step = (ul.scrollWidth - ul.clientWidth) / Math.max(1, routes.length - 1);
              const r = step > 0 ? routes[Math.round(ul.scrollLeft / step)] : undefined;
              if (r && r.id !== selectedId) setSelectedId(r.id);
            }}
          >
            {routes.map((r) => (
              <RouteCard
                key={r.id}
                route={r}
                demo={isDemoMode}
                selected={r.id === selectedId}
                kept={kept.some((f) => f.key === r.id)}
                onSelect={() => setSelectedId(r.id)}
                onToggleKept={() => void toggleKept(r)}
              />
            ))}
          </ul>
          <WatchHelp />
        </section>
      )}

      {fits.length > 0 && (
        <section className="surface rounded-[1.5rem] px-4 py-3" data-testid="kept-fits">
          <h2 className="text-sm font-semibold">{t.routes.savedFits}</h2>
          <ul>
            {fits.slice(0, 3).map((f) => (
              <FavouriteRow key={f.key} f={f} onOpen={() => openKept(f)} onRemove={() => void removeKept(f)} />
            ))}
          </ul>
        </section>
      )}

      <section className="space-y-4" aria-label={t.routes.purpose}>
        {!session && (
          <>
            <Segmented
              label={t.routes.purpose}
              value={isChosen(purpose) ? purpose : null}
              onChange={setPurpose}
              options={PURPOSES.map((v) => ({ value: v, label: t.routes.purposes[v] }))}
            />
            {mode === "distance" && distanceField}
          </>
        )}
        <Button
          type="button"
          size="lg"
          variant={routes ? "secondary" : "default"}
          className="h-12 w-full text-base"
          disabled={busy || locating}
          data-testid="generate-routes"
          onClick={search}
        >
          {locating ? t.routes.locating : routes ? t.routes.regenerate : t.routes.generate}
        </Button>
        {start && !isDemoMode && (
          <label className="flex items-start justify-between gap-3 text-sm">
            <span>
              {t.routes.remember}
              <span className="mt-0.5 block text-xs text-muted-foreground">{t.routes.rememberHint}</span>
            </span>
            <Switch checked={remembered != null} onCheckedChange={setRemember} data-testid="remember-start" />
          </label>
        )}
      </section>

      <details className="surface rounded-[1.5rem] px-4">
        <summary className="flex min-h-12 cursor-pointer items-center text-sm font-medium" data-testid="route-more">
          {t.routes.settings}
        </summary>
        <div className="space-y-4 pb-4">
          {session && mode === "distance" && distanceField}
          {purpose === "long" && loopLike && (
            <label className="flex min-h-11 items-center justify-between gap-3 text-sm">
              {t.routes.halfway}
              <Switch checked={halfway} onCheckedChange={setHalfway} data-testid="route-halfway" />
            </label>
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
            options={(["auto", "loop", "out_and_back", "point_to_point"] as const).map((v) => ({ value: v, label: t.routes.shapes[v] }))}
          />
          {!isWorkPurpose(purpose) && (
            <Segmented
              label={t.routes.elevation}
              value={elevation}
              onChange={setElevation}
              options={(["flat", "any", "hilly"] as const).map((v) => ({ value: v, label: t.routes.elevations[v] }))}
            />
          )}
          <Segmented
            label={t.routes.target}
            value={mode}
            onChange={setMode}
            options={[
              { value: "distance", label: t.routes.byDistance },
              { value: "duration", label: t.routes.byDuration },
            ]}
          />
          {mode === "duration" && (
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="rt-dur">{t.routes.duration}</Label>
                <Input id="rt-dur" inputMode="numeric" className="h-12 rounded-xl text-base" value={duration} onChange={(e) => setDuration(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="rt-pace">{t.routes.pace}</Label>
                <Input id="rt-pace" inputMode="numeric" className="h-12 rounded-xl text-base" value={pace} onChange={(e) => setPace(e.target.value)} />
              </div>
            </div>
          )}
          <div className="space-y-1.5">
            <Label htmlFor="rt-profile">{t.routes.profile}</Label>
            <select
              id="rt-profile"
              className="h-12 w-full rounded-xl border border-input bg-background px-2 text-base"
              value={profile}
              onChange={(e) => setProfile(e.target.value as RouteProfile)}
            >
              {ROUTE_PROFILES.map((p) => (
                <option key={p} value={p}>
                  {t.routes.profiles[p]}
                </option>
              ))}
            </select>
          </div>
        </div>
      </details>

      {(kept.length > 0 || keptError) && (
        <details className="surface rounded-[1.5rem] px-4" data-testid="kept-routes">
          <summary className="flex min-h-12 cursor-pointer items-center text-sm font-medium">
            {t.routes.saved}
            {kept.length > 0 && ` (${kept.length})`}
          </summary>
          {keptError && <p className="pb-3 text-sm text-muted-foreground">{t.routes.savedError}</p>}
          <ul className="pb-2">
            {kept.map((f) => (
              <FavouriteRow key={f.key} f={f} onOpen={() => openKept(f)} onRemove={() => void removeKept(f)} />
            ))}
          </ul>
        </details>
      )}

      <div className="space-y-1 text-xs text-muted-foreground">
        <p data-testid="route-safety">{t.routes.safety}</p>
        {!isDemoMode && <p>{t.routes.privacy}</p>}
        {routes?.[0] && <p>{routes[0].attribution}</p>}
      </div>
    </div>
  );
}

export default function RoutesPage() {
  return (
    <>
      <PageTitle>{t.routes.title}</PageTitle>
      <Suspense fallback={<LoadingState />}>
        {/* One instance per account: the start point in memory never outlives its session. */}
        <WithData>{(data) => <RoutesInner key={data.decisionScope} />}</WithData>
      </Suspense>
    </>
  );
}
