import { StravaError } from "./errors.ts";

export type StravaFetch = (url: string, init: RequestInit & { cache: "no-store" }) => Promise<Response>;

export async function fetchStrava(
  fetch: StravaFetch,
  url: URL,
  init: RequestInit,
): Promise<Response> {
  if (init.signal?.aborted) throw new StravaError("aborted");
  try {
    return await fetch(url.href, { ...init, redirect: "error", cache: "no-store" });
  } catch {
    // Transport errors can contain credentials, request details, or response data.
    throw new StravaError(init.signal?.aborted ? "aborted" : "network");
  }
}

export async function readJson(response: Response, signal?: AbortSignal): Promise<unknown> {
  try {
    return await response.json() as unknown;
  } catch {
    throw new StravaError(signal?.aborted ? "aborted" : "invalid_response");
  }
}

export function discardBody(response: Response): void {
  void response.body?.cancel().catch(() => undefined);
}
