/**
 * Server-side logic for POST /api/routes (framework-agnostic, unit-testable).
 * The ORS key is read from the server environment only and never echoed.
 */
import {
  generateRoutes,
  isRoutingError,
  type FetchLike,
  type GenerateDeps,
  type GenerateRoutesResult,
  type RouteProvider,
} from "@stride/routing";
import { DEMO_PARK, DemoRouteProvider, relocateToDemoPark } from "./demo-provider";
import type { RouteRateLimiter } from "./rate-limit";

export const MAX_BODY_BYTES = 8 * 1024;
export const ROUTES_MAX_REQUESTS = 8;
export const ROUTES_TIMEOUT_MS = 12_000;

/** Catalan, user-facing messages per error code (never upstream text). */
export const ROUTE_ERROR_MESSAGES: Record<string, string> = {
  invalid_json: "La petició no és vàlida.",
  payload_too_large: "La petició és massa gran.",
  unauthenticated: "Cal iniciar sessió per generar rutes.",
  rate_limited: "Massa peticions seguides. Espera un moment i torna-ho a provar.",
  daily_budget: "S'ha arribat al límit diari de generació de rutes. Torna-ho a provar demà.",
  daily_person: "Ja has fet totes les cerques de rutes d'avui. Demà en podràs fer més.",
  routing_not_configured:
    "El generador de rutes no està configurat en aquest servidor (falta la clau d'openrouteservice).",
  invalid_request: "Revisa els paràmetres de la ruta.",
  quota_exceeded: "El servei de rutes ha arribat al seu límit de peticions. Torna-ho a provar més tard.",
  provider_auth: "El servei de rutes no està ben configurat al servidor.",
  no_route: "No s'ha trobat cap ruta per a aquests punts.",
  off_network: "Un dels punts és fora de la xarxa de camins. Prova un punt més a prop d'un carrer o camí.",
  provider_unavailable: "El servei de rutes no està disponible ara mateix. Torna-ho a provar més tard.",
  no_valid_route: "No s'ha trobat cap ruta que compleixi els requisits. Prova una altra distància o punt.",
  aborted: "Petició cancel·lada.",
  internal: "Error intern en generar la ruta.",
};

const UNSUITED: Record<string, string> = {
  too_hilly: "hi ha massa pujada",
  many_turns: "hi ha massa girs",
  no_clean_stretch: "no hi ha cap tram prou llarg sense escales ni carretera",
  loose_surface: "el terra és massa irregular",
  steps: "hi ha massa escales",
  major_roads: "passen massa per carretera",
  repeated: "repeteixen massa trams",
};

const km = (m: number) => `${(m / 1000).toLocaleString("ca-ES", { maximumFractionDigits: 1 })} km`;

/** Plain explanation of "no valid route" from the engine's details (codes and distances only). */
export function noRouteMessage(details: Record<string, unknown> | undefined): string {
  const dominant = details?.dominant;
  if (dominant === "unsuited_for_session") {
    const why = (Array.isArray(details?.reasons) ? details.reasons : []).map((r) => UNSUITED[String(r)]).filter(Boolean).slice(0, 2);
    return `Des d'aquest punt no he trobat cap ruta bona per a aquesta sessió${why.length ? `: ${why.join(" i ")}` : ""}. Prova de sortir d'un parc, un passeig o un camí pla.`;
  }
  if (dominant === "distance_deviation" && typeof details?.closestDistanceM === "number") {
    return `No he trobat cap ruta d'aquesta distància des d'aquí. La que més s'hi acosta fa ${km(details.closestDistanceM)}. Prova un altre punt o una altra distància.`;
  }
  if (dominant === "loop_mostly_repeated" || dominant === "degenerate_loop") return "Des d'aquest punt no surt cap volta circular. Prova una anada i tornada o un altre punt.";
  if (dominant === "unrouted_segment" || dominant === "straight_line_only") return "Hi ha massa pocs camins al voltant d'aquest punt. Prova un altre inici.";
  return ROUTE_ERROR_MESSAGES.no_valid_route;
}

export interface DemoInfo {
  label: "ruta de demostració";
  park: string;
  note: string;
}

export type RoutesResponseBody = GenerateRoutesResult & { demo?: DemoInfo };

export interface RoutesHandlerDeps {
  env: Record<string, string | undefined>;
  demo: boolean;
  limiter: RouteRateLimiter;
  /** Authenticated user id (Supabase mode). */
  getUserId: () => Promise<string | null>;
  /** Shared count per person and day (database). null = not available: only the in-memory limits apply. */
  takeQuota?: () => Promise<"ok" | "person" | "everyone" | null>;
  /** Test seams. */
  generate?: (request: unknown, deps: GenerateDeps) => Promise<GenerateRoutesResult>;
  provider?: RouteProvider;
  fetch?: FetchLike;
}

function json(body: unknown, status: number, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...extra },
  });
}

function fail(code: string, status: number, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) {
  return json({ code, message: ROUTE_ERROR_MESSAGES[code] ?? ROUTE_ERROR_MESSAGES.internal, ...extra }, status, headers);
}

export function clientIp(req: Request): string {
  const xff = req.headers.get("x-forwarded-for");
  return (xff?.split(",")[0]?.trim() || req.headers.get("x-real-ip") || "anon").slice(0, 64);
}

export async function handleRoutesRequest(req: Request, deps: RoutesHandlerDeps): Promise<Response> {
  // 1. Size guard + JSON parse.
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > MAX_BODY_BYTES) return fail("payload_too_large", 413);
  const text = await req.text();
  if (text.length > MAX_BODY_BYTES) return fail("payload_too_large", 413);
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return fail("invalid_json", 400);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return fail("invalid_json", 400);

  // 2. Identity for rate limiting (user in Supabase mode, IP in demo mode).
  let key: string;
  if (deps.demo) {
    key = `ip:${clientIp(req)}`;
  } else {
    const userId = await deps.getUserId();
    if (!userId) return fail("unauthenticated", 401);
    key = `u:${userId}`;
  }
  const rl = deps.limiter.checkKey(key);
  if (!rl.ok) return fail(rl.reason, 429, { retryable: true, retryAfterS: rl.retryAfterS }, { "Retry-After": String(rl.retryAfterS) });

  const generate = deps.generate ?? generateRoutes;
  try {
    if (deps.demo) {
      // Synthetic fixture around a public park; the user's location is not used.
      const result = await generate(relocateToDemoPark(body as Record<string, unknown>), {
        provider: new DemoRouteProvider(),
        maxRequests: ROUTES_MAX_REQUESTS,
        signal: req.signal,
      });
      const out: RoutesResponseBody = {
        ...result,
        demo: {
          label: "ruta de demostració",
          park: DEMO_PARK.name,
          note: "Geometria sintètica al voltant d'un parc públic. No segueix carrers reals ni s'ha de fer servir per orientar-se.",
        },
      };
      return json(out, 200);
    }

    const apiKey = deps.env.ORS_API_KEY?.trim();
    if (!apiKey && !deps.provider) return fail("routing_not_configured", 503, { retryable: false });

    const budget = deps.limiter.consumeDaily(key);
    if (!budget.ok) return fail(budget.reason, 429, { retryable: true, retryAfterS: budget.retryAfterS }, { "Retry-After": String(budget.retryAfterS) });
    const quota = (await deps.takeQuota?.()) ?? null;
    if (quota === "person" || quota === "everyone") return fail(quota === "person" ? "daily_person" : "daily_budget", 429, { retryable: true, retryAfterS: 3600 }, { "Retry-After": "3600" });

    const result = await generate(body, {
      ...(deps.provider ? { provider: deps.provider } : { apiKey, fetch: deps.fetch ?? fetch }),
      ...(deps.env.ORS_BASE_URL ? { baseUrl: deps.env.ORS_BASE_URL } : {}),
      timeoutMs: ROUTES_TIMEOUT_MS,
      maxRequests: ROUTES_MAX_REQUESTS,
      signal: req.signal,
    });
    return json(result, 200);
  } catch (err) {
    if (isRoutingError(err)) {
      const safe = err.toJSON();
      const retryAfter = typeof safe.details?.retryAfterS === "number" ? String(safe.details.retryAfterS) : undefined;
      // Misconfiguration (InvalidConfigError) is a server problem: don't echo field names.
      const status = err.httpStatus;
      const isConfig = status === 500;
      return json(
        {
          code: isConfig ? "internal" : safe.code,
          message: !isConfig && safe.code === "no_valid_route" ? noRouteMessage(safe.details) : (ROUTE_ERROR_MESSAGES[isConfig ? "internal" : safe.code] ?? ROUTE_ERROR_MESSAGES.internal),
          retryable: safe.retryable,
          ...(safe.details && !isConfig ? { details: safe.details } : {}),
        },
        status,
        retryAfter ? { "Retry-After": retryAfter } : {},
      );
    }
    // Unknown error: generic body, nothing from the error object is returned.
    return fail("internal", 500, { retryable: false });
  }
}
