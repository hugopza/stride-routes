/**
 * Personal, single-user connection: ONE Intervals.icu API key (server env) bound
 * to ONE Stride account. Any other signed-in user must never reach the owner's
 * activities, so an incomplete or malformed setup is treated as "off".
 */
export interface IntervalsConfig {
  apiKey: string;
  ownerId: string;
}

export interface IntervalsSetup {
  /** Names (never values) of the server variables that are missing or malformed. */
  missing: string[];
  config: IntervalsConfig | null;
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export function readIntervalsSetup(env: Readonly<Record<string, string | undefined>>): IntervalsSetup {
  const apiKey = env.INTERVALS_API_KEY?.trim() ?? "";
  const ownerId = env.INTERVALS_STRIDE_USER_ID?.trim().toLowerCase() ?? "";
  const missing: string[] = [];
  if (!/^[\x21-\x7e]{8,200}$/.test(apiKey)) missing.push("INTERVALS_API_KEY");
  if (!UUID.test(ownerId)) missing.push("INTERVALS_STRIDE_USER_ID");
  return { missing, config: missing.length ? null : { apiKey, ownerId } };
}
