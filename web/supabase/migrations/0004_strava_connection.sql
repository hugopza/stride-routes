-- ---------------------------------------------------------------------------
-- Stride v2 · 0004 · owner-only Strava connection
--   * source_connections: token envelopes are text ("keyId:nonce:tag:ciphertext",
--     AES-256-GCM, encrypted in the backend) + a lease that serializes refreshes
--   * strava_oauth_states: single-use OAuth state (backend only)
--   * activities: fetch time and retention deadline of synced rows
-- Client roles still cannot read tokens: 0001 grants an explicit column list.
-- ---------------------------------------------------------------------------

alter table public.source_connections
  alter column access_token_encrypted type text using convert_from(access_token_encrypted, 'UTF8'),
  alter column refresh_token_encrypted type text using convert_from(refresh_token_encrypted, 'UTF8'),
  add column if not exists refresh_lock_id uuid,
  add column if not exists refresh_lock_until timestamptz;

create table public.strava_oauth_states (
  user_id         uuid primary key references auth.users (id) on delete cascade,
  state_hash      text not null,
  issued_at       timestamptz not null,
  expires_at      timestamptz not null,
  include_private boolean not null default false
);
alter table public.strava_oauth_states enable row level security;
-- No policies on purpose: only the service role may touch this table.
revoke all on public.strava_oauth_states from public, anon, authenticated;
grant all on public.strava_oauth_states to service_role;

alter table public.activities
  add column if not exists fetched_at timestamptz,
  add column if not exists expires_at timestamptz;
create index if not exists activities_expires_idx on public.activities (user_id, expires_at)
  where expires_at is not null;
