/** CSRF: the browser-set Origin must be this host (cookies alone are not enough). Returns that origin, or null. */
export function sameOrigin(request: Request): string | null {
  const origin = request.headers.get("origin");
  const host = request.headers.get("host") ?? new URL(request.url).host;
  const site = request.headers.get("sec-fetch-site");
  if (!origin || (site && site !== "same-origin")) return null;
  try {
    const u = new URL(origin);
    return u.host === host ? u.origin : null;
  } catch {
    return null;
  }
}
