const messages = {
  invalid_input: "Invalid Strava input",
  invalid_response: "Invalid Strava response",
  invalid_state: "Invalid, expired, or consumed OAuth state",
  access_denied: "Strava authorization was denied",
  missing_scope: "Strava activity:read scope is required",
  network: "Strava request failed",
  aborted: "Strava request was aborted",
  reauthorization_required: "Strava token rotation could not be confirmed; reconnect Strava",
  invalid_webhook: "Invalid Strava webhook",
  owner_mismatch: "Strava activity ownership could not be verified",
  invalid_key: "Invalid Strava token encryption key configuration",
  invalid_ciphertext: "Strava token ciphertext could not be authenticated",
  http: "Strava returned an HTTP error",
} as const;

export type StravaErrorCode = keyof typeof messages;

export class StravaError extends Error {
  readonly code: StravaErrorCode;

  constructor(code: StravaErrorCode) {
    super(messages[code]);
    this.name = "StravaError";
    this.code = code;
  }
}
import type { RateLimits } from "./rate-limits.ts";


export class StravaHttpError extends StravaError {
  readonly status: number;
  readonly rateLimits: RateLimits;
  readonly retryAtMs: number | null;

  constructor(status: number, rateLimits: RateLimits, retryAtMs: number | null = null) {
    super("http");
    this.name = "StravaHttpError";
    this.status = status;
    this.rateLimits = rateLimits;
    this.retryAtMs = retryAtMs;
  }
}
