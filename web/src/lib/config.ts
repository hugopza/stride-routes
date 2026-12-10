/** Runtime configuration. Only NEXT_PUBLIC_* values may be read on the client. */
export const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
export const supabaseAnonKey =
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";

/** Demo mode is the default whenever Supabase env is missing (or forced). */
export const isSupabaseConfigured =
  supabaseUrl.length > 0 && supabaseAnonKey.length > 0 && process.env.NEXT_PUBLIC_FORCE_DEMO !== "1";

export const isDemoMode = !isSupabaseConfigured;
