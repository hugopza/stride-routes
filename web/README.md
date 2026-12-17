# Stride — web (Next.js PWA)

Mobile-first PWA for adaptive half-marathon + hybrid (running + gym) training.
Catalan UI first (i18n structure for es/en). No AI/LLM at runtime.

Stack: Next.js 16 (App Router, TypeScript strict), Tailwind v4, shadcn/ui (Base UI),
Recharts, Supabase (`@supabase/ssr`), Vitest, Playwright. Engines come from
`@stride/core` (`file:../packages/core`) through `src/lib/engine.ts`.

## Quick start (demo mode, no credentials)

```bash
cd web
npm install
npm run dev          # http://localhost:3000
```

With no Supabase env vars the app runs in **demo mode**: a synthetic, fictional
runner ("Alex Demo", "Mitja Marató Fictícia del Llac") is generated relative to
today and stored only in this browser (`localStorage`, keys `stride:*`). The full
flow works offline: Avui, Pla (14 days, adapt/preview/undo), Activitats (manual
entry + duplicate detection), Rendiment, Race Center, Configuració (export JSON,
delete local data). "Esborrar dades locals" reseeds a fresh demo.

## Scripts

| Command | What |
| --- | --- |
| `npm run dev` | Dev server |
| `npm run lint` | ESLint |
| `npm run typecheck` | `tsc --noEmit` |
| `npm test` | Vitest unit/component tests |
| `npm run build` | Production build |
| `npm run e2e` | Playwright, iPhone 15 viewport (WebKit + Chromium), demo mode. First time: `npx playwright install webkit chromium` |
| `npm run icons` | Regenerate the original PWA icons (`scripts/generate-icons.mjs`, zero deps) |

## Environment

Copy `.env.example` → `.env.local` (gitignored). Only `NEXT_PUBLIC_*` values reach
the browser; the publishable/anon key is safe because RLS protects all rows.

| Var | Purpose |
| --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase project URL |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` (or `..._ANON_KEY`) | Browser key |
| `NEXT_PUBLIC_FORCE_DEMO=1` | Force demo mode even when Supabase is set |
| `ORS_API_KEY` (server-only) | openrouteservice key for `POST /api/routes`. Missing → 503 outside demo mode |
| `ORS_BASE_URL` (optional) | Override ORS host |
| `ROUTES_RATE_LIMIT_PER_MIN` / `ROUTES_DAILY_BUDGET` | In-memory guards (defaults 5/min per user, 150 generations/day per instance) |
| `ROUTES_DAILY_PER_PERSON` | In-memory share per person (default 30). Migration 0011 also counts it in the database |
| `INTERVALS_API_KEY` (server-only) | Personal Intervals.icu API key (Settings → Developer Settings) |
| `INTERVALS_STRIDE_USER_ID` (server-only) | The only Stride user id allowed to use that key. Missing or malformed → sync is off for everyone |
| `INTERVALS_PERSONAL_KEYS=1` + `TOKEN_ENCRYPTION_KEY` (server-only) | Everybody else connects with their own key, stored encrypted. Off by default; read `docs/open-to-testers.md` first |

Never put the Intervals.icu key, the service-role key, Strava secrets or encryption keys in `NEXT_PUBLIC_*`.

## Supabase

Schema: `supabase/migrations/0001_init.sql` + `0002_core_integration.sql` (core plan
versions, safety check-in fields, declared efforts, insufficient prediction snapshots) — profiles, races, availability,
preferences, source_connections (encrypted-token placeholder columns, not
readable/writable by client roles), activities (provenance `manual|strava|intervals|demo`,
unique `(user_id, provenance, external_id)` for dedupe), activity_laps,
manual_checkins, gym_sessions, workouts, rule_versions, plan_versions, plan_items,
activity_matches, fitness_snapshots, prediction_snapshots (immutable via trigger),
change_log, routes, route_favorites, sync_jobs; `0005_intervals_sync.sql`
(`intervals` provenance, activity_sync_state; independent of 0004);
`0006_stopped_early.sql` (`activities.stopped_early`; without it
the "stopped early" option stays hidden); `0011_open_to_testers.sql` (personal
connections, daily share of route searches, `delete_my_account()`).

Every private table has `user_id → auth.users on delete cascade`, timestamps,
RLS with select/insert/update/delete policies `auth.uid() = user_id`, and
`unique (id, user_id)` so children use composite FKs (a row can never reference
another user's parent). `anon` has no access.

Apply locally (Docker required):

```bash
cd web
npx supabase init            # once; keeps the existing supabase/migrations
npx supabase start
npx supabase db reset        # applies migrations
npx supabase test db         # runs supabase/tests/rls.sql (pgTAP, users A/B)
```

Apply to a hosted project: `npx supabase link --project-ref <ref>` then
`npx supabase db push`. In the dashboard enable Email auth (magic link and/or
password) and add `https://<your-domain>/auth/callback` to the redirect URLs.

Auth pages: `/auth/login` (magic link + email/password), `/auth/callback`.
`/auth/nova-contrasenya` sets a new password. `src/proxy.ts` refreshes the session
cookie (no-op in demo mode). A new account meets a four-step setup on `/` and gets no
plan until it is finished (`src/components/stride/first-setup.tsx`).
Inviting people, e-mail limits and open legal points: `docs/open-to-testers.md`.

## PWA / offline

- `src/app/manifest.ts` + icons in `public/icons/` (original design, generated).
- `public/sw.js` (hand-written, registered in production only): precaches the app
  shell, network-first navigations with cached fallback, cache-first hashed static
  assets; never caches `/api/*`, `/auth/*` or cross-origin (Supabase) requests.
- Last plan offline: demo data is local; in Supabase mode the last snapshot and
  active plan are kept in a private on-device cache (`stride:cache:*`).
- Logout (`Més → Tancar sessió`) signs out and clears all `stride:*` keys plus
  private Cache Storage buckets (`src/lib/pwa/cache.ts`).
- Offline banner + "última sincronització" in the header.
- iPhone install guide: `/instal-lar`.

## Routes (`/rutes`, `POST /api/routes`)

- Server-side only (`runtime = "nodejs"`): body validated by `@stride/routing`
  (`generateRoutes`), ORS key read from `process.env.ORS_API_KEY`, 8 provider
  requests max, 12 s timeout, client disconnect aborts. Body ≤ 8 KB.
- Errors: `RoutingError.toJSON()` → HTTP status, with Catalan messages; unknown
  errors become a generic 500. Keys, URLs and coordinates are never echoed.
- Supabase mode requires a session. Rate limit: sliding window per user (IP in
  demo) + daily budget. **In-memory, per server instance** (resets on cold
  start, not shared across Vercel instances): best-effort only; the ORS quota
  still applies upstream. Planned: Supabase-backed counters.
- Demo mode: no key used. A synthetic route is generated around a public park
  (Parc de la Ciutadella) by `DemoRouteProvider` and labelled
  "ruta de demostració"; the user's location is never sent.
- UI: what the run is for and its distance; everything else is folded under "Més opcions".
  Each route says in one sentence why it suits the session, and fast sessions get the
  best stretch marked on the map. When nothing suits, the app says why.
- The start is set by tapping the map or the location button (the browser asks only after
  that tap). It stays in memory unless the runner turns on "Recorda aquest inici", which
  keeps it in `localStorage` on that device (`stride:route-start`), can be forgotten with
  the same switch and is removed on logout. It is never sent to Supabase on its own.
- Saved routes: table `kept_routes` (migration `0010_kept_routes.sql`, RLS). They contain the
  start point. Until it is applied they are kept on the device (up to 20).
- "Passa-la al rellotge" opens the share sheet on phones and downloads the GPX elsewhere.
- MapLibre GL + OpenFreeMap style, attribution always visible under the map. The MapLibre worker is copied to `public/maplibre/` by `predev`/`prebuild`.
- From Pla → session detail → "Genera ruta" passes the distance, purpose, longest fast bout and
  warm-up in the URL. With a remembered start the route is searched on arrival.

## Deploy to Vercel (do not run automatically)

1. Import the GitHub repo in Vercel, **Root Directory = `web`**, keep
   "Include files outside the root directory" enabled (needed for `packages/core`).
2. Framework preset Next.js; build `npm run build`; install `npm install`.
3. Set env vars (Production + Preview): `NEXT_PUBLIC_SUPABASE_URL`,
   `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`. Leave them unset for a demo-only deploy.
4. Add the Vercel domain to Supabase Auth redirect URLs (`/auth/callback`).
5. Deploy, open on iPhone Safari, follow `/instal-lar`.

Vercel Hobby is for personal, non-commercial use; Supabase Free may pause idle
projects. No keep-alive pings.

## Structure

```
src/app/            routes: / (Avui), /pla, /activitats, /rendiment, /mes, /cursa,
                    /rutes, /configuracio, /instal-lar, /offline, /auth/*, /api/routes
src/components/ui   shadcn/ui primitives
src/components/stride  app components (provider, nav, check-in, charts…)
src/i18n            ca.ts (source of truth), es.ts / en.ts (partial, fall back to ca)
src/lib/engine.ts   engine adapter: orchestrates @stride/core (plan, replan, validate, predict, load, recovery)
src/lib/core-mapping.ts  web ↔ core type mapping (all bridging assumptions documented there)
src/lib/plan-history.ts  core undo/redo over persisted versions
src/lib/repo/       StrideRepository interface + demo (localStorage) + Supabase impls
src/lib/demo/seed.ts  synthetic demo data (fictional only)
supabase/           migrations + RLS tests
e2e/                Playwright mobile specs
```

## Strava (optional)

Needs a paid Strava subscription: since June 2026 Strava asks for one to create and keep an API
application. Without it nothing here is needed, and Settings shows one line saying so.
**It has never been run against the real Strava**, only against made-up answers: check the first
connection carefully.

1. With the subscription active, create an application at <https://www.strava.com/settings/api>.
   "Authorization Callback Domain": the domain of the app, without `https://` (`localhost` is always accepted).
2. Apply `supabase/migrations/0004_strava_connection.sql` (and `0007`, if it is not applied yet).
3. Set on the server, never as `NEXT_PUBLIC_*`, and deploy again: `STRAVA_ENABLED=1`,
   `STRAVA_CLIENT_ID`, `STRAVA_CLIENT_SECRET`, `SUPABASE_SERVICE_ROLE_KEY`, and `TOKEN_ENCRYPTION_KEY`
   (32 random bytes: `openssl rand -base64 32`). Changing that key later means connecting again.
4. In Configuració → Strava, press "Connect with Strava".

Good to know:

- It reads the last 12 weeks. A run that also comes from Intervals.icu counts once; the Intervals.icu
  copy is the one shown and it holds the effort marks and check-ins (`src/lib/sync/twins.ts`).
- Strava allows keeping its data for 7 days, so the app has to be opened at least once a week.
  Strava runs are not stored offline or exported.
- Disconnecting revokes the permission and deletes the Strava runs. If some run was only in Strava,
  the plans and predictions made since connecting are deleted too, and the plan is made again.
- Strava's rules on combining its data with other sources and on analysing it (API policy 5.4) may not
  allow this use, even for one person. Read `docs/strava-compliance.md` before turning it on.

## Status / known gaps

- Plans, adaptations ("no puc", "més suau", "moure"), missed/extra events, safety holds,
  predictions (immutable snapshots), load and data coverage come from `@stride/core`
  0.6.0. Every preview is checked by core `validatePlan`. Core gaps and web workarounds:
  `docs/reviews/integration-notes.md`.
- Route favourites are kept on the device until migration `0010_kept_routes.sql` is applied.
- There is no data on traffic lights, crossings or the climb of the race, and the app says so.
- Strava is an optional second source, off by default: see [Strava](#strava-optional). Tested with
  synthetic data only, never against Strava.
- Automatic activities come from Intervals.icu (Apple Watch → Intervals Companion → Intervals.icu):
  `src/lib/intervals` + `/api/intervals/{status,sync}`. The server key is bound to one
  Stride account; other people write their runs by hand unless personal keys are turned on (`docs/open-to-testers.md`). Each sync re-reads the
  last year. Activities no longer returned are deleted, except when the answer is an error,
  malformed or empty. Strava-sourced records are skipped and counted. Needs migration
  `0005_intervals_sync.sql`.
- Splits per km, climb and cadence: after each sync, at most 10 runs without splits are read
  (per-second recording, never the position) and only what is computed from them is stored
  (`src/lib/sync/run-details.ts`, `packages/core/src/splits.ts`). The history fills in over several
  syncs. A failure there never affects the sync. Needs migration `0007_activity_splits.sql`; without
  it the app hides the splits. They are display only.
- Pain: each open pain gets one question a day on Avui until the runner says it is gone
  (`src/lib/pain.ts`, rules in SAFE-001). Stored in `manual_checkins.pain_details`, no migration.
- "Importar còpia JSON" replaces the local data in demo mode and only adds missing data in Supabase mode
  (`src/lib/repo/merge-bundle.ts`).
- `src/lib/sync` holds the source-independent rules: duplicates of manual
  entries, imported sessions never marked missed, and the sync-on-open contract used by `StrideProvider`.
- The Supabase repository is implemented but has not been exercised against a live project;
  `supabase/tests/rls.sql` has not been run in this environment (needs Docker + Supabase CLI).
