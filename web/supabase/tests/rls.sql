-- RLS isolation tests (pgTAP). Run with:  npx supabase test db
-- Fictional users A and B only. Everything runs inside a transaction and is
-- rolled back.
begin;
create extension if not exists pgtap with schema extensions;

select plan(53);

-- Catalog: explicit privileges (independent of project default grants) -------
select is(
  (select count(*)::int from pg_tables t
    where t.schemaname = 'public' and not t.rowsecurity
      and t.tablename in ('profiles','races','availability','preferences','source_connections','activities',
        'activity_laps','manual_checkins','gym_sessions','workouts','plan_versions','plan_items','activity_matches',
        'fitness_snapshots','prediction_snapshots','rule_versions','change_log','routes','route_favorites','sync_jobs','activity_splits','kept_routes')),
  0, 'RLS enabled on every private table');
select ok(not has_table_privilege('anon', 'public.activities', 'SELECT'), 'anon cannot SELECT activities');
select ok(not has_table_privilege('anon', 'public.profiles', 'INSERT'), 'anon cannot INSERT profiles');
select ok(not has_table_privilege('authenticated', 'public.activities', 'TRUNCATE'), 'authenticated has no TRUNCATE');
select ok(not has_table_privilege('authenticated', 'public.plan_items', 'TRIGGER'), 'authenticated has no TRIGGER');
select ok(has_table_privilege('authenticated', 'public.activities', 'SELECT,INSERT,UPDATE,DELETE'), 'authenticated has row CRUD on activities');
select ok(has_table_privilege('authenticated', 'public.plan_versions', 'SELECT,INSERT,UPDATE,DELETE'), 'authenticated has row CRUD on plan_versions');
select ok(not has_table_privilege('authenticated', 'public.prediction_snapshots', 'UPDATE'), 'no UPDATE privilege on immutable predictions');
select ok(not has_column_privilege('authenticated', 'public.source_connections', 'refresh_token_encrypted', 'SELECT'), 'refresh token ciphertext not readable');
select ok(not has_table_privilege('authenticated', 'public.source_connections', 'UPDATE'), 'clients cannot update source connections');

-- Fictional users -----------------------------------------------------------
insert into auth.users (id, email, aud, role)
values
  ('aaaaaaaa-0000-4000-8000-00000000000a', 'user-a@example.test', 'authenticated', 'authenticated'),
  ('bbbbbbbb-0000-4000-8000-00000000000b', 'user-b@example.test', 'authenticated', 'authenticated');

select is(
  (select count(*)::int from public.profiles where user_id in
     ('aaaaaaaa-0000-4000-8000-00000000000a', 'bbbbbbbb-0000-4000-8000-00000000000b')),
  2, 'signup trigger creates a profile per user');

-- Helper: act as a user
create or replace function pg_temp.act_as(uid uuid) returns void language plpgsql as $$
begin
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated')::text, true);
end $$;

-- ---------------------------------------------------------------- user A ---
select pg_temp.act_as('aaaaaaaa-0000-4000-8000-00000000000a');

select lives_ok($$
  insert into public.activities (id, user_id, provenance, start_local, distance_m, moving_time_sec)
  values ('a1a1a1a1-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-00000000000a',
          'manual', '2027-01-10 08:30', 10000, 3000)
$$, 'A can insert own activity');

select lives_ok($$
  insert into public.activity_laps (user_id, activity_id, lap_index, distance_m)
  values ('aaaaaaaa-0000-4000-8000-00000000000a', 'a1a1a1a1-0000-4000-8000-000000000001', 0, 1000)
$$, 'A can insert a lap on own activity');

select lives_ok($$
  insert into public.activity_splits (activity_id, user_id, status, version, source_key, detail)
  values ('a1a1a1a1-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-00000000000a', 'ok', 1, '10000|3000|-', '{"splits":[]}')
$$, 'A can store splits of own activity');
select lives_ok($$
  insert into public.kept_routes (user_id, route_key, name, profile, distance_m, geometry, details)
  values ('aaaaaaaa-0000-4000-8000-00000000000a', 'a', 'Volta', 'run_urban', 8000, '[[0,0],[0,1]]', '{}')
$$, 'A can keep a route');
select throws_ok($$
  update public.activity_splits set status = 'no_data' where activity_id = 'a1a1a1a1-0000-4000-8000-000000000001'
$$, '23514', null, 'splits without status ok cannot hold detail');

select lives_ok($$
  insert into public.plan_versions (id, user_id, version, reason, engine_version)
  values ('a2a2a2a2-0000-4000-8000-000000000002', 'aaaaaaaa-0000-4000-8000-00000000000a', 1, 'init', 'test')
$$, 'A can create a plan version');

select lives_ok($$
  insert into public.prediction_snapshots (id, user_id, distance_m, estimate_sec, low_sec, high_sec, confidence, basis, engine_version)
  values ('a3a3a3a3-0000-4000-8000-000000000003', 'aaaaaaaa-0000-4000-8000-00000000000a',
          21097.5, 6000, 5800, 6200, 'medium', 'test', 'test')
$$, 'A can insert a prediction snapshot');

select throws_ok($$
  update public.prediction_snapshots set estimate_sec = 1 where id = 'a3a3a3a3-0000-4000-8000-000000000003'
$$, '42501', null, 'prediction snapshots cannot be updated by clients (no UPDATE grant; trigger as backstop)');

select is((select count(*)::int from public.activities), 1, 'A sees exactly own activity');

-- Dedupe: same (user, provenance, external_id) twice is rejected
select lives_ok($$
  insert into public.activities (user_id, provenance, external_id, start_local)
  values ('aaaaaaaa-0000-4000-8000-00000000000a', 'demo', 'ext-1', '2027-01-11 08:00')
$$, 'A inserts a demo activity with external id');
select throws_ok($$
  insert into public.activities (user_id, provenance, external_id, start_local)
  values ('aaaaaaaa-0000-4000-8000-00000000000a', 'demo', 'ext-1', '2027-01-11 08:00')
$$, '23505', null, 'duplicate external_id per user+source is rejected');

-- Intervals.icu sync (0005): runs with the user's own session
select lives_ok($$
  insert into public.activities (user_id, provenance, external_id, start_local)
  values ('aaaaaaaa-0000-4000-8000-00000000000a', 'intervals', 'i-synthetic-1', '2027-01-11 08:00')
$$, 'A can store an intervals activity');
select lives_ok($$
  insert into public.activity_sync_state (user_id, provider, last_synced_at)
  values ('aaaaaaaa-0000-4000-8000-00000000000a', 'intervals', now())
$$, 'A can store own sync state');

-- ---------------------------------------------------------------- user B ---
select pg_temp.act_as('bbbbbbbb-0000-4000-8000-00000000000b');

select is((select count(*)::int from public.activities), 0, 'B cannot see A activities');
select is((select count(*)::int from public.activity_laps), 0, 'B cannot see A laps');
select is((select count(*)::int from public.prediction_snapshots), 0, 'B cannot see A predictions');
select is((select count(*)::int from public.profiles), 1, 'B only sees own profile');

select throws_ok($$
  insert into public.activities (user_id, provenance, start_local)
  values ('aaaaaaaa-0000-4000-8000-00000000000a', 'manual', '2027-01-12 08:00')
$$, '42501', null, 'B cannot insert rows owned by A');

-- Composite FK: B's own row pointing at A's parent must fail
select throws_ok($$
  insert into public.activity_laps (user_id, activity_id, lap_index)
  values ('bbbbbbbb-0000-4000-8000-00000000000b', 'a1a1a1a1-0000-4000-8000-000000000001', 1)
$$, '23503', null, 'B cannot attach a lap to A activity (composite FK)');

select throws_ok($$
  insert into public.plan_items (user_id, plan_version_id, date, type, title, phase)
  values ('bbbbbbbb-0000-4000-8000-00000000000b', 'a2a2a2a2-0000-4000-8000-000000000002',
          '2027-01-12', 'easy', 'x', 'base')
$$, '23503', null, 'B cannot add items to A plan version (composite FK)');

update public.activities set notes = 'hacked' where id = 'a1a1a1a1-0000-4000-8000-000000000001';
delete from public.activities where id = 'a1a1a1a1-0000-4000-8000-000000000001';

select is((select count(*)::int from public.kept_routes), 0, 'B cannot see routes kept by A');
select throws_ok($$
  insert into public.kept_routes (user_id, route_key, name, profile, distance_m, geometry, details)
  values ('aaaaaaaa-0000-4000-8000-00000000000a', 'b', 'Volta', 'run_urban', 8000, '[[0,0],[0,1]]', '{}')
$$, '42501', null, 'B cannot keep a route for A');
update public.kept_routes set name = 'hacked';
delete from public.kept_routes;

select is((select count(*)::int from public.activity_splits), 0, 'B cannot see A splits');
select throws_ok($$
  insert into public.activity_splits (activity_id, user_id, status, version, source_key)
  values ('a1a1a1a1-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-00000000000a', 'no_data', 1, 'x')
$$, '42501', null, 'B cannot write splits owned by A');
-- 23505 would be as good: A's row already holds the key.
select throws_ok($$
  insert into public.activity_splits (activity_id, user_id, status, version, source_key)
  values ('a9a9a9a9-0000-4000-8000-000000000009', 'bbbbbbbb-0000-4000-8000-00000000000b', 'no_data', 1, 'x')
$$, '23503', null, 'splits need an activity of the same user');
update public.activity_splits set source_key = 'hacked';
delete from public.activity_splits;

select is((select count(*)::int from public.activity_sync_state), 0, 'B cannot see A sync state');
select throws_ok($$
  insert into public.activity_sync_state (user_id, provider)
  values ('aaaaaaaa-0000-4000-8000-00000000000a', 'intervals')
$$, '42501', null, 'B cannot write A sync state');

-- Source connection tokens are never readable by client roles
select lives_ok($$
  select id, provider, status from public.source_connections
$$, 'B can read connection metadata columns');
select throws_ok($$
  select access_token_encrypted from public.source_connections
$$, '42501', null, 'token columns are not readable by authenticated');
select throws_ok($$
  insert into public.source_connections (user_id, provider)
  values ('bbbbbbbb-0000-4000-8000-00000000000b', 'strava')
$$, '42501', null, 'clients cannot write source connections');

-- ------------------------------------------------------------- back to A ---
select pg_temp.act_as('aaaaaaaa-0000-4000-8000-00000000000a');
select is((select count(*)::int from public.activity_sync_state), 1, 'A sees own sync state');
select is((select name from public.kept_routes), 'Volta', 'B changed nothing in the routes kept by A');
select is((select source_key from public.activity_splits), '10000|3000|-', 'B changed nothing in A splits');
insert into public.activities (id, user_id, provenance, start_local)
  values ('a3a3a3a3-0000-4000-8000-000000000003', 'aaaaaaaa-0000-4000-8000-00000000000a', 'manual', '2027-01-11 08:30');
insert into public.activity_splits (activity_id, user_id, status, version, source_key)
  values ('a3a3a3a3-0000-4000-8000-000000000003', 'aaaaaaaa-0000-4000-8000-00000000000a', 'no_data', 1, 'x');
select is((select count(*)::int from public.activity_splits), 2, 'A can store that a run has no recording');
delete from public.activities where id = 'a3a3a3a3-0000-4000-8000-000000000003';
select is((select count(*)::int from public.activity_splits), 1, 'splits go with their activity');
select is(
  (select notes from public.activities where id = 'a1a1a1a1-0000-4000-8000-000000000001'),
  null, 'B update on A activity had no effect');
select is(
  (select count(*)::int from public.activities where id = 'a1a1a1a1-0000-4000-8000-000000000001'),
  1, 'B delete on A activity had no effect');

-- ------------------------------------------------------------------ anon ---
select set_config('role', 'anon', true);
select set_config('request.jwt.claims', '{"role":"anon"}', true);
select throws_ok($$ select count(*) from public.activity_sync_state $$, '42501', null, 'anon has no access to sync state');
select throws_ok($$ select count(*) from public.activity_splits $$, '42501', null, 'anon has no access to splits');
select throws_ok($$ select count(*) from public.kept_routes $$, '42501', null, 'anon has no access to kept routes');
select ok(not has_table_privilege('authenticated', 'public.activity_splits', 'TRUNCATE'), 'authenticated has no TRUNCATE on splits');
select throws_ok($$ select count(*) from public.activities $$, '42501', null, 'anon has no access to private tables');

select * from finish();
rollback;
