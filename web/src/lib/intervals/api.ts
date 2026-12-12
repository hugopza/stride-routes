import { StopReading, numbers, stepsPerMinute } from "../sync/run-details";
import type { RunStreams } from "@stride/core";

/**
 * Read-only client for GET /api/v1/athlete/0/activities ("0" = the key's owner)
 * and GET /api/v1/activity/{id}/streams.json.
 * Spec: https://intervals.icu/api/v1/docs · guide: https://forum.intervals.icu/t/80090
 * Errors never carry upstream text, the key or activity data.
 */
export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export class IntervalsError extends Error {
  constructor(
    readonly code: "unauthorized" | "rate_limited" | "unavailable",
    readonly retryAfterSec: number | null = null,
  ) {
    super(`intervals: ${code}`);
  }
}

const API = "https://intervals.icu/api/v1";
const BASE = `${API}/athlete/0/activities`;
/** Position (latlng) is never requested: it would reveal where the runner lives. */
const STREAMS = "time,distance,heartrate,cadence,altitude,fixed_altitude";

/** All activities between two local dates (inclusive). The endpoint is not paginated. */
export async function listActivities(apiKey: string, range: { oldest: string; newest: string }, fetch: FetchLike): Promise<unknown[]> {
  const body = await get(apiKey, `${BASE}?${new URLSearchParams(range)}`, fetch);
  if (!Array.isArray(body)) throw new IntervalsError("unavailable");
  return body;
}

/** The recording of one run, only to compute its splits. null = there is none. */
export async function getStreams(apiKey: string, id: string, fetch: FetchLike): Promise<RunStreams | null> {
  let body: unknown;
  try {
    body = await get(apiKey, `${API}/activity/${encodeURIComponent(id)}/streams.json?types=${STREAMS}`, fetch, true);
  } catch (e) {
    if (e instanceof IntervalsError && e.code !== "unavailable") throw new StopReading();
    throw e;
  }
  if (body === null) return null;
  if (!Array.isArray(body)) throw new IntervalsError("unavailable");
  const stream = (type: string) => numbers((body as { type?: unknown; data?: unknown }[]).find((s) => s?.type === type)?.data);
  const [time, distance] = [stream("time"), stream("distance")];
  if (!time || !distance) return null;
  return { time, distance, heartRate: stream("heartrate"), altitude: stream("fixed_altitude") ?? stream("altitude"), cadence: stepsPerMinute(stream("cadence")) };
}

/** `missing`: a 404 is an answer (null), not a failure. */
async function get(apiKey: string, url: string, fetch: FetchLike, missing = false): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(url, {
      headers: { Authorization: `Basic ${Buffer.from(`API_KEY:${apiKey}`).toString("base64")}`, Accept: "application/json", "User-Agent": "Mozilla/5.0 (compatible; Stride)" },
      cache: "no-store",
      // Never forward the key to another host.
      redirect: "error",
    });
  } catch {
    throw new IntervalsError("unavailable");
  }
  if (res.status === 401 || res.status === 403) throw new IntervalsError("unauthorized");
  if (res.status === 429) {
    const s = Number(res.headers.get("retry-after"));
    throw new IntervalsError("rate_limited", Number.isFinite(s) && s > 0 ? Math.ceil(s) : null);
  }
  if (missing && res.status === 404) return null;
  if (!res.ok) throw new IntervalsError("unavailable");
  // `undefined`: not JSON. Callers reject it.
  return res.json().catch(() => undefined);
}
