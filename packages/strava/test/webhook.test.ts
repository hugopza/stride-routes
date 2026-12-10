import { describe, expect, it, vi } from "vitest";
import {
  confirmActivityDeletion, confirmDeauthorization, createStravaClient, parseWebhookEvent, refetchWebhookActivity, validateWebhookChallenge, webhookIdempotencyKey,
} from "../src/index.ts";
import type { StravaFetch } from "../src/index.ts";
import { accessToken, activityJson } from "./fixtures.ts";

const subscriptionId = 41;
const eventTime = 1_744_000_000;
const eventJson = {
  object_type: "activity",
  object_id: 501,
  owner_id: 101,
  subscription_id: subscriptionId,
  event_time: eventTime,
};

describe("webhook challenge", () => {
  const token = "synthetic-webhook-verifier";
  const query = () => new URLSearchParams({
    "hub.mode": "subscribe",
    "hub.challenge": "synthetic-challenge",
    "hub.verify_token": token,
  });

  it("echoes the original challenge only with the correct verification token and mode", () => {
    expect(validateWebhookChallenge(query(), token)).toEqual({ "hub.challenge": "synthetic-challenge" });
    expect(validateWebhookChallenge(query(), "wrong")).toBeNull();
    const invalidMode = query();
    invalidMode.set("hub.mode", "unsubscribe");
    expect(validateWebhookChallenge(invalidMode, token)).toBeNull();
  });

  it("rejects duplicated tokens and missing challenges", () => {
    const duplicate = query();
    duplicate.append("hub.verify_token", token);
    expect(validateWebhookChallenge(duplicate, token)).toBeNull();
    const missing = query();
    missing.delete("hub.challenge");
    expect(validateWebhookChallenge(missing, token)).toBeNull();
  });
});

describe("webhook hints", () => {
  it.each(["create", "update", "delete"])("parses an activity %s and derives a repeatable queue key", (aspect_type) => {
    const input = { ...eventJson, aspect_type, updates: {} };
    const event = parseWebhookEvent(input, subscriptionId);
    expect(event).toEqual({
      objectType: "activity", aspectType: aspect_type, objectId: "501", ownerId: "101",
      subscriptionId: "41", eventTime, privacyChangedTo: null,
    });
    expect(webhookIdempotencyKey(event)).toBe(`activity:501:${aspect_type}:${eventTime}`);
    const replay = parseWebhookEvent({ ...input, object_id: "501" }, subscriptionId);
    expect(webhookIdempotencyKey(replay)).toBe(webhookIdempotencyKey(event));
  });

  it.each([["true", true], [false, false]] as const)("extracts a privacy hint from %s", (value, expected) => {
    const input = { ...eventJson, aspect_type: "update", updates: { private: value, title: "Discard this" } };
    expect(parseWebhookEvent(input, subscriptionId)).toMatchObject({ privacyChangedTo: expected });
  });

  it.each([["delete", "false"], ["update", false]] as const)(
    "parses athlete deauthorization with %s and %s", (aspect_type, authorized) => {
      const input = { ...eventJson, object_type: "athlete", object_id: 101, aspect_type, updates: { authorized } };
      expect(parseWebhookEvent(input, subscriptionId)).toMatchObject({
        objectType: "athlete", aspectType: aspect_type, ownerId: "101", authorized: false,
      });
    },
  );

  it.each([
    { subscription_id: 42 },
    { updates: [] },
    { updates: { private: "maybe" } },
    { object_id: 9007199254740992 },
    { event_time: -1 },
    { aspect_type: "unexpected" },
    { object_type: "athlete", updates: { authorized: "false" } },
    { object_type: "athlete", object_id: 101, updates: { authorized: "true" } },
  ])("rejects malformed or misrouted webhook data %#", (override) => {
    expect(() => parseWebhookEvent({ ...eventJson, aspect_type: "update", ...override }, subscriptionId))
      .toThrow(expect.objectContaining({ code: "invalid_webhook" }));
  });

  it("refetches the activity, ignoring stale or spoofed privacy and deletion hints", async () => {
    const fetch = vi.fn<StravaFetch>().mockImplementation(async () => Response.json(activityJson));
    const client = createStravaClient({ fetch });
    const connection = { athleteId: "101", accessToken };
    for (const payload of [
      { ...eventJson, aspect_type: "update", updates: { private: "true" } },
      { ...eventJson, aspect_type: "delete" },
    ]) {
      const event = parseWebhookEvent(payload, subscriptionId);
      if (event.objectType !== "activity") throw new Error("Expected an activity event");
      await expect(refetchWebhookActivity(event, client, connection)).resolves.toMatchObject({
        ownerId: "101", activity: { externalId: "501", private: false },
      });
    }
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("rejects a hint for an unrelated connection and a fetched activity owned by another athlete", async () => {
    const event = parseWebhookEvent({ ...eventJson, aspect_type: "create" }, subscriptionId);
    if (event.objectType !== "activity") throw new Error("Expected an activity event");
    const fetch = vi.fn<StravaFetch>().mockResolvedValue(Response.json({ ...activityJson, athlete: { id: 102 } }));
    const client = createStravaClient({ fetch });
    await expect(refetchWebhookActivity(event, client, { athleteId: "102", accessToken }))
      .rejects.toMatchObject({ code: "owner_mismatch" });
    expect(fetch).not.toHaveBeenCalled();
    await expect(refetchWebhookActivity(event, client, { athleteId: "101", accessToken }))
      .rejects.toMatchObject({ code: "owner_mismatch" });
    expect(fetch).toHaveBeenCalledOnce();
  });
});

describe("webhook hint confirmation (review regression)", () => {
  const connection = { athleteId: "101", accessToken };
  const deauth = () => {
    const event = parseWebhookEvent({
      ...eventJson, object_type: "athlete", object_id: 101, aspect_type: "update", updates: { authorized: "false" },
    }, subscriptionId);
    if (event.objectType !== "athlete") throw new Error("Expected an athlete event");
    return event;
  };
  const deletion = () => {
    const event = parseWebhookEvent({ ...eventJson, aspect_type: "delete" }, subscriptionId);
    if (event.objectType !== "activity") throw new Error("Expected an activity event");
    return event;
  };

  it("ignores a spoofed deauthorization while the token still works", async () => {
    const fetch = vi.fn<StravaFetch>().mockResolvedValue(Response.json({ id: 101 }));
    await expect(confirmDeauthorization(deauth(), createStravaClient({ fetch }), connection)).resolves.toBe(false);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("confirms a deauthorization only when Strava rejects the token with 401", async () => {
    const revoked = vi.fn<StravaFetch>().mockResolvedValue(new Response(null, { status: 401 }));
    await expect(confirmDeauthorization(deauth(), createStravaClient({ fetch: revoked }), connection)).resolves.toBe(true);
    const outage = vi.fn<StravaFetch>().mockResolvedValue(new Response(null, { status: 403 }));
    await expect(confirmDeauthorization(deauth(), createStravaClient({ fetch: outage }), connection))
      .rejects.toMatchObject({ code: "http", status: 403 });
  });

  it("refuses to confirm a deauthorization against another connection or athlete", async () => {
    const other = vi.fn<StravaFetch>().mockResolvedValue(Response.json({ id: 102 }));
    const client = createStravaClient({ fetch: other });
    await expect(confirmDeauthorization(deauth(), client, { athleteId: "102", accessToken }))
      .rejects.toMatchObject({ code: "owner_mismatch" });
    expect(other).not.toHaveBeenCalled();
    await expect(confirmDeauthorization(deauth(), client, connection)).rejects.toMatchObject({ code: "owner_mismatch" });
  });

  it("does not delete on a spoofed activity delete and confirms a real 404", async () => {
    const exists = vi.fn<StravaFetch>().mockResolvedValue(Response.json(activityJson));
    await expect(confirmActivityDeletion(deletion(), createStravaClient({ fetch: exists }), connection)).resolves.toBe(false);
    const gone = vi.fn<StravaFetch>().mockResolvedValue(new Response(null, { status: 404 }));
    await expect(confirmActivityDeletion(deletion(), createStravaClient({ fetch: gone }), connection)).resolves.toBe(true);
    const unauthorized = vi.fn<StravaFetch>().mockResolvedValue(new Response(null, { status: 401 }));
    await expect(confirmActivityDeletion(deletion(), createStravaClient({ fetch: unauthorized }), connection))
      .rejects.toMatchObject({ status: 401 });
  });
});
