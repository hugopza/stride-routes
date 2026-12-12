import { handleSync } from "@/lib/intervals/handlers";
import { intervalsDeps } from "@/lib/intervals/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(request: Request) {
  return handleSync(request, intervalsDeps);
}
