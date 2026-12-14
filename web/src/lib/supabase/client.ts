"use client";
import { createBrowserClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";
import { patientFetch } from "./session-cookies";
import { isSupabaseConfigured, supabaseAnonKey, supabaseUrl } from "../config";

let client: SupabaseClient | null = null;

export const createAppClient = (url: string, key: string, fetcher?: typeof fetch): SupabaseClient =>
  createBrowserClient(url, key, { isSingleton: false, global: { fetch: patientFetch(fetcher) } });

/** Browser Supabase client (anon/publishable key only; RLS enforces access). */
export function getBrowserSupabase(): SupabaseClient | null {
  if (!isSupabaseConfigured) return null;
  client ??= createAppClient(supabaseUrl, supabaseAnonKey);
  return client;
}
