import { handleStatus } from "@/lib/intervals/handlers";
import { intervalsDeps } from "@/lib/intervals/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return handleStatus(intervalsDeps);
}
