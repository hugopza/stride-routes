# Stride

A personal training app for runners preparing a race, combined with gym work. Installable on the phone (PWA), interface in Catalan.

- **Plan** built backwards from the race date and goal time, detailed 14 days ahead. Deterministic rules with their sources: no AI at runtime.
- **Workouts** arrive on their own from Intervals.icu, with pace and heart rate per kilometre and planned vs done for each work block.
- **Questions after training**: how it felt, effort, and pain followed up until it is gone. Any safety change is proposed, and the runner decides; only warning symptoms stop the plan.
- **Prediction** kept apart from the goal, with its range and confidence.
- **Routes** by session: flat and continuous for fast work, varied for easy and long runs. GPX export.

It gives training guidance, not medical advice.

## Layout

| Folder | What |
| --- | --- |
| `web/` | Next.js app, Supabase migrations and tests. Setup and environment in [web/README.md](web/README.md) |
| `packages/core/` | Training engines: fitness, prediction, load, plan, safety, splits |
| `packages/routing/` | Route generation on openrouteservice |
| `packages/strava/` | Optional Strava client, off by default |
| `packages/import/` | GPX, TCX and CSV readers, not used by the app yet |

## Try it

```bash
cd web
npm install
npm run dev   # http://localhost:3000, demo data, no account needed
```

Maps and routes use © OpenStreetMap contributors and © openrouteservice.org by HeiGIT.

The previous app, an Expo route generator, is in the history up to commit `910ec03`.
