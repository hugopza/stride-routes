import { handleConnect } from "@/lib/intervals/handlers";
import { intervalsDeps } from "@/lib/intervals/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  return handleConnect(request, intervalsDeps);
}
