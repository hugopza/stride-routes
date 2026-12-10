/**
 * Attribution that MUST be shown next to any map / route produced with this package
 * and embedded in exported GPX files.
 *
 * - OpenStreetMap data is ODbL: credit "© OpenStreetMap contributors" + link to the copyright page.
 * - openrouteservice (HeiGIT) asks for "© openrouteservice.org by HeiGIT".
 *   Exact ToS wording still has to be verified by the owner (see docs/adr/0002-routing-provider.md).
 */
export const OSM_ATTRIBUTION = "© OpenStreetMap contributors (ODbL)";
export const OSM_COPYRIGHT_URL = "https://www.openstreetmap.org/copyright";
export const ORS_ATTRIBUTION = "© openrouteservice.org by HeiGIT";
export const ORS_URL = "https://openrouteservice.org/";

/** Single-line attribution string for UI and GPX metadata. */
export const ROUTING_ATTRIBUTION = `Routing ${ORS_ATTRIBUTION} | Map data ${OSM_ATTRIBUTION}`;

export const ROUTING_ATTRIBUTION_LINKS = [
  { label: "OpenStreetMap contributors", href: OSM_COPYRIGHT_URL },
  { label: "openrouteservice", href: ORS_URL },
] as const;

/** Non-guarantee disclaimer the UI should display with generated routes. */
export const ROUTE_SAFETY_DISCLAIMER =
  "Routes are generated automatically from OpenStreetMap data. Access, safety and current conditions are not guaranteed: always follow local signage and rules.";
