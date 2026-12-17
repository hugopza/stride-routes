import { createTokenCipher, type TokenCipher } from "@stride/strava";
import { parseKey } from "../strava/config";

/**
 * The owner's connection: ONE Intervals.icu API key (server env) bound to ONE Stride
 * account. Any other signed-in user must never reach the owner's activities, so an
 * incomplete or malformed setup is treated as "off".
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

type Env = Readonly<Record<string, string | undefined>>;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export const isApiKey = (v: unknown): v is string => typeof v === "string" && /^[\x21-\x7e]{8,200}$/.test(v);

export function readIntervalsSetup(env: Env): IntervalsSetup {
  const apiKey = env.INTERVALS_API_KEY?.trim() ?? "";
  const ownerId = env.INTERVALS_STRIDE_USER_ID?.trim().toLowerCase() ?? "";
  const missing: string[] = [];
  if (!isApiKey(apiKey)) missing.push("INTERVALS_API_KEY");
  if (!UUID.test(ownerId)) missing.push("INTERVALS_STRIDE_USER_ID");
  return { missing, config: missing.length ? null : { apiKey, ownerId } };
}

/**
 * Other people's own keys. null = not offered.
 *
 * OFF unless the server sets INTERVALS_PERSONAL_KEYS=1: the Intervals.icu API terms in force
 * from 31 December 2026 (clauses 3.1 and 8.2) ask apps for several people to use OAuth instead
 * of collecting personal keys. Read docs/open-to-testers.md before turning it on.
 */
export function personalKeyCipher(env: Env): TokenCipher | null {
  if (env.INTERVALS_PERSONAL_KEYS?.trim() !== "1") return null;
  const key = parseKey(env.TOKEN_ENCRYPTION_KEY);
  return key && createTokenCipher({ activeKeyId: "k1", keys: { k1: key }, provider: "intervals" });
}
