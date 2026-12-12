import { describe, expect, it, vi } from "vitest";
import { createStravaClient, parseRateLimitHeaders, StravaHttpError } from "../src/index.ts";
import type { StravaFetch } from "../src/index.ts";
import { accessToken, activityJson } from "./fixtures.ts";

describe("Strava activity reads", () => {
  it("uses the requested epoch bounds and stops after a short page", async () => {
    const fetch = vi.fn<StravaFetch>()
      .mockResolvedValueOnce(Response.json([activityJson], { headers: { "X-RateLimit-Usage": "1, 5" } }));
    const client = createStravaClient({ fetch });
    const page = await client.listActivities(accessToken, { after: 0, before: 12, page: 2, per_page: 50 });
    expect(page.activities).toMatchObject([{ source: "strava", externalId: "501" }]);
    expect(page.nextPage).toBeNull();
    expect(page.rateLimits.overall.usage).toEqual({ fifteenMinute: 1, daily: 5 });
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      "https://www.strava.com/api/v3/athlete/activities?page=2&per_page=50&after=0&before=12",
      expect.objectContaining({ method: "GET", headers: { Authorization: `Bearer ${accessToken}` }, cache: "no-store" }),
    );
  });

  it("continues after a full page and stops on an empty page", async () => {
    const fetch = vi.fn<StravaFetch>()
      .mockResolvedValueOnce(Response.json([activityJson]))
      .mockResolvedValueOnce(Response.json([]));
    const client = createStravaClient({ fetch });
    await expect(client.listActivities(accessToken, { per_page: 1 })).resolves.toMatchObject({ nextPage: 2 });
    await expect(client.listActivities(accessToken, { page: 2, per_page: 1 })).resolves.toMatchObject({
      activities: [], nextPage: null,
    });
  });

  it("fetches a detailed activity by 64-bit ID and checks the response identity", async () => {
    const id = "9007199254740993";
    const fetch = vi.fn<StravaFetch>()
      .mockResolvedValueOnce(Response.json({ ...activityJson, id: Number(id), id_str: id }))
      .mockResolvedValueOnce(Response.json(activityJson));
    const client = createStravaClient({ fetch, apiHost: "api-v3.strava.com" });
    await expect(client.getActivity(accessToken, id)).resolves.toMatchObject({ ownerId: "101", activity: { externalId: id } });
    expect(fetch).toHaveBeenNthCalledWith(1, `https://api-v3.strava.com/activities/${id}`, expect.any(Object));
    await expect(client.getActivity(accessToken, 502)).rejects.toMatchObject({ code: "invalid_response" });
    await expect(client.getActivity(accessToken, "501/../502")).rejects.toMatchObject({ code: "invalid_input" });
    await expect(client.listActivities(accessToken, { per_page: 201 })).rejects.toMatchObject({ code: "invalid_input" });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("reads the recording of a run without asking for its position", async () => {
    const fetch = vi.fn<StravaFetch>()
      .mockResolvedValueOnce(Response.json({ time: { data: [0, 1] }, distance: { data: [0, 3.1] }, heartrate: { data: "x" } }))
      .mockResolvedValueOnce(Response.json([]));
    const client = createStravaClient({ fetch });
    await expect(client.getActivityStreams(accessToken, 501)).resolves.toEqual({ time: [0, 1], distance: [0, 3.1], heartrate: null, altitude: null, cadence: null });
    const url = new URL(String(fetch.mock.calls[0]?.[0]));
    expect(url.pathname).toBe("/api/v3/activities/501/streams");
    expect(url.searchParams.get("keys")).toBe("time,distance,heartrate,altitude,cadence");
    await expect(client.getActivityStreams(accessToken, 501)).rejects.toMatchObject({ code: "invalid_response" });
    await expect(client.getActivityStreams(accessToken, "501/..")).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("can check which athlete the authenticated connection belongs to", async () => {
    const fetch = vi.fn<StravaFetch>().mockResolvedValueOnce(Response.json({ id: 101, email: "discard@example.test" }));
    const client = createStravaClient({ fetch });
    await expect(client.getAuthenticatedAthleteId(accessToken)).resolves.toBe("101");
    expect(fetch).toHaveBeenCalledWith("https://www.strava.com/api/v3/athlete", expect.any(Object));
  });

  it("parses both quota windows for both buckets and leaves malformed headers unknown", () => {
    const limits = parseRateLimitHeaders(new Headers({
      "x-ratelimit-limit": "200, 2000",
      "x-ratelimit-usage": "3, 17",
      "x-readratelimit-limit": "100,1000",
      "x-readratelimit-usage": "0, 0",
    }));
    expect(limits).toEqual({
      overall: { limit: { fifteenMinute: 200, daily: 2000 }, usage: { fifteenMinute: 3, daily: 17 } },
      read: { limit: { fifteenMinute: 100, daily: 1000 }, usage: { fifteenMinute: 0, daily: 0 } },
    });
    expect(parseRateLimitHeaders(new Headers({
      "x-ratelimit-limit": "12",
      "x-readratelimit-usage": "-1, 0",
    }))).toEqual({ overall: { limit: null, usage: null }, read: { limit: null, usage: null } });
  });
});

describe("Strava retry and typed errors", () => {
  it("retries 5xx with exponential jitter and caps the attempt count", async () => {
    const fetch = vi.fn<StravaFetch>()
      .mockResolvedValueOnce(new Response(null, { status: 500 }))
      .mockResolvedValueOnce(new Response(null, { status: 502 }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }));
    const sleep = vi.fn(async () => {});
    const client = createStravaClient({
      fetch, retry: { baseDelayMs: 200, maxRetries: 2, random: () => 0.5, sleep, now: () => 1000 },
    });
    await expect(client.listActivities(accessToken)).rejects.toMatchObject({ status: 503, retryAtMs: 1600 });
    expect(sleep).toHaveBeenNthCalledWith(1, 150, undefined);
    expect(sleep).toHaveBeenNthCalledWith(2, 300, undefined);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("waits for the later of Retry-After and the quarter-hour reset on 429", async () => {
    const now = Date.parse("2025-03-05T00:14:59.500Z");
    const fetch = vi.fn<StravaFetch>()
      .mockResolvedValueOnce(new Response(null, { status: 429, headers: { "Retry-After": "1" } }))
      .mockResolvedValueOnce(Response.json([]));
    const sleep = vi.fn(async () => {});
    const client = createStravaClient({ fetch, retry: { now: () => now, random: () => 0, sleep } });
    await expect(client.listActivities(accessToken)).resolves.toMatchObject({ activities: [] });
    expect(sleep).toHaveBeenCalledWith(1000, undefined);
  });

  it("reports the quarter-hour reset when the 429 has no Retry-After header", async () => {
    const now = Date.parse("2025-03-05T00:10:00Z");
    const fetch = vi.fn<StravaFetch>().mockResolvedValue(new Response(null, { status: 429 }));
    const client = createStravaClient({ fetch, retry: { now: () => now, random: () => 0 } });
    await expect(client.listActivities(accessToken)).rejects.toMatchObject({
      status: 429, retryAtMs: Date.parse("2025-03-05T00:15:00.250Z"),
    });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("returns a reschedule time at the UTC day reset when the read quota is exhausted", async () => {
    const now = Date.parse("2025-03-05T11:00:00Z");
    const fetch = vi.fn<StravaFetch>().mockResolvedValue(new Response(null, {
      status: 429, headers: { "X-ReadRateLimit-Limit": "100,1000", "X-ReadRateLimit-Usage": "30,1000" },
    }));
    const sleep = vi.fn(async () => {});
    const client = createStravaClient({ fetch, retry: { now: () => now, random: () => 0, sleep } });
    await expect(client.listActivities(accessToken)).rejects.toMatchObject({
      status: 429,
      retryAtMs: Date.parse("2025-03-06T00:00:00.250Z"),
      rateLimits: { read: { usage: { daily: 1000 } } },
    });
    expect(fetch).toHaveBeenCalledOnce();
    expect(sleep).not.toHaveBeenCalled();
  });

  it("also respects Retry-After as an HTTP date on 5xx", async () => {
    const now = Date.parse("2025-03-05T11:00:00Z");
    const fetch = vi.fn<StravaFetch>()
      .mockResolvedValueOnce(new Response(null, {
        status: 503, headers: { "Retry-After": new Date(now + 2000).toUTCString() },
      }))
      .mockResolvedValueOnce(Response.json([]));
    const sleep = vi.fn(async () => {});
    const client = createStravaClient({ fetch, retry: { now: () => now, random: () => 0, sleep } });
    await client.listActivities(accessToken);
    expect(sleep).toHaveBeenCalledWith(2000, undefined);
  });

  it("does not retry authorization errors and omits the response body and transport error", async () => {
    const fetch = vi.fn<StravaFetch>()
      .mockResolvedValueOnce(new Response(accessToken, { status: 401 }))
      .mockRejectedValueOnce(new Error(accessToken))
      .mockResolvedValueOnce(new Response(accessToken, { status: 200 }));
    const client = createStravaClient({ fetch });
    const auth = client.listActivities(accessToken);
    await expect(auth).rejects.toBeInstanceOf(StravaHttpError);
    await expect(auth).rejects.toMatchObject({ status: 401, retryAtMs: null });
    await expect(auth).rejects.not.toHaveProperty("cause");
    await expect(auth).rejects.not.toThrow(accessToken);
    expect(fetch).toHaveBeenCalledOnce();
    const network = client.listActivities(accessToken);
    await expect(network).rejects.toMatchObject({ code: "network" });
    await expect(network).rejects.not.toHaveProperty("cause");
    await expect(network).rejects.not.toThrow(accessToken);
    await expect(client.listActivities(accessToken)).rejects.toMatchObject({ code: "invalid_response" });
  });

  it("honors aborts during backoff before the next request can start", async () => {
    const controller = new AbortController();
    const fetch = vi.fn<StravaFetch>().mockResolvedValueOnce(new Response(null, { status: 503 }));
    const sleep = vi.fn(async () => { controller.abort(new Error(accessToken)); });
    const client = createStravaClient({ fetch, retry: { sleep } });
    const request = client.listActivities(accessToken, { signal: controller.signal });
    await expect(request).rejects.toMatchObject({ code: "aborted" });
    await expect(request).rejects.not.toHaveProperty("cause");
    expect(fetch).toHaveBeenCalledOnce();
  });
});
