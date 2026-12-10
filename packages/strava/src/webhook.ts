import type { ActivityResult, StravaClient } from "./api.ts";
import { StravaError, StravaHttpError } from "./errors.ts";
import { constantTimeEqual, isInteger, isRecord, nonEmptyString, singleQueryValue, stravaId } from "./internal.ts";

export function validateWebhookChallenge(
  query: URLSearchParams,
  expectedVerifyToken: string,
): { "hub.challenge": string } | null {
  const supplied = singleQueryValue(query, "hub.verify_token");
  const challenge = singleQueryValue(query, "hub.challenge");
  if (supplied === null || !nonEmptyString(expectedVerifyToken) || !constantTimeEqual(supplied, expectedVerifyToken) ||
    singleQueryValue(query, "hub.mode") !== "subscribe" || !nonEmptyString(challenge)) {
    return null;
  }
  return { "hub.challenge": challenge };
}

type AspectType = "create" | "update" | "delete";

interface BaseEvent {
  objectId: string;
  ownerId: string;
  subscriptionId: string;
  /** Unix epoch seconds. */
  eventTime: number;
}

export interface ActivityWebhookEvent extends BaseEvent {
  objectType: "activity";
  aspectType: AspectType;
  /** Unverified privacy hint. */
  privacyChangedTo: boolean | null;
}

/**
 * Unverified deauthorization hint. Webhook POSTs are unsigned and the subscription and athlete IDs
 * are guessable, so never purge on this alone: call `confirmDeauthorization` first.
 */
export interface AthleteDeauthorizationEvent extends BaseEvent {
  objectType: "athlete";
  aspectType: "delete" | "update";
  authorized: false;
}

export type WebhookEvent = ActivityWebhookEvent | AthleteDeauthorizationEvent;

function parseBoolean(value: unknown): boolean | null {
  if (value === true || value === "true") return true;
  if (value === false || value === "false") return false;
  return null;
}

/** Validate shape and subscription routing. The POST payload remains an untrusted hint. */
export function parseWebhookEvent(payload: unknown, expectedSubscriptionId: string | number): WebhookEvent {
  if (!isRecord(payload)) throw new StravaError("invalid_webhook");
  const objectId = stravaId(payload.object_id);
  const ownerId = stravaId(payload.owner_id);
  const subscriptionId = stravaId(payload.subscription_id);
  const { event_time: eventTime, object_type: objectType, aspect_type: aspectType, updates } = payload;
  if (objectId === null || ownerId === null || subscriptionId === null ||
    subscriptionId !== stravaId(expectedSubscriptionId) || !isInteger(eventTime, 1, Number.MAX_SAFE_INTEGER / 1000) ||
    (aspectType !== "create" && aspectType !== "update" && aspectType !== "delete") ||
    (updates !== undefined && !isRecord(updates))) {
    throw new StravaError("invalid_webhook");
  }

  const base = { objectId, ownerId, subscriptionId, eventTime };
  if (objectType === "athlete" && aspectType !== "create" && ownerId === objectId &&
    parseBoolean(updates?.authorized) === false) {
    return { ...base, objectType, aspectType, authorized: false };
  }
  if (objectType === "activity") {
    const change = updates?.private;
    const privacyChangedTo = parseBoolean(change);
    if (change !== undefined && (aspectType !== "update" || privacyChangedTo === null)) {
      throw new StravaError("invalid_webhook");
    }
    return { ...base, objectType, aspectType, privacyChangedTo };
  }
  throw new StravaError("invalid_webhook");
}

export function webhookIdempotencyKey(event: WebhookEvent): string {
  return `${event.objectType}:${event.objectId}:${event.aspectType}:${event.eventTime}`;
}

/** Use credentials from the server-side connection, then check the upstream owner. */
export async function refetchWebhookActivity(
  event: ActivityWebhookEvent,
  client: Pick<StravaClient, "getActivity">,
  connection: { athleteId: string; accessToken: string },
  signal?: AbortSignal,
): Promise<ActivityResult> {
  if (connection.athleteId !== event.ownerId) throw new StravaError("owner_mismatch");
  const result = await client.getActivity(connection.accessToken, event.objectId, signal);
  if (result.ownerId !== connection.athleteId || result.activity.externalId !== event.objectId) {
    throw new StravaError("owner_mismatch");
  }
  return result;
}

/**
 * Confirm a deauthorization hint upstream before purging tokens and data.
 * `connection.accessToken` must be a currently valid token (run `refreshStoredTokens` first; a refresh that
 * fails with HTTP 400/401 is itself evidence of revocation). Returns true only when Strava rejects the token
 * with 401; returns false when the connection still works, so a spoofed event is ignored.
 */
export async function confirmDeauthorization(
  event: AthleteDeauthorizationEvent,
  client: Pick<StravaClient, "getAuthenticatedAthleteId">,
  connection: { athleteId: string; accessToken: string },
  signal?: AbortSignal,
): Promise<boolean> {
  if (event.objectType !== "athlete" || connection.athleteId !== event.ownerId) {
    throw new StravaError("owner_mismatch");
  }
  let athleteId: string;
  try {
    athleteId = await client.getAuthenticatedAthleteId(connection.accessToken, signal);
  } catch (error) {
    if (error instanceof StravaHttpError && error.status === 401) return true;
    throw error;
  }
  if (athleteId !== connection.athleteId) throw new StravaError("owner_mismatch");
  return false;
}

/**
 * Confirm an activity delete (or privacy-loss) hint upstream before deleting local rows.
 * Returns true when Strava answers 404 for the owner's token (deleted, or no longer visible under the
 * granted scope, which also requires deletion); false when the activity is still readable by its owner.
 * Other errors (401, 429, 5xx) propagate so the job can be retried.
 */
export async function confirmActivityDeletion(
  event: ActivityWebhookEvent,
  client: Pick<StravaClient, "getActivity">,
  connection: { athleteId: string; accessToken: string },
  signal?: AbortSignal,
): Promise<boolean> {
  try {
    await refetchWebhookActivity(event, client, connection, signal);
    return false;
  } catch (error) {
    if (error instanceof StravaHttpError && error.status === 404) return true;
    throw error;
  }
}
