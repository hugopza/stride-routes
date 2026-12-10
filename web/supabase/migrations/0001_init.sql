-- Stride v2 — initial schema
-- Every private table:
--   * user_id uuid not null references auth.users on delete cascade
--   * created_at / updated_at (trigger-maintained)
--   * RLS enabled with select/insert/update/delete policies (auth.uid() = user_id)
--   * unique (id, user_id) so children can use composite FKs (id, user_id):
--     a child row can never point at another user's parent.
-- Units: metres, seconds, bpm. Missing values are NULL (never 0).

set check_function_bodies = off;

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create or replace function public.forbid_update()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception '% rows are immutable', tg_table_name using errcode = '42501';
end;
$$;

-- ---------------------------------------------------------------------------
-- profiles (1:1 with auth.users)
-- ---------------------------------------------------------------------------
create table public.profiles (
  user_id      uuid primary key references auth.users (id) on delete cascade,
  display_name text check (char_length(display_name) <= 80),
  timezone     text not null default 'Europe/Madrid',
  locale       text not null default 'ca' check (locale in ('ca', 'es', 'en')),
  birth_year   smallint check (birth_year between 1900 and 2100),
  max_hr       smallint check (max_hr between 100 and 250),
  resting_hr   smallint check (resting_hr between 25 and 120),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

-- Create an empty profile on signup.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (user_id) values (new.id) on conflict do nothing;
  insert into public.preferences (user_id) values (new.id) on conflict do nothing;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- races / goals
-- ---------------------------------------------------------------------------
create table public.races (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references auth.users (id) on delete cascade,
  name          text not null check (char_length(name) between 1 and 120),
  start_local   timestamp not null,            -- wall clock in `timezone`
  timezone      text not null default 'Europe/Madrid',
  distance_m    numeric(9, 1) not null check (distance_m > 0),
  goal_time_sec integer check (goal_time_sec > 0),
  notes         text,
  is_primary    boolean not null default false,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (id, user_id)
);
create unique index races_one_primary_per_user on public.races (user_id) where is_primary;

-- ---------------------------------------------------------------------------
-- availability / preferences
-- ---------------------------------------------------------------------------
create table public.availability (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users (id) on delete cascade,
  weekday     smallint not null check (weekday between 0 and 6), -- 0 = Monday
  available   boolean not null default true,
  max_minutes smallint check (max_minutes > 0),
  gym         boolean not null default false,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (user_id, weekday),
  unique (id, user_id)
);

create table public.preferences (
  user_id               uuid primary key references auth.users (id) on delete cascade,
  long_run_weekday      smallint not null default 6 check (long_run_weekday between 0 and 6),
  run_days_per_week     smallint not null default 4 check (run_days_per_week between 1 and 7),
  gym_sessions_per_week smallint not null default 1 check (gym_sessions_per_week between 0 and 7),
  theme                 text not null default 'system' check (theme in ('system', 'light', 'dark')),
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- source_connections (Strava etc.). Token columns are NEVER readable by
-- client roles (column privileges below); only the service role (backend)
-- reads/writes them. Encryption happens in the backend (key_version tracks
-- the key used); these are placeholders until the Strava policy is verified.
-- ---------------------------------------------------------------------------
create table public.source_connections (
  id                      uuid primary key default gen_random_uuid(),
  user_id                 uuid not null references auth.users (id) on delete cascade,
  provider                text not null check (provider in ('strava')),
  status                  text not null default 'pending'
                            check (status in ('pending', 'active', 'revoked', 'error')),
  external_athlete_id     text,
  scopes                  text[] not null default '{}',
  access_token_encrypted  bytea,
  refresh_token_encrypted bytea,
  token_expires_at        timestamptz,
  key_version             smallint,
  last_synced_at          timestamptz,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),
  unique (user_id, provider),
  unique (id, user_id)
);

-- ---------------------------------------------------------------------------
-- activities (+ laps). Provenance keeps API vs manual vs demo separate.
-- Dedupe: (user_id, provenance, external_id) is unique when external_id set.
-- ---------------------------------------------------------------------------
create table public.activities (
  id               uuid primary key default gen_random_uuid(),
  user_id          uuid not null references auth.users (id) on delete cascade,
  provenance       text not null check (provenance in ('manual', 'strava', 'demo')),
  external_id      text,
  sport            text not null default 'run' check (sport in ('run', 'gym', 'other')),
  start_local      timestamp not null,
  timezone         text not null default 'Europe/Madrid',
  distance_m       numeric(9, 1) check (distance_m > 0),
  moving_time_sec  integer check (moving_time_sec > 0),
  elapsed_time_sec integer check (elapsed_time_sec > 0),
  avg_hr           smallint check (avg_hr between 25 and 250),
  max_hr           smallint check (max_hr between 25 and 250),
  rpe_min          numeric(3, 1) check (rpe_min between 1 and 10),
  rpe_max          numeric(3, 1) check (rpe_max between 1 and 10),
  notes            text check (char_length(notes) <= 2000),
  deleted_at       timestamptz,                 -- soft delete (e.g. source deletion webhook)
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint activities_rpe_range check (rpe_max is null or (rpe_min is not null and rpe_max >= rpe_min)),
  constraint activities_external_required check (provenance = 'manual' or external_id is not null),
  unique (user_id, provenance, external_id),
  unique (id, user_id)
);
create index activities_user_start_idx on public.activities (user_id, start_local desc);

create table public.activity_laps (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null references auth.users (id) on delete cascade,
  activity_id     uuid not null,
  lap_index       smallint not null check (lap_index >= 0),
  distance_m      numeric(9, 1) check (distance_m > 0),
  moving_time_sec integer check (moving_time_sec > 0),
  avg_hr          smallint check (avg_hr between 25 and 250),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (activity_id, lap_index),
  unique (id, user_id),
  foreign key (activity_id, user_id) references public.activities (id, user_id) on delete cascade
);

-- ---------------------------------------------------------------------------
-- check-ins & gym
-- ---------------------------------------------------------------------------
create table public.manual_checkins (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users (id) on delete cascade,
  date        date not null,
  kind        text not null check (kind in ('pre', 'post')),
  feeling     smallint check (feeling between 1 and 5),
  reasons     text[] not null default '{}'
                check (reasons <@ array['legs', 'tired', 'sleep', 'niggle', 'other']::text[]),
  pain        boolean not null default false,
  pain_note   text check (char_length(pain_note) <= 500),
  rpe         smallint check (rpe between 1 and 10),
  activity_id uuid,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (id, user_id),
  foreign key (activity_id, user_id) references public.activities (id, user_id) on delete set null (activity_id)
);
create index manual_checkins_user_date_idx on public.manual_checkins (user_id, date desc);

-- ---------------------------------------------------------------------------
-- workouts (templates) / rule versions / plans
-- ---------------------------------------------------------------------------
create table public.workouts (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users (id) on delete cascade,
  type        text not null check (type in ('easy', 'long', 'tempo', 'intervals', 'recovery', 'gym', 'rest')),
  title       text not null,
  description text,
  structure   jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (id, user_id)
);

create table public.rule_versions (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users (id) on delete cascade,
  version     text not null,
  params      jsonb not null,
  source_note text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (user_id, version),
  unique (id, user_id)
);

create table public.plan_versions (
  id                uuid primary key default gen_random_uuid(),
  user_id           uuid not null references auth.users (id) on delete cascade,
  version           integer not null check (version > 0),
  status            text not null default 'active' check (status in ('active', 'superseded', 'reverted')),
  reason            text not null,
  engine_version    text not null,
  rule_version_id   uuid,
  parent_version_id uuid,
  race_id           uuid,
  reverted_at       timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  unique (user_id, version),
  unique (id, user_id),
  foreign key (rule_version_id, user_id) references public.rule_versions (id, user_id),
  foreign key (parent_version_id, user_id) references public.plan_versions (id, user_id),
  foreign key (race_id, user_id) references public.races (id, user_id) on delete set null (race_id)
);

create table public.plan_items (
  id                  uuid primary key default gen_random_uuid(),
  user_id             uuid not null references auth.users (id) on delete cascade,
  plan_version_id     uuid not null,
  client_key          text,                       -- stable key from the engine
  date                date not null,
  type                text not null check (type in ('easy', 'long', 'tempo', 'intervals', 'recovery', 'gym', 'rest')),
  title               text not null,
  target_distance_m   numeric(9, 1) check (target_distance_m > 0),
  target_duration_sec integer check (target_duration_sec > 0),
  pace_min_sec_per_km integer check (pace_min_sec_per_km > 0),
  pace_max_sec_per_km integer check (pace_max_sec_per_km > 0),
  description         text not null default '',
  reason              text not null default '',
  phase               text not null check (phase in ('base', 'build', 'specific', 'taper', 'race')),
  status              text not null default 'planned'
                        check (status in ('planned', 'done', 'modified', 'missed', 'rescheduled', 'skipped')),
  is_key              boolean not null default false,
  workout_id          uuid,
  rescheduled_from    date,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  unique (id, user_id),
  foreign key (plan_version_id, user_id) references public.plan_versions (id, user_id) on delete cascade,
  foreign key (workout_id, user_id) references public.workouts (id, user_id) on delete set null (workout_id)
);
-- At most one active plan version per user.
create unique index plan_versions_one_active_per_user on public.plan_versions (user_id) where status = 'active';

create index plan_items_version_date_idx on public.plan_items (plan_version_id, date);

create table public.gym_sessions (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references auth.users (id) on delete cascade,
  date         date not null,
  duration_sec integer check (duration_sec > 0),
  rpe          smallint check (rpe between 1 and 10),
  notes        text check (char_length(notes) <= 2000),
  plan_item_id uuid,
  activity_id  uuid,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (id, user_id),
  foreign key (plan_item_id, user_id) references public.plan_items (id, user_id) on delete set null (plan_item_id),
  foreign key (activity_id, user_id) references public.activities (id, user_id) on delete set null (activity_id)
);

create table public.activity_matches (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references auth.users (id) on delete cascade,
  activity_id  uuid not null,
  plan_item_id uuid not null,
  method       text not null check (method in ('auto', 'manual')),
  score        numeric(4, 3) check (score between 0 and 1),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (activity_id, plan_item_id),
  unique (id, user_id),
  foreign key (activity_id, user_id) references public.activities (id, user_id) on delete cascade,
  foreign key (plan_item_id, user_id) references public.plan_items (id, user_id) on delete cascade
);

-- ---------------------------------------------------------------------------
-- derived snapshots
-- ---------------------------------------------------------------------------
create table public.fitness_snapshots (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid not null references auth.users (id) on delete cascade,
  as_of          date not null,
  metrics        jsonb not null,
  engine_version text not null,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  unique (user_id, as_of, engine_version),
  unique (id, user_id)
);

-- Immutable: an update trigger rejects every change (delete allowed for data erasure).
create table public.prediction_snapshots (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null references auth.users (id) on delete cascade,
  distance_m      numeric(9, 1) not null check (distance_m > 0),
  estimate_sec    integer not null check (estimate_sec > 0),
  low_sec         integer not null check (low_sec > 0),
  high_sec        integer not null check (high_sec > 0),
  confidence      text not null check (confidence in ('low', 'medium', 'high')),
  basis           text not null,
  engine_version  text not null,
  rule_version_id uuid,
  inputs_hash     text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint prediction_range check (low_sec <= estimate_sec and estimate_sec <= high_sec),
  unique (id, user_id),
  foreign key (rule_version_id, user_id) references public.rule_versions (id, user_id)
);

create table public.change_log (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references auth.users (id) on delete cascade,
  entity     text not null,
  entity_id  uuid,
  action     text not null check (action in ('create', 'update', 'delete', 'adapt', 'undo')),
  reason     text,
  before     jsonb,
  after      jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, user_id)
);

-- ---------------------------------------------------------------------------
-- routes
-- ---------------------------------------------------------------------------
create table public.routes (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references auth.users (id) on delete cascade,
  name       text not null check (char_length(name) between 1 and 120),
  distance_m numeric(9, 1) check (distance_m > 0),
  geometry   jsonb,                         -- GeoJSON LineString
  params     jsonb not null default '{}'::jsonb,
  provider   text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, user_id)
);

create table public.route_favorites (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references auth.users (id) on delete cascade,
  route_id   uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, route_id),
  unique (id, user_id),
  foreign key (route_id, user_id) references public.routes (id, user_id) on delete cascade
);

-- ---------------------------------------------------------------------------
-- sync jobs
-- ---------------------------------------------------------------------------
create table public.sync_jobs (
  id                   uuid primary key default gen_random_uuid(),
  user_id              uuid not null references auth.users (id) on delete cascade,
  source_connection_id uuid,
  kind                 text not null check (kind in ('backfill', 'incremental', 'webhook', 'delete')),
  status               text not null default 'queued'
                         check (status in ('queued', 'running', 'done', 'failed', 'cancelled')),
  attempts             smallint not null default 0,
  last_error           text,
  cursor               jsonb,
  scheduled_at         timestamptz not null default now(),
  started_at           timestamptz,
  finished_at          timestamptz,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  unique (id, user_id),
  foreign key (source_connection_id, user_id) references public.source_connections (id, user_id) on delete cascade
);

-- ---------------------------------------------------------------------------
-- Triggers, RLS, policies and indexes for every private table
-- ---------------------------------------------------------------------------
do $$
declare
  t text;
  private_tables text[] := array[
    'profiles', 'races', 'availability', 'preferences', 'source_connections',
    'activities', 'activity_laps', 'manual_checkins', 'gym_sessions', 'workouts',
    'plan_versions', 'plan_items', 'activity_matches', 'fitness_snapshots',
    'prediction_snapshots', 'rule_versions', 'change_log', 'routes',
    'route_favorites', 'sync_jobs'
  ];
begin
  foreach t in array private_tables loop
    execute format('alter table public.%I enable row level security', t);
    execute format(
      'create trigger %I before update on public.%I for each row execute function public.set_updated_at()',
      t || '_updated_at', t);
    execute format(
      'create policy %I on public.%I for select to authenticated using ((select auth.uid()) = user_id)',
      t || '_select_own', t);
    execute format(
      'create policy %I on public.%I for insert to authenticated with check ((select auth.uid()) = user_id)',
      t || '_insert_own', t);
    execute format(
      'create policy %I on public.%I for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id)',
      t || '_update_own', t);
    execute format(
      'create policy %I on public.%I for delete to authenticated using ((select auth.uid()) = user_id)',
      t || '_delete_own', t);
    if t not in ('profiles', 'preferences') then
      execute format('create index if not exists %I on public.%I (user_id)', t || '_user_id_idx', t);
    end if;
    -- Explicit privileges (do not rely on project default grants):
    -- anon gets nothing; authenticated gets only row-level CRUD (no TRUNCATE,
    -- REFERENCES or TRIGGER); service_role (backend only) gets full access.
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    if t = 'prediction_snapshots' then
      -- immutable: no UPDATE privilege at all (trigger is defence in depth)
      execute format('grant select, insert, delete on public.%I to authenticated', t);
    elsif t <> 'source_connections' then
      execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    end if;
    execute format('grant all on public.%I to service_role', t);
  end loop;
end;
$$;

-- prediction snapshots are immutable
create trigger prediction_snapshots_immutable
  before update on public.prediction_snapshots
  for each row execute function public.forbid_update();

-- source_connections: clients may see status/metadata and disconnect (delete),
-- but never read or write token material. The backend uses the service role.
-- (All privileges were revoked in the loop above; this is the column allowlist.)
grant select (id, user_id, provider, status, external_athlete_id, scopes,
              token_expires_at, last_synced_at, created_at, updated_at)
  on public.source_connections to authenticated;
grant delete on public.source_connections to authenticated;

-- signup hook (after all referenced tables exist)
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();
