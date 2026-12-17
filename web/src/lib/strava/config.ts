import { DEFAULT_RETENTION_POLICY, createTokenCipher, isStravaEnabled, type TokenCipher } from "@stride/strava";

export interface StravaServerConfig {
  clientId: string;
  clientSecret: string;
  cipher: TokenCipher;
  retentionDays: number;
}

export interface StravaSetup {
  /** Names (never values) of the server variables that are missing or malformed. */
  missing: string[];
  config: StravaServerConfig | null;
}

/** 32 bytes, as base64 or 64 hex characters. */
export function parseKey(v: string | undefined): Uint8Array | null {
  const s = v?.trim();
  if (!s) return null;
  const bytes = /^[0-9a-f]{64}$/i.test(s) ? Buffer.from(s, "hex") : Buffer.from(s, "base64");
  return bytes.length === 32 ? bytes : null;
}

/** 1–7 days: shorter is allowed, never longer than the Strava cache limit. */
function retentionDays(v: string | undefined): number {
  const max = DEFAULT_RETENTION_POLICY.maxCacheDays;
  const n = Number(v);
  return v?.trim() && Number.isInteger(n) && n >= 1 && n <= max ? n : max;
}

export function readStravaSetup(env: Readonly<Record<string, string | undefined>>): StravaSetup {
  const missing: string[] = [];
  const clientId = env.STRAVA_CLIENT_ID?.trim() ?? "";
  const clientSecret = env.STRAVA_CLIENT_SECRET?.trim() ?? "";
  const key = parseKey(env.TOKEN_ENCRYPTION_KEY);
  if (!isStravaEnabled(env)) missing.push("STRAVA_ENABLED");
  if (!/^[1-9]\d*$/.test(clientId)) missing.push("STRAVA_CLIENT_ID");
  if (!clientSecret) missing.push("STRAVA_CLIENT_SECRET");
  if (!key) missing.push("TOKEN_ENCRYPTION_KEY");
  if (!env.SUPABASE_SERVICE_ROLE_KEY?.trim()) missing.push("SUPABASE_SERVICE_ROLE_KEY");
  if (missing.length || !key) return { missing, config: null };
  return {
    missing,
    config: { clientId, clientSecret, cipher: createTokenCipher({ activeKeyId: "k1", keys: { k1: key } }), retentionDays: retentionDays(env.STRAVA_RETENTION_DAYS) },
  };
}
