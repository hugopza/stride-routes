import { AUTO_SYNC_MS, type ActivitySync, type ActivitySyncState } from "./activity-sync";

/**
 * Several sources as one. The history is as recent as the source that answered last, so a source
 * that fails or is no longer paid for never holds the plan back. Only the sources that are due run.
 */
export function combineSyncs(sources: readonly ActivitySync[], now: () => number = Date.now): ActivitySync {
  const read = async () => {
    const states = await Promise.all(sources.map((s) => s.state().catch(() => null)));
    return sources.flatMap((source, i) => (states[i] ? [{ source, state: states[i] }] : []));
  };
  const isDue = (s: ActivitySyncState) => s.lastSyncedAt == null || now() - Date.parse(s.lastSyncedAt) >= AUTO_SYNC_MS;
  return {
    async state() {
      const all = await read();
      if (!all.length) return null;
      const last = all.flatMap((x) => x.state.lastSyncedAt ?? []).sort((a, b) => Date.parse(b) - Date.parse(a))[0] ?? null;
      return { active: all.some((x) => x.state.active), lastSyncedAt: last, due: all.some((x) => isDue(x.state)) };
    },
    async run() {
      const due = (await read()).filter((x) => isDue(x.state));
      const done = await Promise.all(due.map((x) => x.source.run().catch(() => false)));
      return done.some(Boolean);
    },
  };
}
