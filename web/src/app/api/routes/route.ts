import { handleRoutesRequest } from "@/lib/routes/handler";
import { RouteRateLimiter, rateLimitConfigFromEnv } from "@/lib/routes/rate-limit";
import { isDemoMode } from "@/lib/config";
import { getServerSupabase } from "@/lib/supabase/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Module-level, per-instance limiter (see rate-limit.ts for the limitations).
const limiter = new RouteRateLimiter(rateLimitConfigFromEnv(process.env));

async function getUserId(): Promise<string | null> {
  const sb = await getServerSupabase();
  if (!sb) return null;
  const { data } = await sb.auth.getUser();
  return data.user?.id ?? null;
}

async function takeQuota() {
  const { data, error } = (await (await getServerSupabase())?.rpc("take_route_quota")) ?? { data: null, error: null };
  return !error && (data === "ok" || data === "person" || data === "everyone") ? data : null;
}

/** Generate routes server-side. Body: @stride/routing RouteRequest. */
export async function POST(request: Request) {
  return handleRoutesRequest(request, { env: process.env, demo: isDemoMode, limiter, getUserId, takeQuota });
}

export async function GET() {
  return Response.json(
    { code: "method_not_allowed", message: "Fes servir POST." },
    { status: 405, headers: { Allow: "POST", "Cache-Control": "no-store" } },
  );
}
