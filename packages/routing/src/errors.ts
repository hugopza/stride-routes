/**
 * Typed errors. Every error carries a stable `code`, a suggested HTTP status for the
 * route handler and whether retrying later can help.
 *
 * Sanitized by construction: errors NEVER carry a raw `cause`, URL, headers, request body,
 * upstream response text or coordinates. Only allowlisted metadata (failure class, HTTP status,
 * provider error code, coordinate INDEX/role) is kept in `details`.
 */

export type RoutingErrorCode =
  | "invalid_request"
  | "quota_exceeded"
  | "provider_auth"
  | "no_route"
  | "off_network"
  | "provider_unavailable"
  | "no_valid_route"
  | "aborted";

export class RoutingError extends Error {
  readonly code: RoutingErrorCode;
  readonly httpStatus: number;
  readonly retryable: boolean;
  readonly details: Record<string, unknown> | undefined;

  constructor(
    code: RoutingErrorCode,
    message: string,
    opts: { httpStatus: number; retryable: boolean; details?: Record<string, unknown> },
  ) {
    super(message);
    this.name = "RoutingError";
    this.code = code;
    this.httpStatus = opts.httpStatus;
    this.retryable = opts.retryable;
    this.details = opts.details;
  }

  /** Safe JSON body for an HTTP response (no stack, no cause, no secrets). */
  toJSON(): { code: RoutingErrorCode; message: string; retryable: boolean; details?: Record<string, unknown> } {
    return {
      code: this.code,
      message: this.message,
      retryable: this.retryable,
      ...(this.details ? { details: this.details } : {}),
    };
  }
}

export interface RequestIssue {
  field: string;
  message: string;
}

/** Deps / configuration problem on the server side (e.g. invalid `maxRequests`). */
export class InvalidConfigError extends RoutingError {
  constructor(field: string, message: string) {
    super("invalid_request", `Invalid routing configuration: ${field} ${message}`, {
      httpStatus: 500,
      retryable: false,
      details: { field },
    });
    this.name = "InvalidConfigError";
  }
}

export class InvalidRequestError extends RoutingError {
  readonly issues: RequestIssue[];
  constructor(issues: RequestIssue[]) {
    super("invalid_request", `Invalid route request: ${issues.map((i) => `${i.field}: ${i.message}`).join("; ")}`, {
      httpStatus: 400,
      retryable: false,
      details: { issues },
    });
    this.name = "InvalidRequestError";
    this.issues = issues;
  }
}

/** HTTP 429 from the provider: per-minute rate limit or daily quota. */
export class QuotaExceededError extends RoutingError {
  readonly kind: "rate_limit" | "daily_quota" | "unknown";
  readonly retryAfterS: number | null;
  constructor(kind: "rate_limit" | "daily_quota" | "unknown", retryAfterS: number | null) {
    super(
      "quota_exceeded",
      kind === "daily_quota"
        ? "The routing provider's daily quota is exhausted. Try again later."
        : "The routing provider is rate-limiting requests. Try again in a minute.",
      { httpStatus: 429, retryable: true, details: { kind, retryAfterS } },
    );
    this.name = "QuotaExceededError";
    this.kind = kind;
    this.retryAfterS = retryAfterS;
  }
}

/** Missing / invalid / revoked API key. A server misconfiguration, not the user's fault. */
export class ProviderAuthError extends RoutingError {
  constructor(status: number | null) {
    super("provider_auth", "Routing provider rejected the server credentials.", {
      httpStatus: 502,
      retryable: false,
      details: { providerStatus: status },
    });
    this.name = "ProviderAuthError";
  }
}

export class NoRouteError extends RoutingError {
  readonly reason: "not_found" | "limit_exceeded" | "rejected";
  /** `providerCode` is the numeric ORS error code only (never upstream text). */
  constructor(reason: "not_found" | "limit_exceeded" | "rejected", providerCode?: number | null, providerStatus?: number) {
    super(
      "no_route",
      reason === "limit_exceeded"
        ? "The requested route exceeds the routing provider's limits (distance or waypoints)."
        : "No route could be found on the road/path network for these points.",
      {
        httpStatus: 422,
        retryable: false,
        details: {
          reason,
          ...(typeof providerCode === "number" ? { providerCode } : {}),
          ...(providerStatus !== undefined ? { providerStatus } : {}),
        },
      },
    );
    this.name = "NoRouteError";
    this.reason = reason;
  }
}

/** A coordinate is too far from any routable way for this profile. */
export class OffNetworkError extends RoutingError {
  /** Index of the offending coordinate in the provider query, null if unknown. */
  readonly coordinateIndex: number | null;
  constructor(coordinateIndex: number | null, role?: "start" | "end" | "waypoint" | "generated") {
    super(
      "off_network",
      role === "end"
        ? "The destination is not close to any path or road usable with this profile."
        : role === "waypoint"
          ? "A waypoint is not close to any path or road usable with this profile."
          : "The start point is not close to any path or road usable with this profile. Move it onto a street or path.",
      { httpStatus: 422, retryable: false, details: { coordinateIndex, ...(role ? { role } : {}) } },
    );
    this.name = "OffNetworkError";
    this.coordinateIndex = coordinateIndex;
  }
}

export class ProviderUnavailableError extends RoutingError {
  readonly reason: "timeout" | "network" | "http_5xx" | "bad_response";
  constructor(reason: "timeout" | "network" | "http_5xx" | "bad_response", status?: number) {
    super("provider_unavailable", "The routing provider is unavailable right now. Try again later.", {
      httpStatus: 503,
      retryable: true,
      details: { reason, ...(status !== undefined ? { providerStatus: status } : {}) },
    });
    this.name = "ProviderUnavailableError";
    this.reason = reason;
  }
}

/** Candidates were produced but none passed validation. We never return an invalid route. */
export class NoValidRouteError extends RoutingError {
  constructor(message: string, details: Record<string, unknown>) {
    super("no_valid_route", message, { httpStatus: 422, retryable: false, details });
    this.name = "NoValidRouteError";
  }
}

export class AbortedError extends RoutingError {
  constructor() {
    super("aborted", "Route generation was cancelled.", { httpStatus: 499, retryable: false });
    this.name = "AbortedError";
  }
}

export function isRoutingError(error: unknown): error is RoutingError {
  return error instanceof RoutingError;
}
