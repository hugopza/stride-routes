import { handleStatus } from "@/lib/strava/handlers";
import { stravaDeps } from "@/lib/strava/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return handleStatus(stravaDeps);
}
