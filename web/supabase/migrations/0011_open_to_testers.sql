-- ---------------------------------------------------------------------------
-- Stride v2 · 0011 · other people can use the app
--   * intervals_connections  each person's own Intervals.icu key, encrypted by the
--     server (AES-256-GCM, bound to the user id). The database never holds the key
--     in clear and the encryption key is only in the server environment.
--   * route_usage + take_route_quota()  route searches per person and day, so that
--     one person cannot use up the shared openrouteservice quota
--   * delete_my_account()  erases the caller's account and, by cascade, all their data
-- Additive: changes no existing table or row. Until it is applied the app offers no
-- personal connections, limits routes in memory and cannot delete accounts.
-- ---------------------------------------------------------------------------

create table if not exists public.intervals_connections (
  user_id       uuid primary key references auth.users (id) on delete cascade,
  key_encrypted text not null check (length(key_encrypted) between 20 and 1000),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
alter table public.intervals_connections enable row level security;

drop trigger if exists intervals_connections_updated_at on public.intervals_connections;
create trigger intervals_connections_updated_at before update on public.intervals_connections
  for each row execute function public.set_updated_at();

drop policy if exists intervals_connections_own on public.intervals_connections;
create policy intervals_connections_own on public.intervals_connections for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

revoke all on public.intervals_connections from public, anon, authenticated;
grant select, insert, update, delete on public.intervals_connections to authenticated;
grant all on public.intervals_connections to service_role;

-- ---------------------------------------------------------------------------
-- Written only by the function below: nobody can reset their own count.
create table if not exists public.route_usage (
  user_id uuid not null references auth.users (id) on delete cascade,
  day     date not null,
  used    integer not null default 0 check (used >= 0),
  primary key (user_id, day)
);
create index if not exists route_usage_day_idx on public.route_usage (day);
alter table public.route_usage enable row level security;

drop policy if exists route_usage_own on public.route_usage;
create policy route_usage_own on public.route_usage for select to authenticated
  using ((select auth.uid()) = user_id);

revoke all on public.route_usage from public, anon, authenticated;
grant select on public.route_usage to authenticated;
grant all on public.route_usage to service_role;

-- 'ok', 'person' (the caller's share is used up) or 'everyone' (the shared one is).
-- The limits live here and not in the arguments: the function can be called directly.
-- One search is at most 8 requests, so 150 searches stay below the 2,000 a day of the free plan.
create or replace function public.take_route_quota()
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  per_person constant integer := 30;
  everyone   constant integer := 150;
  who   uuid := (select auth.uid());
  today date := (now() at time zone 'Europe/Madrid')::date;
  mine  integer;
begin
  if who is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  -- One at a time, so that two searches at once cannot both take the last place.
  perform pg_advisory_xact_lock(hashtext('stride.route_usage'));
  delete from public.route_usage where day < today - 7;
  select u.used into mine from public.route_usage u where u.user_id = who and u.day = today;
  if coalesce(mine, 0) >= per_person then
    return 'person';
  end if;
  if (select coalesce(sum(u.used), 0) from public.route_usage u where u.day = today) >= everyone then
    return 'everyone';
  end if;
  insert into public.route_usage as u (user_id, day, used) values (who, today, 1)
    on conflict (user_id, day) do update set used = u.used + 1;
  return 'ok';
end;
$$;
revoke all on function public.take_route_quota() from public, anon, authenticated;
grant execute on function public.take_route_quota() to authenticated;

-- ---------------------------------------------------------------------------
-- Every private table references auth.users with "on delete cascade".
create or replace function public.delete_my_account()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  who uuid := (select auth.uid());
begin
  if who is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  delete from auth.users where id = who;
end;
$$;
revoke all on function public.delete_my_account() from public, anon, authenticated;
grant execute on function public.delete_my_account() to authenticated;
