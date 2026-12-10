import { NextResponse } from "next/server";

/**
 * Placeholder for the routes module. The generator lives in packages/routing
 * and will run here server-side (provider API key never reaches the client).
 */
export async function GET() {
  return NextResponse.json(
    { status: "not_implemented", message: "Route generation will be wired to @stride/routing." },
    { status: 501, headers: { "Cache-Control": "no-store" } },
  );
}
