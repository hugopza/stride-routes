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

Never put the service-role key, Strava secrets or encryption keys in `NEXT_PUBLIC_*`.

## Supabase

Schema: `supabase/migrations/0001_init.sql` + `0002_core_integration.sql` (core plan
versions, safety check-in fields, declared efforts, insufficient prediction snapshots) — profiles, races, availability,
preferences, source_connections (encrypted-token placeholder columns, not
readable/writable by client roles), activities (provenance `manual|strava|demo`,
unique `(user_id, provenance, external_id)` for dedupe), activity_laps,
manual_checkins, gym_sessions, workouts, rule_versions, plan_versions, plan_items,
activity_matches, fitness_snapshots, prediction_snapshots (immutable via trigger),
change_log, routes, route_favorites, sync_jobs.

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
`src/proxy.ts` refreshes the session cookie (no-op in demo mode).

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
- UI: profile (7 activities), distance or duration + pace, loop / out-and-back /
  point-to-point, elevation, 1–3 alternatives, start by map tap or explicit
  "Fes servir la meva ubicació" (geolocation only after the tap; never stored).
  MapLibre GL + OpenFreeMap style, attribution always visible, surface
  breakdown, data-quality warnings, safety disclaimer, GPX download.
  The MapLibre worker is copied to `public/maplibre/` by `predev`/`prebuild`.
- From Pla → session detail → "Genera ruta" prefills the distance.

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

## Status / known gaps

- Plans, adaptations ("no puc", "més suau", "moure"), missed/extra events, safety holds,
  predictions (immutable snapshots), load and data coverage come from `@stride/core`
  0.2.0. Every preview is checked by core `validatePlan`. Core gaps and web workarounds:
  `docs/reviews/integration-notes.md`.
- Route favourites (saving a route and its start) are not implemented yet.
- Strava is disabled ("pendent de verificació de política").
- The Supabase repository is implemented but has not been exercised against a live project;
  `supabase/tests/rls.sql` has not been run in this environment (needs Docker + Supabase CLI).
