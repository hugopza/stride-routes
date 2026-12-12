-- Stride v2 · 0006 · efforts stopped early
--
-- The runner can say that an activity was stopped before its planned end. Such an effort
-- keeps its real distance and time but never counts as a finished test or race.
-- A sync never writes this column, so it is never overwritten. Pain is not stored here:
-- it goes through manual_checkins like any other report.
-- RLS policies and grants of public.activities apply unchanged.
-- Until this is applied the app hides the option and everything else works.

alter table public.activities
  add column if not exists stopped_early boolean not null default false;
