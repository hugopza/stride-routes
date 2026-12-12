/**
 * GPX 1.1 export. Ported from legacy src/lib/gpx.ts (escapeXml, safeFilePart, polylineToGpx);
 * the Expo file-system/sharing part (exportPolylineAsGpx) is dropped: the web app serves the
 * string as an attachment / Blob download.
 *
 * Improvements: <ele> per point, <metadata> with OSM/ORS attribution (ODbL) and bounds,
 * XML-invalid control characters stripped, coordinates validated (no NaN / out of range),
 * deterministic file name from an injected date (no local clock).
 */
import { OSM_COPYRIGHT_URL, ROUTING_ATTRIBUTION } from "./attribution";
import { isFiniteLatLng } from "./geo";
import type { GeoPoint } from "./types";

// Characters not allowed in XML 1.0 (C0 controls except tab/LF/CR, lone surrogates, U+FFFE/U+FFFF).
const INVALID_XML_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

export function escapeXml(value: string): string {
  return value
    .replace(INVALID_XML_CHARS, "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

export function safeFilePart(value: string): string {
  const cleaned = value.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return cleaned.slice(0, 60) || "route";
}

/** e.g. "morning-loop-20261210-073000.gpx" (UTC components of the given date). */
export function gpxFileName(routeName: string, date: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  const ts = `${date.getUTCFullYear()}${p(date.getUTCMonth() + 1)}${p(date.getUTCDate())}-${p(date.getUTCHours())}${p(date.getUTCMinutes())}${p(date.getUTCSeconds())}`;
  return `${safeFilePart(routeName)}-${ts}.gpx`;
}

export interface GpxOptions {
  name: string;
  description?: string;
  /** Written to <metadata><time>. Omitted when not given (keeps output deterministic). */
  time?: Date;
  creator?: string;
  /** Defaults to ROUTING_ATTRIBUTION. */
  attribution?: string;
  /** Named points (e.g. where the hard work starts and ends). */
  waypoints?: ReadonlyArray<GeoPoint & { name: string }>;
}

export const GPX_MIME_TYPE = "application/gpx+xml";

/** Plausible elevation range on Earth (m). Values outside are omitted rather than emitted. */
export const GPX_ELEVATION_RANGE = { min: -12_000, max: 9_000 } as const;

/**
 * Serialize a coordinate as an xsd:decimal string valid for the GPX 1.1 schema:
 * latitude in [-90, 90], longitude in [-180, 180) — a value that rounds to 180 becomes -180.
 */
export function formatLat(lat: number): string {
  const s = lat.toFixed(6);
  return s === "-0.000000" ? "0.000000" : s;
}
export function formatLon(lon: number): string {
  let s = lon.toFixed(6);
  if (Number(s) >= 180) s = (Number(s) - 360).toFixed(6);
  if (Number(s) < -180) s = "-180.000000";
  return s === "-0.000000" ? "0.000000" : s;
}
/** Elevation as a plain decimal (never exponent notation), or null when absent / implausible. */
export function formatEle(ele: number | undefined): string | null {
  if (typeof ele !== "number" || !Number.isFinite(ele)) return null;
  if (ele < GPX_ELEVATION_RANGE.min || ele > GPX_ELEVATION_RANGE.max) return null;
  return ele.toFixed(1);
}

export function routeToGpx(geometry: readonly GeoPoint[], opts: GpxOptions): string {
  if (geometry.length < 2) throw new Error("GPX export needs at least 2 points.");
  geometry.forEach((p, i) => {
    if (!isFiniteLatLng(p)) throw new Error(`GPX export: invalid coordinate at index ${i}.`);
  });
  // Bounds are derived from the SERIALIZED values so they always contain every <trkpt>.
  const serialized = geometry.map((p) => ({ lat: formatLat(p.lat), lon: formatLon(p.lng), ele: formatEle(p.ele) }));
  let minLat = Infinity, minLon = Infinity, maxLat = -Infinity, maxLon = -Infinity;
  for (const p of serialized) {
    const la = Number(p.lat), lo = Number(p.lon);
    minLat = Math.min(minLat, la); maxLat = Math.max(maxLat, la);
    minLon = Math.min(minLon, lo); maxLon = Math.max(maxLon, lo);
  }
  const waypoints = opts.waypoints ?? [];
  for (const p of waypoints) {
    if (!isFiniteLatLng(p)) throw new Error("GPX export: invalid waypoint.");
    const la = Number(formatLat(p.lat)), lo = Number(formatLon(p.lng));
    minLat = Math.min(minLat, la); maxLat = Math.max(maxLat, la);
    minLon = Math.min(minLon, lo); maxLon = Math.max(maxLon, lo);
  }
  const attribution = opts.attribution ?? ROUTING_ATTRIBUTION;
  const year = (opts.time ?? new Date(0)).getUTCFullYear();
  const trkpts = serialized
    .map((p) => `      <trkpt lat="${p.lat}" lon="${p.lon}">${p.ele === null ? "" : `<ele>${p.ele}</ele>`}</trkpt>`)
    .join("\n");

  const lines = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<gpx version="1.1" creator="${escapeXml(opts.creator ?? "Stride")}" xmlns="http://www.topografix.com/GPX/1/1" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://www.topografix.com/GPX/1/1 http://www.topografix.com/GPX/1/1/gpx.xsd">`,
    `  <metadata>`,
    `    <name>${escapeXml(opts.name)}</name>`,
    ...(opts.description ? [`    <desc>${escapeXml(opts.description)}</desc>`] : []),
    ...(opts.time
      ? [`    <copyright author="OpenStreetMap contributors">`, `      <year>${year}</year>`, `      <license>${OSM_COPYRIGHT_URL}</license>`, `    </copyright>`]
      : [`    <copyright author="OpenStreetMap contributors">`, `      <license>${OSM_COPYRIGHT_URL}</license>`, `    </copyright>`]),
    `    <link href="${OSM_COPYRIGHT_URL}">`,
    `      <text>${escapeXml(attribution)}</text>`,
    `    </link>`,
    ...(opts.time ? [`    <time>${opts.time.toISOString()}</time>`] : []),
    `    <bounds minlat="${formatLat(minLat)}" minlon="${formatLon(minLon)}" maxlat="${formatLat(maxLat)}" maxlon="${formatLon(maxLon)}"/>`,
    `  </metadata>`,
    ...waypoints.map((p) => `  <wpt lat="${formatLat(p.lat)}" lon="${formatLon(p.lng)}"><name>${escapeXml(p.name)}</name></wpt>`),
    `  <trk>`,
    `    <name>${escapeXml(opts.name)}</name>`,
    `    <src>${escapeXml(attribution)}</src>`,
    `    <trkseg>`,
    trkpts,
    `    </trkseg>`,
    `  </trk>`,
    `</gpx>`,
    ``,
  ];
  return lines.join("\n");
}
