-- Stride v2 · 0002 · @stride/core v0.2.0 integration
--
-- Adds the columns the web adapter needs to persist core data:
--   * activities.declared_effort         (race / test / controlled → core declaredEffort)
--   * manual_checkins safety fields      (SAFE-001 / SAFE-008 inputs and attestations)
--   * plan_versions.core (+ core_id, source, safety_key, rules_version)
--   * plan_items: 'race' type, 'post_race' phase, kind, blocked_by_safety
--   * prediction_snapshots: insufficient predictions + full core snapshot
-- RLS policies and grants from 0001 apply unchanged (they are per table).
-- Missing data stays NULL, never 0.

-- ── activities ───────────────────────────────────────────────────────────
alter table public.activities
  add column if not exists declared_effort text
    check (declared_effort in ('race', 'test', 'controlled'));

-- ── manual_checkins: safety inputs ───────────────────────────────────────
alter table public.manual_checkins
  add column if not exists pain_details jsonb
    check (pain_details is null or jsonb_typeof(pain_details) = 'object'),
  add column if not exists symptoms text[] not null default '{}'
    check (symptoms <@ array['chest_pain', 'dizziness', 'fainting', 'unusual_breathlessness',
                             'palpitations', 'confusion', 'seizure', 'collapse']::text[]),
  add column if not exists illness text[] not null default '{}'
    check (illness <@ array['fever', 'chills', 'body_aches', 'vomiting_diarrhoea',
                            'chest_cough', 'head_cold']::text[]),
  add column if not exists heat boolean not null default false,
  add column if not exists symptom_free boolean not null default false,
  add column if not exists medical_clearance boolean not null default false,
  add column if not exists walking_pain_free boolean not null default false,
  add column if not exists pain_free_run boolean not null default false;

alter table public.manual_checkins
  add constraint manual_checkins_pain_severity
    check (pain_details is null
           or pain_details->'severity' is null
           or jsonb_typeof(pain_details->'severity') = 'null'
           or ((pain_details->>'severity')::numeric between 0 and 10));

-- ── plan_versions: canonical core version ────────────────────────────────
alter table public.plan_versions
  add column if not exists core_id text,
  add column if not exists core jsonb,
  add column if not exists source text not null default 'auto' check (source in ('auto', 'user')),
  add column if not exists safety_key text,
  add column if not exists rules_version text;

create unique index if not exists plan_versions_core_id_key
  on public.plan_versions (user_id, core_id) where core_id is not null;

-- ── plan_items: core session kinds ───────────────────────────────────────
alter table public.plan_items drop constraint if exists plan_items_type_check;
alter table public.plan_items
  add constraint plan_items_type_check
    check (type in ('race', 'easy', 'long', 'tempo', 'intervals', 'recovery', 'gym', 'rest'));

alter table public.plan_items drop constraint if exists plan_items_phase_check;
alter table public.plan_items
  add constraint plan_items_phase_check
    check (phase in ('base', 'build', 'specific', 'taper', 'race', 'post_race'));

alter table public.plan_items
  add column if not exists kind text check (kind in ('run', 'strength', 'rest', 'race')),
  add column if not exists blocked_by_safety boolean not null default false;

create index if not exists plan_items_version_client_key_idx
  on public.plan_items (plan_version_id, client_key);

-- ── prediction_snapshots: insufficient predictions are history too ──────
-- The table stays immutable (0001 trigger + no UPDATE grant); DDL is allowed.
alter table public.prediction_snapshots
  add column if not exists status text not null default 'ok' check (status in ('ok', 'insufficient')),
  add column if not exists core jsonb,
  add column if not exists reason text,
  add column if not exists rules_version text,
  alter column estimate_sec drop not null,
  alter column low_sec drop not null,
  alter column high_sec drop not null;

alter table public.prediction_snapshots
  add constraint prediction_ok_has_times
    check (status <> 'ok' or (estimate_sec is not null and low_sec is not null and high_sec is not null)),
  add constraint prediction_insufficient_no_times
    check (status <> 'insufficient' or (estimate_sec is null and low_sec is null and high_sec is null));
