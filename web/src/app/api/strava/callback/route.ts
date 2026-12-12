import { handleCallback } from "@/lib/strava/handlers";
import { stravaDeps } from "@/lib/strava/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return handleCallback(request, stravaDeps);
}
