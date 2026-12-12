import { handleSync } from "@/lib/strava/handlers";
import { stravaDeps } from "@/lib/strava/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(request: Request) {
  return handleSync(request, stravaDeps);
}
