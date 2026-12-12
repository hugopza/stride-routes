-- ---------------------------------------------------------------------------
-- Stride v2 · 0005 · Intervals.icu activity sync
--   * activities.provenance accepts 'intervals'
--   * activity_sync_state: last sync per user and source (no secrets: the API
--     key lives in the server environment only)
-- Independent of 0004. Plain DDL, safe as a single transaction, deletes nothing.
-- ---------------------------------------------------------------------------

alter table public.activities drop constraint if exists activities_provenance_check;
alter table public.activities
  add constraint activities_provenance_check
    check (provenance in ('manual', 'strava', 'intervals', 'demo'));

create table if not exists public.activity_sync_state (
  user_id        uuid not null references auth.users (id) on delete cascade,
  provider       text not null check (provider in ('intervals')),
  last_synced_at timestamptz,
  needs_key      boolean not null default false,
  skipped_strava integer not null default 0 check (skipped_strava >= 0),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  primary key (user_id, provider)
);

alter table public.activity_sync_state enable row level security;

drop trigger if exists activity_sync_state_updated_at on public.activity_sync_state;
create trigger activity_sync_state_updated_at before update on public.activity_sync_state
  for each row execute function public.set_updated_at();

drop policy if exists activity_sync_state_own on public.activity_sync_state;
create policy activity_sync_state_own on public.activity_sync_state for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

revoke all on public.activity_sync_state from public, anon, authenticated;
grant select, insert, update, delete on public.activity_sync_state to authenticated;
grant all on public.activity_sync_state to service_role;
