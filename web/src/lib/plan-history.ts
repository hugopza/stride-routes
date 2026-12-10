/**
 * Plan history on top of core `createHistory` / `undo` / `redo`.
 *
 * Persistence model (demo and Supabase): versions are never deleted.
 * - current version = the latest version (by number) whose `revertedAt` is null;
 * - undone stack   = reverted versions undone after the newest still-active
 *   version was created, ordered by `revertedAt` (most recent last). Appending a
 *   new version therefore clears the redo stack, exactly like core `appendVersion`.
 *
 * Undo/redo only move the "current" pointer (core semantics). User statuses
 * ("done", "missed") are tracking data and are carried to the target version.
 * Undo is offered only for user changes whose diff touches no past day, and
 * redo only while the safety state is the one the version was built for.
 */
import { diffPlans, redo as coreRedo, undo as coreUndo, type PlanHistory } from "@stride/core";
import type { ISODate, PlanItem, PlanVersion } from "./types";

export function activeVersion(versions: PlanVersion[]): PlanVersion | null {
  const live = versions.filter((v) => v.revertedAt == null).sort((a, b) => a.version - b.version);
  return live.at(-1) ?? null;
}

export function undoneStack(versions: PlanVersion[]): PlanVersion[] {
  const live = versions.filter((v) => v.revertedAt == null);
  const newestLive = live.reduce((m, v) => (v.createdAt > m ? v.createdAt : m), "");
  return versions
    .filter((v) => v.revertedAt != null && v.revertedAt >= newestLive && v.core)
    // Same instant: undo walks down the lineage, so the lower version was undone later.
    .sort((a, b) => (a.revertedAt as string).localeCompare(b.revertedAt as string) || b.version - a.version);
}

/** Core history built from persisted versions (null when the active version predates core). */
export function toCoreHistory(versions: PlanVersion[]): PlanHistory | null {
  const active = activeVersion(versions);
  if (!active?.core) return null;
  return {
    versions: versions.filter((v) => v.core).map((v) => v.core!),
    currentId: active.core.id,
    undone: undoneStack(versions).map((v) => v.core!.id),
  };
}

const byCoreId = (versions: PlanVersion[], id: string) => versions.find((v) => v.core?.id === id) ?? null;

/** True when going from `from` to `to` would change no day before `today`. */
export function changesOnlyFuture(from: PlanVersion, to: PlanVersion, today: ISODate): boolean {
  if (!from.core || !to.core) return false;
  const diff = diffPlans(from.core, to.core, { fromDate: "0000-01-01" });
  return diff.changes.every((c) => c.date >= today);
}

export interface HistoryMove {
  from: PlanVersion;
  to: PlanVersion;
}

/** Target of an undo (core `undo`), or null when not allowed. */
export function planUndo(versions: PlanVersion[], today: ISODate): HistoryMove | null {
  const h = toCoreHistory(versions);
  const from = activeVersion(versions);
  if (!h || !from || from.source !== "user") return null;
  const next = coreUndo(h);
  if (next.currentId === h.currentId) return null;
  const to = byCoreId(versions, next.currentId);
  if (!to || !changesOnlyFuture(from, to, today)) return null;
  return { from, to };
}

/** Target of a redo (core `redo`), or null when not allowed. */
export function planRedo(versions: PlanVersion[], today: ISODate, safetyKey: string | null): HistoryMove | null {
  const h = toCoreHistory(versions);
  const from = activeVersion(versions);
  if (!h || !from || h.undone.length === 0) return null;
  const next = coreRedo(h);
  const to = byCoreId(versions, next.currentId);
  if (!to || to.core?.parentId !== from.core?.id) return null;
  if (safetyKey != null && to.safetyKey !== safetyKey) return null;
  if (!changesOnlyFuture(from, to, today)) return null;
  return { from, to };
}

/** Items of `target` with the user statuses ("done"/"missed") recorded on `source`. */
export function carryStatuses(source: PlanItem[], target: PlanItem[]): PlanItem[] {
  const st = new Map(source.filter((i) => i.status === "done" || i.status === "missed").map((i) => [i.id, i.status]));
  return target.map((i) => (st.has(i.id) && !i.blockedBySafety ? { ...i, status: st.get(i.id)! } : i));
}
