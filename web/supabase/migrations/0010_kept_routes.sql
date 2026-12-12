-- ---------------------------------------------------------------------------
-- Stride v2 · 0010 · routes the runner keeps to run them again
--   One row per route and user. `route_key` is the fingerprint computed by
--   packages/routing, so saving the same route twice keeps one row.
--   * geometry  [[lng, lat, ele?], ...]: it contains the start point, hence private (RLS)
--   * details   summary, fit and attribution of the generated route
-- The legacy table `saved_routes` and the unused `routes` / `route_favorites` of 0001 are not touched. Additive and independent of the other
-- migrations. Until it is applied the app keeps favourites on the device.
-- ---------------------------------------------------------------------------

create table if not exists public.kept_routes (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references auth.users (id) on delete cascade,
  route_key  text not null check (length(route_key) between 1 and 100),
  name       text not null check (length(name) between 1 and 80),
  profile    text not null check (length(profile) <= 40),
  purpose    text not null default 'any' check (length(purpose) <= 40),
  distance_m integer not null check (distance_m > 0 and distance_m <= 200000),
  ascent_m   integer check (ascent_m >= 0),
  geometry   jsonb not null check (jsonb_typeof(geometry) = 'array' and length(geometry::text) <= 1500000),
  details    jsonb not null check (jsonb_typeof(details) = 'object' and length(details::text) <= 50000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, route_key)
);

alter table public.kept_routes enable row level security;

drop trigger if exists kept_routes_updated_at on public.kept_routes;
create trigger kept_routes_updated_at before update on public.kept_routes
  for each row execute function public.set_updated_at();

drop policy if exists kept_routes_own on public.kept_routes;
create policy kept_routes_own on public.kept_routes for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

revoke all on public.kept_routes from public, anon, authenticated;
grant select, insert, update, delete on public.kept_routes to authenticated;
grant all on public.kept_routes to service_role;
