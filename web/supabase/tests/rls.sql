-- RLS isolation tests (pgTAP). Run with:  npx supabase test db
-- Fictional users A and B only. Everything runs inside a transaction and is
-- rolled back.
begin;
create extension if not exists pgtap with schema extensions;

select plan(22);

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
$$, '42501', null, 'prediction snapshots are immutable');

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
select is(
  (select notes from public.activities where id = 'a1a1a1a1-0000-4000-8000-000000000001'),
  null, 'B update on A activity had no effect');
select is(
  (select count(*)::int from public.activities where id = 'a1a1a1a1-0000-4000-8000-000000000001'),
  1, 'B delete on A activity had no effect');

-- ------------------------------------------------------------------ anon ---
select set_config('role', 'anon', true);
select set_config('request.jwt.claims', '{"role":"anon"}', true);
select throws_ok($$ select count(*) from public.activities $$, '42501', null, 'anon has no access to private tables');

select * from finish();
rollback;
