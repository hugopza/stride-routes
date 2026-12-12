import { createHash, timingSafeEqual } from "node:crypto";
import { StravaError } from "./errors";

export const STRAVA_ORIGIN = "https://www.strava.com";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export function isInteger(value: unknown, min: number, max = Number.MAX_SAFE_INTEGER): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max;
}

export function stravaId(value: unknown): string | null {
  if (isInteger(value, 1)) return String(value);
  if (typeof value !== "string" || !/^[1-9]\d{0,18}$/.test(value)) return null;
  return BigInt(value) <= BigInt("9223372036854775807") ? value : null;
}

export function recordId(value: unknown): string | null {
  if (!isRecord(value)) return null;
  return stravaId(value.id_str ?? value.id);
}

export function constantTimeEqual(left: string, right: string): boolean {
  // Hash both inputs so timingSafeEqual always compares buffers of the same length.
  const digest = (value: string) => createHash("sha256").update(value, "utf16le").digest();
  return timingSafeEqual(digest(left), digest(right));
}

export function singleQueryValue(query: URLSearchParams, name: string): string | null {
  const values = query.getAll(name);
  return values.length === 1 ? (values[0] ?? null) : null;
}
