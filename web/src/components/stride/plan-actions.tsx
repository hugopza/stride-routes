"use client";

import { useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { Check, Map as MapIcon, Shuffle, X } from "lucide-react";
import type { PlanChange } from "@stride/core";
import { t } from "@/i18n";
import { Button } from "@/components/ui/button";
import { useStride, type StrideData } from "@/components/stride/stride-provider";
import { BottomSheet, SheetDescription, SheetFooter, SheetTitle } from "@/components/stride/bottom-sheet";
import { SessionSummary, TYPE_COLOR, coreItemFor } from "@/components/stride/session";
import { cancelledSessions, cantDoFlow, moveTargets, previewAdaptation, rebuildPlan, type Adaptation, type AdaptationPreview, type MoveTarget } from "@/lib/engine";
import { toWebItem } from "@/lib/core-mapping";
import { sessionRoute, sessionRouteHref } from "@/lib/routes/session-route";
import { canApply, previewChecks, violationText } from "@/lib/plan-safety";
import { formatShortDate, weekdayOf } from "@/lib/time";
import type { PlanItem } from "@/lib/types";

export const WD_SHORT = ["dl", "dt", "dc", "dj", "dv", "ds", "dg"];

/** One line per change: date · label: title — why (core reasons, Catalan). */
function changeLine(c: PlanChange): string {
  const title = (c.after ?? c.before)?.title ?? c.itemId;
  return `${formatShortDate(c.date)} · ${t.plan.changeLabels[c.type]}: ${title} — ${c.why.map((r) => r.text).join(" ")}`;
}

export function ChangeList({ changes, testId }: { changes: PlanChange[]; testId?: string }) {
  return (
    <ul className="space-y-1.5 text-sm" data-testid={testId}>
      {changes.map((c) => (
        <li key={`${c.type}:${c.itemId}`} className="rounded-xl bg-surface-2 px-3 py-2">
          {changeLine(c)}
        </li>
      ))}
    </ul>
  );
}

/**
 * Plan mutations shared by Avui and Pla: mark done, propose an adaptation
 * (engine preview + validation), apply, undo/redo. Behaviour is the
 * same as before; only the presentation moved into reusable pieces.
 */
export function usePlanActions(data: StrideData, onChanged?: () => void) {
  const { repo, reload } = useStride();
  const [preview, setPreview] = useState<AdaptationPreview | null>(null);
  const [busy, setBusy] = useState(false);

  async function undo() {
    const v = await repo.undoPlanVersion(data.today);
    await reload();
    if (v) toast(t.plan.undone, { action: { label: t.plan.redo, onClick: () => void redo() } });
  }

  async function redo() {
    const v = await repo.redoPlanVersion(data.today, data.engine.safetyKey);
    await reload();
    if (v) toast(t.plan.redone);
  }

  async function saveUpdate(make: () => ReturnType<typeof rebuildPlan>) {
    setBusy(true);
    try {
      await repo.savePlanVersion(make().next);
      await reload();
      toast.success(t.plan.applied, { action: { label: t.app.undo, onClick: () => void undo() } });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t.app.error);
    } finally {
      setBusy(false);
    }
  }

  function propose(action: Adaptation) {
    if (!data.plan) return;
    const p = previewAdaptation(data.engine, data.plan, data.history, action, new Date().toISOString());
    if (!p) {
      toast.error(action.type === "soften" ? t.plan.softenUnavailable : t.app.error);
      return;
    }
    setPreview(p);
  }

  async function apply() {
    if (!preview) return;
    const checks = previewChecks(preview.validation, preview.issues, preview.warnings);
    if (!canApply(checks, preview.diff.changes.length > 0)) {
      toast.error(checks.blocking[0] ? violationText(checks.blocking[0]) : t.plan.noChanges);
      return;
    }
    setBusy(true);
    try {
      await repo.savePlanVersion(preview.next);
      setPreview(null);
      onChanged?.();
      await reload();
      toast.success(t.plan.applied, { action: { label: t.app.undo, onClick: () => void undo() } });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t.app.error);
    } finally {
      setBusy(false);
    }
  }

  async function markDone(item: PlanItem) {
    await repo.setPlanItemStatus(item.id, "done");
    onChanged?.();
    await reload();
    toast.success(t.plan.status.done, {
      action: {
        label: t.app.undo,
        onClick: async () => {
          await repo.setPlanItemStatus(item.id, "planned");
          await reload();
        },
      },
    });
  }

  return { preview, setPreview, busy, undo, redo, saveUpdate, propose, apply, markDone };
}

export type PlanActions = ReturnType<typeof usePlanActions>;

export function isActionable(item: PlanItem, hold: boolean): boolean {
  return item.type !== "rest" && item.type !== "race" && !item.blockedBySafety && !hold && item.status !== "done" && item.status !== "skipped" && item.status !== "rescheduled";
}

/** Days a session can be moved to (engine `moveTargets`), one button each. */
function MoveGrid({ itemId, targets, actions, onBack }: { itemId: string; targets: MoveTarget[]; actions: PlanActions; onBack: () => void }) {
  return (
    <div>
      <p className="mb-2 eyebrow">{t.plan.moveTo}</p>
      {targets.length === 0 && <p className="text-sm text-muted-foreground">{t.plan.moveNone}</p>}
      <div className="grid grid-cols-4 gap-2">
        {targets.map(({ date: d, outsideAvailability }) => (
          <Button
            key={d}
            variant="secondary"
            className="h-16 flex-col gap-0"
            data-testid={`move-target-${d}`}
            title={outsideAvailability ? t.plan.moveOutside : undefined}
            onClick={() => actions.propose({ type: "move", itemId, toDate: d })}
          >
            <span className="text-[11px] uppercase text-muted-foreground">{WD_SHORT[weekdayOf(d)]}</span>
            <span className="tabular font-semibold">{formatShortDate(d)}</span>
            {outsideAvailability && (
              <span className="text-[10px] text-muted-foreground" aria-label={t.plan.moveOutside}>
                {t.plan.moveOutsideShort}
              </span>
            )}
          </Button>
        ))}
      </div>
      <Button size="lg" variant="ghost" className="mt-2 h-11 w-full" onClick={onBack}>
        {t.app.back}
      </Button>
    </div>
  );
}

/**
 * Fet / Canviar / No puc, then soften / move-to-day. A day is offered for a move whatever the
 * usual availability or the other sessions that day (engine `moveTargets`); a session of a past
 * day of this week that was not done can be moved too. "No puc" first offers to move the session
 * (when there is a day for it), and only then takes it out of the plan.
 */
export function SessionActions({ item, data, actions }: { item: PlanItem; data: StrideData; actions: PlanActions }) {
  const [mode, setMode] = useState<"detail" | "change" | "move" | "cant">("detail");
  const [moveBack, setMoveBack] = useState<"detail" | "change" | "cant">("change");
  const hold = data.engine.recovery.hold.active;
  const actionable = isActionable(item, hold);
  const targets = actionable ? moveTargets(data.engine, data.plan, data.history, item.id) : [];
  const route = sessionRoute(item, coreItemFor(data.plan, item.id));
  const pastMovable = item.date < data.today && targets.length > 0;
  // A session cancelled with "No puc" that day is offered once, with the day's main item.
  const dayItems = (data.plan?.items ?? []).filter((i) => i.date === item.date);
  const mainOfDay = (dayItems.find((i) => i.type !== "rest") ?? dayItems[0])?.id === item.id;
  const openMove = (back: "detail" | "change" | "cant") => {
    setMoveBack(back);
    setMode("move");
  };
  const cantDo = () => {
    if (cantDoFlow(data.engine, data.plan, data.history, item.id) === "offer_move") setMode("cant");
    else actions.propose({ type: "cant_do", itemId: item.id });
  };

  return (
    <div className="space-y-2">
      {mainOfDay && <CancelledMoves date={item.date} data={data} actions={actions} />}
      {actionable && mode === "detail" && item.date < data.today && !pastMovable && (
        <Button size="lg" className="h-12 w-full text-base" onClick={() => void actions.markDone(item)}>
          <Check aria-hidden /> {t.plan.markDone}
        </Button>
      )}
      {actionable && mode === "detail" && pastMovable && (
        <div className="grid grid-cols-2 gap-2">
          <Button size="lg" className="h-12 text-base" onClick={() => void actions.markDone(item)}>
            <Check aria-hidden strokeWidth={2.75} /> {t.plan.markDone}
          </Button>
          <Button size="lg" variant="secondary" className="h-12" data-testid="move-past" onClick={() => openMove("detail")}>
            <Shuffle aria-hidden /> {t.plan.move}
          </Button>
        </div>
      )}
      {actionable && mode === "detail" && item.date >= data.today && (
        <div className="grid grid-cols-[1.3fr_1fr_1fr] gap-2">
          <Button size="lg" className="h-12 text-base" onClick={() => void actions.markDone(item)}>
            <Check aria-hidden strokeWidth={2.75} /> {t.plan.markDone}
          </Button>
          <Button size="lg" variant="secondary" className="h-12" onClick={() => setMode("change")}>
            <Shuffle aria-hidden /> {t.plan.change}
          </Button>
          <Button size="lg" variant="destructive" className="h-12" onClick={cantDo}>
            <X aria-hidden /> {t.plan.cantDo}
          </Button>
        </div>
      )}
      {mode === "change" && (
        <div className="grid gap-2">
          {item.kind === "run" && (
            <Button size="lg" variant="secondary" className="h-12" onClick={() => actions.propose({ type: "soften", itemId: item.id })}>
              {t.plan.soften}
            </Button>
          )}
          <Button size="lg" variant="secondary" className="h-12" onClick={() => openMove("change")}>
            {t.plan.move}
          </Button>
          <Button size="lg" variant="ghost" className="h-11" onClick={() => setMode("detail")}>
            {t.app.back}
          </Button>
        </div>
      )}
      {mode === "cant" && (
        <div className="grid gap-2" data-testid="cant-do-choice">
          <p className="text-sm text-muted-foreground">{t.plan.cantDoAsk}</p>
          <Button size="lg" variant="secondary" className="h-12" onClick={() => openMove("cant")}>
            <Shuffle aria-hidden /> {t.plan.move}
          </Button>
          <Button size="lg" variant="destructive" className="h-12" onClick={() => actions.propose({ type: "cant_do", itemId: item.id })}>
            <X aria-hidden /> {t.plan.cantDoConfirm}
          </Button>
          <Button size="lg" variant="ghost" className="h-11" onClick={() => setMode("detail")}>
            {t.app.back}
          </Button>
        </div>
      )}
      {mode === "move" && <MoveGrid itemId={item.id} targets={targets} actions={actions} onBack={() => setMode(moveBack)} />}
      {route && mode === "detail" && (
        <Button
          variant="outline"
          size="lg"
          className="h-11 w-full"
          nativeButton={false}
          data-testid="generate-route-from-session"
          render={<Link href={sessionRouteHref(route)} />}
        >
          <MapIcon aria-hidden /> {t.routes.generateFromSession}
        </Button>
      )}
    </div>
  );
}

/**
 * A day left as rest by "No puc": the cancelled session can still be moved to today or a later day
 * of its week (engine `cancelledSessions` / `moveTargets`, same rules as a missed session).
 */
export function CancelledMoves({ date, data, actions }: { date: string; data: StrideData; actions: PlanActions }) {
  const [open, setOpen] = useState<string | null>(null);
  const items = cancelledSessions(data.engine, data.plan, data.history, date)
    .map((c) => ({ item: c, targets: moveTargets(data.engine, data.plan, data.history, c.id) }))
    .filter((c) => c.targets.length > 0);
  if (items.length === 0) return null;
  return (
    <div className="space-y-2">
      {items.map(({ item, targets }) => (
        <div key={item.id} className="space-y-2 rounded-2xl bg-surface-2 p-3" data-testid={`cancelled-${item.id}`}>
          <div>
            <p className="eyebrow">{t.plan.cancelledTitle}</p>
            <p className="text-sm font-semibold">{item.title}</p>
            <p className="text-xs text-muted-foreground">{t.plan.cancelledHint}</p>
          </div>
          {open === item.id ? (
            <MoveGrid itemId={item.id} targets={targets} actions={actions} onBack={() => setOpen(null)} />
          ) : (
            <Button size="lg" variant="secondary" className="h-12 w-full" data-testid="move-cancelled" onClick={() => setOpen(item.id)}>
              <Shuffle aria-hidden /> {t.plan.move}
            </Button>
          )}
        </div>
      ))}
    </div>
  );
}

/** Adaptation preview: core replan/diff + validatePlan, as a bottom sheet. */
export function AdaptationPreviewSheet({ actions }: { actions: PlanActions }) {
  const { preview, setPreview, busy, apply } = actions;
  const checks = preview ? previewChecks(preview.validation, preview.issues, preview.warnings) : null;
  const previewItems = preview ? preview.diff.changes.flatMap((c) => (c.after ? [toWebItem(c.after)] : [])) : [];
  return (
    <BottomSheet open={preview != null} onOpenChange={(o) => !o && setPreview(null)}>
      <div className="space-y-4 pt-2">
        <div className="space-y-1">
          <SheetTitle>{t.plan.preview}</SheetTitle>
          <SheetDescription>{t.plan.previewIntro}</SheetDescription>
        </div>
        {preview && checks && (
          <>
            {(checks.blocking.length > 0 || checks.blockedBySafety.length > 0) && (
              <div role="alert" className="space-y-1 rounded-2xl border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive" data-testid="preview-issues">
                <p className="font-semibold">{t.plan.issuesTitle}</p>
                <ul className="list-disc pl-5">
                  {checks.blocking.map((v) => (
                    <li key={`${v.ruleId}${v.date}${v.message}`}>{violationText(v)}</li>
                  ))}
                  {checks.blockedBySafety.map((id) => (
                    <li key={id}>
                      {id}: {t.plan.blocked}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {preview.diff.changes.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t.plan.noChanges}</p>
            ) : (
              <ChangeList changes={preview.diff.changes} testId="preview-changes" />
            )}
            {preview.extendedDays.length > 0 && (
              <p className="rounded-2xl bg-surface-2 px-3 py-2 text-sm text-muted-foreground" data-testid="preview-extended-day">
                {t.plan.moveExtraDay}
              </p>
            )}
            {checks.warnings.length > 0 && (
              <div className="space-y-1 rounded-2xl border border-warning/40 bg-warning/5 p-3 text-sm" data-testid="preview-warnings">
                <p className="font-semibold">{t.plan.warningsTitle}</p>
                <ul className="list-disc pl-5 text-muted-foreground">
                  {checks.warnings.map((v) => (
                    <li key={`${v.ruleId}${v.date}${v.message}`}>{violationText(v)}</li>
                  ))}
                </ul>
              </div>
            )}
            {previewItems.length > 0 && (
              <ul className="space-y-2">
                {previewItems.map((i) => (
                  <li key={i.id} className="relative overflow-hidden rounded-2xl border border-border bg-card p-3 pl-4">
                    <span className="absolute inset-y-0 left-0 w-1" style={{ background: TYPE_COLOR[i.type] }} aria-hidden />
                    <p className="eyebrow">{formatShortDate(i.date)}</p>
                    <SessionSummary item={i} />
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
        <SheetFooter>
          <Button variant="outline" size="lg" className="h-12 flex-1" onClick={() => setPreview(null)}>
            {t.app.cancel}
          </Button>
          <Button size="lg" className="h-12 flex-1" onClick={() => void apply()} disabled={busy || !checks || !canApply(checks, (preview?.diff.changes.length ?? 0) > 0)}>
            {t.plan.apply}
          </Button>
        </SheetFooter>
      </div>
    </BottomSheet>
  );
}
