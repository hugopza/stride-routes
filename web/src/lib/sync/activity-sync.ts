/**
 * Contract between the data provider and an automatic activity source.
 * Provider-independent: the app syncs when opened or resumed, throttled.
 */

/** Automatic syncs (app opened or resumed) run at most this often. */
export const AUTO_SYNC_MS = 15 * 60_000;

export interface ActivitySyncState {
  /** False when the user has to reconnect. */
  active: boolean;
  lastSyncedAt: string | null;
  /** Something has to be read now. Without it, `lastSyncedAt` decides. */
  due?: boolean;
}

export interface ActivitySync {
  /** null = no connected source (or it cannot be read). */
  state(): Promise<ActivitySyncState | null>;
  /** Re-fetch the history window. True when it is now up to date. */
  run(): Promise<boolean>;
}
