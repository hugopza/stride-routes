import { supabaseAnonKey, supabaseUrl } from "./config";

export const MIN_PASSWORD = 8;
export const NEW_PASSWORD_PATH = "/auth/nova-contrasenya";

export type AuthProblem = "credentials" | "unconfirmed" | "exists" | "weak" | "same" | "limit" | "closed" | "email" | "network" | "other";

/** Supabase Auth error → what to tell the person. Never shows the raw message. */
export function authProblem(error: { code?: string; status?: number; name?: string } | null | undefined): AuthProblem {
  switch (error?.code) {
    case "invalid_credentials":
    case "user_not_found":
      return "credentials";
    case "email_not_confirmed":
      return "unconfirmed";
    case "user_already_exists":
    case "email_exists":
      return "exists";
    case "weak_password":
      return "weak";
    case "same_password":
      return "same";
    case "signup_disabled":
    case "otp_disabled":
      return "closed";
    case "email_address_invalid":
    case "email_address_not_authorized":
    case "validation_failed":
      return "email";
    case "over_email_send_rate_limit":
    case "over_request_rate_limit":
      return "limit";
  }
  if (error?.status === 429) return "limit";
  if (error?.status === 0 || error?.name === "AuthRetryableFetchError" || error?.name === "TypeError") return "network";
  return "other";
}

/** Whether the project accepts new accounts. null when it cannot be known: the option is then not offered. */
export async function signupOpen(get: typeof fetch = fetch): Promise<boolean | null> {
  try {
    const r = await get(`${supabaseUrl}/auth/v1/settings`, { headers: { apikey: supabaseAnonKey } });
    const s = (await r.json()) as { disable_signup?: unknown };
    return typeof s.disable_signup === "boolean" ? !s.disable_signup : null;
  } catch {
    return null;
  }
}

/** Where an e-mail link may land after the callback. Anything else goes home. */
export function callbackTarget(next: string | null): string {
  return next === NEW_PASSWORD_PATH ? NEW_PASSWORD_PATH : "/";
}
