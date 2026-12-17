/** PostgREST / Postgres codes for "that table or function does not exist (yet)": a migration is not applied. */
export const isMissingTable = (e: { code?: string } | null): boolean => e?.code === "PGRST205" || e?.code === "42P01";
export const isMissingFunction = (e: { code?: string } | null): boolean => e?.code === "PGRST202" || e?.code === "42883";
