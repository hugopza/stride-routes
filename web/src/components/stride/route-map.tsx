"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import "maplibre-gl/dist/maplibre-gl.css";
import type { Map as MlMap, Marker as MlMarker, GeoJSONSource } from "maplibre-gl";
import type { LatLng } from "@stride/routing";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";

export const OPENFREEMAP_STYLE = "https://tiles.openfreemap.org/styles/liberty";
/** Marks the fast part of a route on the map and in its card. */
export const HIGHLIGHT_COLOR = "#e5484d";
const DEFAULT_CENTER: LatLng = { lat: 41.3881, lng: 2.1873 }; // public park (demo anchor)

export interface MapRoute {
  id: string;
  geometry: LatLng[];
}

interface Props {
  start: LatLng | null;
  end: LatLng | null;
  routes: MapRoute[];
  selectedId: string | null;
  /** Part of the selected route to mark (where the hard work goes). */
  highlight?: LatLng[] | null;
  onPick?: (p: LatLng) => void;
  /** Extra classes for the map surface (e.g. full-bleed height). */
  className?: string;
  /** Overlay content rendered on top of the map (floating controls). */
  children?: ReactNode;
}

function lineFeature(r: MapRoute, selected: boolean) {
  return {
    type: "Feature" as const,
    properties: { id: r.id, selected: selected ? 1 : 0 },
    geometry: { type: "LineString" as const, coordinates: r.geometry.map((p) => [p.lng, p.lat]) },
  };
}

/**
 * MapLibre GL map with the OpenFreeMap style. Loaded only in the browser.
 * Attribution: the style's own (OpenFreeMap / OpenMapTiles / OSM) plus
 * openrouteservice, always visible in the line under the map.
 */
export function RouteMap({ start, end, routes, selectedId, highlight, onPick, className, children }: Props) {
  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MlMap | null>(null);
  const markers = useRef<{ start?: MlMarker; end?: MlMarker }>({});
  const mlRef = useRef<typeof import("maplibre-gl") | null>(null);
  const pickRef = useRef(onPick);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    pickRef.current = onPick;
  }, [onPick]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const ml = await import("maplibre-gl");
        if (cancelled || !container.current) return;
        ml.setWorkerUrl("/maplibre/maplibre-gl-worker.mjs");
        mlRef.current = ml;
        const map = new ml.Map({
          container: container.current,
          style: OPENFREEMAP_STYLE,
          center: [DEFAULT_CENTER.lng, DEFAULT_CENTER.lat],
          zoom: 13,
          attributionControl: false, // shown in full, with links, right under the map
        });
        map.on("click", (e) => pickRef.current?.({ lat: e.lngLat.lat, lng: e.lngLat.lng }));
        map.on("load", () => {
          map.addSource("routes", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
          map.addLayer({
            id: "routes-other",
            type: "line",
            source: "routes",
            filter: ["==", ["get", "selected"], 0],
            paint: { "line-color": "#6b6b6b", "line-width": 3, "line-opacity": 0.55 },
            layout: { "line-cap": "round", "line-join": "round" },
          });
          map.addLayer({
            id: "routes-casing",
            type: "line",
            source: "routes",
            filter: ["==", ["get", "selected"], 1],
            paint: { "line-color": "#ffffff", "line-width": 9 },
            layout: { "line-cap": "round", "line-join": "round" },
          });
          map.addLayer({
            id: "routes-selected",
            type: "line",
            source: "routes",
            filter: ["==", ["get", "selected"], 1],
            paint: { "line-color": "#111111", "line-width": 5 },
            layout: { "line-cap": "round", "line-join": "round" },
          });
          map.addSource("highlight", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
          map.addLayer({
            id: "route-highlight",
            type: "line",
            source: "highlight",
            paint: { "line-color": HIGHLIGHT_COLOR, "line-width": 5 },
            layout: { "line-cap": "round", "line-join": "round" },
          });
          setReady(true);
        });
        mapRef.current = map;
      } catch {
        if (!cancelled) setFailed(true);
      }
    })();
    return () => {
      cancelled = true;
      mapRef.current?.remove();
      mapRef.current = null;
    };
  }, []);

  // Routes
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    const src = map.getSource("routes") as GeoJSONSource | undefined;
    src?.setData({ type: "FeatureCollection", features: routes.map((r) => lineFeature(r, r.id === selectedId)) });
    const sel = routes.find((r) => r.id === selectedId) ?? routes[0];
    if (sel && sel.geometry.length > 1 && mlRef.current) {
      const b = new mlRef.current.LngLatBounds();
      sel.geometry.forEach((p) => b.extend([p.lng, p.lat]));
      map.fitBounds(b, { padding: 40, duration: 400 });
    }
  }, [routes, selectedId, ready]);

  useEffect(() => {
    const src = ready ? (mapRef.current?.getSource("highlight") as GeoJSONSource | undefined) : undefined;
    src?.setData({ type: "FeatureCollection", features: highlight && highlight.length > 1 ? [lineFeature({ id: "highlight", geometry: highlight }, true)] : [] });
  }, [highlight, ready]);

  // Start / end markers
  useEffect(() => {
    const map = mapRef.current;
    const ml = mlRef.current;
    if (!map || !ml || !ready) return;
    for (const [k, p, color] of [
      ["start", start, "#111111"],
      ["end", end, "#6b6b6b"],
    ] as const) {
      const existing = markers.current[k];
      if (!p) {
        existing?.remove();
        markers.current[k] = undefined;
        continue;
      }
      if (existing) existing.setLngLat([p.lng, p.lat]);
      else markers.current[k] = new ml.Marker({ color }).setLngLat([p.lng, p.lat]).addTo(map);
    }
    // A new start that is out of sight (remembered or located): go there.
    if (start && !map.getBounds().contains([start.lng, start.lat])) map.jumpTo({ center: [start.lng, start.lat], zoom: 14 });
  }, [start, end, ready]);

  return (
    <div className="space-y-1">
      <div className="relative">
        <div
          ref={container}
          className={cn("h-72 w-full overflow-hidden rounded-xl border bg-muted", className)}
          role="application"
          aria-label="Mapa de rutes"
          data-testid="route-map"
        >
          {failed && <p className="p-4 text-sm text-muted-foreground">{t.routes.mapUnavailable}</p>}
        </div>
        {children}
      </div>
      {/* Always-visible attribution (also shown inside the map control). */}
      <p className="px-4 text-[11px] text-muted-foreground" data-testid="map-attribution">
        ©{" "}
        <a className="underline" href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">
          OpenStreetMap contributors
        </a>{" "}
        ·{" "}
        <a className="underline" href="https://openfreemap.org" target="_blank" rel="noreferrer">
          OpenFreeMap
        </a>{" "}
        ·{" "}
        <a className="underline" href="https://openrouteservice.org/" target="_blank" rel="noreferrer">
          openrouteservice
        </a>
      </p>
    </div>
  );
}
