"use client";
import { isSupabaseConfigured } from "../config";
import { getBrowserSupabase } from "../supabase/client";
import { DemoRepository } from "./demo";
import { SupabaseRepository } from "./supabase";
import { browserStore } from "./storage";
import type { StrideRepository } from "./types";

let repo: StrideRepository | null = null;

/** Pick the data layer: Supabase when configured, otherwise the local demo. */
export function getRepository(): StrideRepository {
  if (repo) return repo;
  const sb = isSupabaseConfigured ? getBrowserSupabase() : null;
  repo = sb ? new SupabaseRepository(sb, browserStore()) : new DemoRepository(browserStore());
  return repo;
}

export type { StrideRepository } from "./types";
