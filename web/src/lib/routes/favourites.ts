import type { SupabaseClient } from "@supabase/supabase-js";
import type { GeneratedRoute, GeoPoint, RoutePurpose, RouteProfile } from "@stride/routing";
import { STORAGE_PREFIX, type KeyValueStore } from "@/lib/repo/storage";

/** A route kept to run it again. `key` is the engine's fingerprint: the same route is kept once. */
export interface FavouriteRoute {
  key: string;
  name: string;
  profile: RouteProfile;
  purpose: RoutePurpose;
  distanceM: number;
  ascentM: number | null;
  /** The route as it was generated, to show and export it without asking the provider again. */
  route: GeneratedRoute;
  createdAt: string;
  /** Where it is kept: the account, or only this device. */
  where: "account" | "device";
}

export interface FavouriteStore {
  list(): Promise<FavouriteRoute[]>;
  save(route: GeneratedRoute, name: string): Promise<FavouriteRoute>;
  remove(key: string): Promise<void>;
}

const MAX_DEVICE = 20;
const MAX_ACCOUNT = 100;
const DEVICE_KEY = `${STORAGE_PREFIX}route-favourites`;

type Row = Record<string, unknown>;

const compact = (g: GeoPoint[]): number[][] =>
  g.map((p) => [Math.round(p.lng * 1e6) / 1e6, Math.round(p.lat * 1e6) / 1e6, ...(p.ele === undefined ? [] : [Math.round(p.ele * 10) / 10])]);

function expand(v: unknown): GeoPoint[] | null {
  if (!Array.isArray(v) || v.length < 2) return null;
  const out: GeoPoint[] = [];
  for (const c of v) {
    if (!Array.isArray(c) || !Number.isFinite(c[0]) || !Number.isFinite(c[1])) return null;
    out.push({ lng: c[0], lat: c[1], ...(Number.isFinite(c[2]) ? { ele: c[2] } : {}) });
  }
  return out;
}

function toRow(route: GeneratedRoute, name: string, createdAt: string): Row {
  const { geometry, ...rest } = route;
  return {
    route_key: route.id,
    name: name.slice(0, 80),
    profile: route.profile,
    purpose: route.fit?.purpose ?? "any",
    distance_m: Math.round(route.summary.distanceM),
    ascent_m: route.summary.ascentM,
    geometry: compact(geometry),
    details: rest,
    created_at: createdAt,
  };
}

function fromRow(r: Row, where: FavouriteRoute["where"]): FavouriteRoute | null {
  const geometry = expand(r.geometry);
  const details = r.details as Omit<GeneratedRoute, "geometry"> | null;
  if (!geometry || !details?.summary || typeof r.route_key !== "string") return null;
  return {
    key: r.route_key,
    name: String(r.name ?? ""),
    profile: r.profile as RouteProfile,
    purpose: r.purpose as RoutePurpose,
    distanceM: Number(r.distance_m),
    ascentM: r.ascent_m == null ? null : Number(r.ascent_m),
    route: { ...details, id: r.route_key, rank: 1, geometry },
    createdAt: String(r.created_at),
    where,
  };
}

const keep = (rows: Row[], where: FavouriteRoute["where"]) => rows.map((r) => fromRow(r, where)).filter((f): f is FavouriteRoute => f !== null);

export class DeviceFavourites implements FavouriteStore {
  constructor(
    private readonly store: KeyValueStore,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private rows(): Row[] {
    try {
      const v = JSON.parse(this.store.get(DEVICE_KEY) ?? "[]") as unknown;
      return Array.isArray(v) ? (v as Row[]).filter((r) => r && typeof r === "object") : [];
    } catch {
      return [];
    }
  }
  async list() {
    return keep(this.rows(), "device");
  }
  async save(route: GeneratedRoute, name: string) {
    const others = this.rows().filter((r) => r.route_key !== route.id);
    if (others.length >= MAX_DEVICE) throw new Error("favourites-full");
    const row = toRow(route, name, this.now().toISOString());
    this.store.set(DEVICE_KEY, JSON.stringify([row, ...others]));
    return fromRow(row, "device")!;
  }
  async remove(key: string) {
    this.store.set(DEVICE_KEY, JSON.stringify(this.rows().filter((r) => r.route_key !== key)));
  }
}

/** PostgREST / Postgres codes for "that table does not exist (yet)". */
const isMissingTable = (e: { code?: string } | null) => e?.code === "PGRST205" || e?.code === "42P01";

/**
 * Favourites in the account (table `kept_routes`, migration 0010, RLS). Until the migration is
 * applied they are kept on the device, and both are listed together.
 */
export class AccountFavourites implements FavouriteStore {
  constructor(
    private readonly sb: SupabaseClient,
    private readonly device: FavouriteStore,
  ) {}

  async list() {
    const local = await this.device.list();
    const { data, error } = await this.sb.from("kept_routes").select("*").order("created_at", { ascending: false }).limit(MAX_ACCOUNT);
    if (error && isMissingTable(error)) return local;
    if (error) throw new Error("favourites-unavailable");
    const mine = keep((data ?? []) as Row[], "account");
    const keys = new Set(mine.map((f) => f.key));
    return [...mine, ...local.filter((f) => !keys.has(f.key))];
  }

  async save(route: GeneratedRoute, name: string) {
    const { data } = await this.sb.auth.getUser();
    if (!data.user) throw new Error("favourites-unavailable");
    const row = toRow(route, name, new Date().toISOString());
    const { error } = await this.sb.from("kept_routes").upsert({ ...row, user_id: data.user.id }, { onConflict: "user_id,route_key" });
    if (error && isMissingTable(error)) return this.device.save(route, name);
    if (error) throw new Error("favourites-unavailable");
    return fromRow(row, "account")!;
  }

  async remove(key: string) {
    await this.device.remove(key);
    const { error } = await this.sb.from("kept_routes").delete().eq("route_key", key);
    if (error && !isMissingTable(error)) throw new Error("favourites-unavailable");
  }
}

/** Favourites for a run of this length: within 10 % (at least 500 m), closest first. */
export function matching(favourites: FavouriteRoute[], distanceM: number, purpose: RoutePurpose): FavouriteRoute[] {
  const fast = (p: RoutePurpose) => p === "quality" || p === "intervals";
  const off = (f: FavouriteRoute) => Math.abs(f.distanceM - distanceM);
  return favourites
    .filter((f) => off(f) <= Math.max(500, distanceM * 0.1))
    // A route kept for an easy run was never checked for fast work.
    .filter((f) => !fast(purpose) || fast(f.purpose))
    .sort((a, b) => off(a) - off(b));
}
