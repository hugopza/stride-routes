// MapLibre GL v6 loads its web worker from a URL computed at runtime, which
// bundlers do not emit. Copy the self-contained worker into public/ so the app
// can call setWorkerUrl("/maplibre/maplibre-gl-worker.mjs"). Runs on predev/prebuild.
import { copyFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const pkgDir = dirname(require.resolve("maplibre-gl/package.json"));
const outDir = join(root, "public", "maplibre");
mkdirSync(outDir, { recursive: true });
copyFileSync(join(pkgDir, "dist", "maplibre-gl-worker.mjs"), join(outDir, "maplibre-gl-worker.mjs"));
console.log("maplibre worker copied to public/maplibre/");
