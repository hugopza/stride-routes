-- ---------------------------------------------------------------------------
-- Stride v2 · 0007 · what is kept from a run's per-second recording
--   One row per run: splits per km and stretches of constant speed, computed by
--   packages/core/src/splits.ts. Never the recording itself, and never positions.
--   * status      ok · no_data (the source has none) · failed (try again another day)
--   * version     SPLITS_VERSION that computed it; source_key tells whether the run changed
--   * expires_at  retention deadline of the source (Strava); null = none
-- Additive and independent of 0004. Until it is applied the app hides the splits and
-- everything else works.
-- ---------------------------------------------------------------------------

create table if not exists public.activity_splits (
  activity_id uuid primary key,
  user_id     uuid not null references auth.users (id) on delete cascade,
  status      text not null check (status in ('ok', 'no_data', 'failed')),
  version     integer not null check (version > 0),
  source_key  text not null check (length(source_key) <= 100),
  detail      jsonb check (detail is null or (jsonb_typeof(detail) = 'object' and length(detail::text) <= 200000)),
  fetched_at  timestamptz not null default now(),
  expires_at  timestamptz,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  -- The run and its splits always belong to the same user, and go together.
  foreign key (activity_id, user_id) references public.activities (id, user_id) on delete cascade,
  check ((status = 'ok') = (detail is not null))
);
create index if not exists activity_splits_user_idx on public.activity_splits (user_id);

alter table public.activity_splits enable row level security;

drop trigger if exists activity_splits_updated_at on public.activity_splits;
create trigger activity_splits_updated_at before update on public.activity_splits
  for each row execute function public.set_updated_at();

drop policy if exists activity_splits_own on public.activity_splits;
create policy activity_splits_own on public.activity_splits for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

revoke all on public.activity_splits from public, anon, authenticated;
grant select, insert, update, delete on public.activity_splits to authenticated;
grant all on public.activity_splits to service_role;
