"use client";

import { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";
import { toast } from "sonner";
import Link from "next/link";
import { Check, Map as MapIcon, Redo2, RotateCcw, Shuffle, X } from "lucide-react";
import type { PlanChange } from "@stride/core";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { LoadingState, PageTitle, WithData, EmptyState } from "@/components/stride/states";
import { SafetyBadge, SessionSummary, StatusBadge, TypeBadge, sessionTargets } from "@/components/stride/session";
import { SafetyBanner } from "@/components/stride/safety-banner";
import { useStride, type StrideData } from "@/components/stride/stride-provider";
import { previewAdaptation, rebuildPlan, type Adaptation, type AdaptationPreview } from "@/lib/engine";
import { toWebItem } from "@/lib/core-mapping";
import { canApply, previewChecks, violationText } from "@/lib/plan-safety";
import { diffDays, formatShortDate, weekStart, weekdayOf } from "@/lib/time";
import type { PlanItem } from "@/lib/types";

const WD_SHORT = ["dl", "dt", "dc", "dj", "dv", "ds", "dg"];

/** One line per change: date · label: title — why (core reasons, Catalan). */
function changeLine(c: PlanChange): string {
  const title = (c.after ?? c.before)?.title ?? c.itemId;
  return `${formatShortDate(c.date)} · ${t.plan.changeLabels[c.type]}: ${title} — ${c.why.map((r) => r.text).join(" ")}`;
}

function ChangeList({ changes, testId }: { changes: PlanChange[]; testId?: string }) {
  return (
    <ul className="list-disc space-y-1 pl-5 text-sm" data-testid={testId}>
      {changes.map((c) => (
        <li key={`${c.type}:${c.itemId}`}>{changeLine(c)}</li>
      ))}
    </ul>
  );
}

function PlanView({ data, initialDay }: { data: StrideData; initialDay: string | null }) {
  const { repo, reload } = useStride();
  const items = data.plan?.items ?? [];
  const [selectedId, setSelectedId] = useState<string | null>(
    () => items.find((i) => i.date === initialDay && i.type !== "rest")?.id ?? items.find((i) => i.date === initialDay)?.id ?? null,
  );
  const [mode, setMode] = useState<"detail" | "change" | "move">("detail");
  const [preview, setPreview] = useState<AdaptationPreview | null>(null);
  const [busy, setBusy] = useState(false);

  const recovery = data.engine.recovery;
  const hold = recovery.hold.active;
  const selected = items.find((i) => i.id === selectedId) ?? null;
  const raceDate = data.race?.startLocal.slice(0, 10) ?? null;
  const currentPhase = items.find((i) => i.date === data.today)?.phase ?? items[0]?.phase;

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

  if (!data.plan || items.length === 0) {
    return (
      <EmptyState
        action={
          <Button size="lg" disabled={busy} onClick={() => void saveUpdate(() => rebuildPlan(data.engine, data.plan, data.history, new Date().toISOString(), "Pla inicial"))}>
            {t.plan.generate}
          </Button>
        }
      >
        {t.plan.empty}
      </EmptyState>
    );
  }

  const close = () => {
    setSelectedId(null);
    setMode("detail");
  };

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
    const checks = previewChecks(preview.validation, preview.issues);
    if (!canApply(checks, preview.diff.changes.length > 0)) {
      toast.error(checks.blocking[0] ? violationText(checks.blocking[0]) : t.plan.noChanges);
      return;
    }
    setBusy(true);
    try {
      await repo.savePlanVersion(preview.next);
      setPreview(null);
      close();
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
    close();
    await reload();
    toast.success(t.plan.status.done, {
      action: { label: t.app.undo, onClick: async () => { await repo.setPlanItemStatus(item.id, "planned"); await reload(); } },
    });
  }

  // Group by ISO week.
  const weeks = new Map<string, PlanItem[]>();
  for (const i of items) weeks.set(weekStart(i.date), [...(weeks.get(weekStart(i.date)) ?? []), i]);

  const isAvailable = (date: string) => data.availability.find((a) => a.weekday === weekdayOf(date))?.available ?? false;
  const moveTargets = selected
    ? [...new Set(items.filter((i) => i.date >= data.today && i.date !== selected.date && i.type !== "race" && !i.blockedBySafety).map((i) => i.date))].filter(isAvailable)
    : [];
  const actionable = (i: PlanItem) => i.type !== "rest" && i.type !== "race" && !i.blockedBySafety && !hold && i.status !== "done" && i.status !== "skipped";
  const checks = preview ? previewChecks(preview.validation, preview.issues) : null;
  const previewItems = preview
    ? preview.diff.changes.flatMap((c) => (c.after ? [toWebItem(c.after)] : []))
    : [];

  return (
    <>
      <PageTitle
        action={
          <div className="flex gap-1">
            {data.canUndo && (
              <Button variant="outline" size="lg" onClick={() => void undo()} aria-label={t.app.undo}>
                <RotateCcw aria-hidden /> {t.app.undo}
              </Button>
            )}
            {data.canRedo && (
              <Button variant="outline" size="lg" onClick={() => void redo()} aria-label={t.plan.redo}>
                <Redo2 aria-hidden /> {t.plan.redo}
              </Button>
            )}
          </div>
        }
      >
        {t.plan.title}
      </PageTitle>

      <div className="mb-4 space-y-3">
        <SafetyBanner />
        {hold && raceDate && (
          <p className="text-sm text-muted-foreground" data-testid="race-suspended">
            {t.safety.raceSuspended}
          </p>
        )}
        {data.autoChange && (
          <Card size="sm" className="bg-muted/50 ring-0" data-testid="auto-change">
            <CardContent className="space-y-1">
              <p className="font-medium">{t.plan.autoChangeTitle}</p>
              <p className="text-sm text-muted-foreground">{data.autoChange.reason}</p>
              <ChangeList changes={data.autoChange.diff.changes.slice(0, 6)} />
            </CardContent>
          </Card>
        )}
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-2 text-sm">
        {currentPhase && (
          <span className="rounded-full bg-primary px-3 py-1 font-medium text-primary-foreground">{t.plan.phase[currentPhase]}</span>
        )}
        {raceDate && (
          <span className="text-muted-foreground">{Math.max(0, Math.ceil(diffDays(data.today, raceDate) / 7))} setmanes per a la cursa</span>
        )}
        <span className="ml-auto text-xs text-muted-foreground">
          {t.plan.version(data.plan.version)} · {data.plan.engineVersion}
        </span>
      </div>

      <div className="space-y-5">
        {[...weeks.entries()].map(([ws, list]) => (
          <section key={ws} aria-label={`Setmana del ${formatShortDate(ws)}`}>
            <h2 className="mb-2 text-sm font-medium text-muted-foreground">
              Setmana del {formatShortDate(ws)} · {t.plan.phase[list[0].phase]}
            </h2>
            <ul className="space-y-2">
              {list.map((i) => (
                <li key={i.id}>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedId(i.id);
                      setMode("detail");
                    }}
                    data-testid={`plan-day-${i.date}`}
                    data-item={i.id}
                    data-kind={i.kind ?? i.type}
                    className={cn(
                      "flex min-h-16 w-full items-center gap-3 rounded-xl border bg-card p-3 text-left transition hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring",
                      i.date === data.today && "border-foreground",
                      (i.date < data.today || i.blockedBySafety) && "opacity-70",
                    )}
                  >
                    <div className="w-11 shrink-0 text-center">
                      <div className="text-xs uppercase text-muted-foreground">{WD_SHORT[weekdayOf(i.date)]}</div>
                      <div className="text-lg font-semibold tabular">{Number(i.date.slice(8, 10))}</div>
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <TypeBadge type={i.type} />
                        <StatusBadge status={i.status} />
                        <SafetyBadge item={i} />
                      </div>
                      <p className={cn("truncate font-medium", (i.status === "skipped" || i.blockedBySafety) && "line-through")}>{i.title}</p>
                      {sessionTargets(i) && <p className="truncate text-xs tabular text-muted-foreground">{sessionTargets(i)}</p>}
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>

      <div className="mt-6 flex justify-center">
        <Button
          variant="ghost"
          disabled={busy}
          onClick={() => void saveUpdate(() => rebuildPlan(data.engine, data.plan, data.history, new Date().toISOString(), "Regenerat manualment"))}
        >
          {t.plan.regenerate}
        </Button>
      </div>

      {/* Session detail */}
      <Dialog open={selected != null && preview == null} onOpenChange={(o) => !o && close()}>
        <DialogContent className="max-h-[85dvh] overflow-y-auto">
          {selected && (
            <>
              <DialogHeader>
                <DialogTitle>
                  {formatShortDate(selected.date)} · {t.plan.phase[selected.phase]}
                </DialogTitle>
                <DialogDescription className="sr-only">{selected.title}</DialogDescription>
              </DialogHeader>
              <SessionSummary item={selected} />
              <p className="text-sm">{selected.description}</p>
              {selected.targetDistanceM != null && selected.type !== "gym" && selected.type !== "rest" && selected.type !== "race" && !selected.blockedBySafety && (
                <Button
                  variant="outline"
                  size="lg"
                  className="h-11"
                  nativeButton={false}
                  data-testid="generate-route-from-session"
                  render={<Link href={`/rutes?distancia=${Math.round(selected.targetDistanceM)}&perfil=run_urban`} />}
                >
                  <MapIcon aria-hidden /> {t.routes.generateFromSession}
                </Button>
              )}
              <Card size="sm" className="bg-muted/50 ring-0">
                <CardContent>
                  <p className="text-xs font-medium uppercase text-muted-foreground">{t.plan.why}</p>
                  <p className="text-sm">{selected.reason}</p>
                </CardContent>
              </Card>

              {actionable(selected) && mode === "detail" && selected.date < data.today && (
                <Button size="lg" className="h-12" onClick={() => void markDone(selected)}>
                  <Check aria-hidden /> {t.plan.markDone}
                </Button>
              )}
              {actionable(selected) && mode === "detail" && selected.date >= data.today && (
                <div className="grid grid-cols-3 gap-2">
                  <Button size="lg" className="h-12" onClick={() => void markDone(selected)}>
                    <Check aria-hidden /> {t.plan.markDone}
                  </Button>
                  <Button size="lg" variant="outline" className="h-12" onClick={() => setMode("change")}>
                    <Shuffle aria-hidden /> {t.plan.change}
                  </Button>
                  <Button size="lg" variant="destructive" className="h-12" onClick={() => propose({ type: "cant_do", itemId: selected.id })}>
                    <X aria-hidden /> {t.plan.cantDo}
                  </Button>
                </div>
              )}
              {mode === "change" && (
                <div className="grid gap-2">
                  {selected.kind === "run" && (
                    <Button size="lg" variant="outline" className="h-12" onClick={() => propose({ type: "soften", itemId: selected.id })}>
                      {t.plan.soften}
                    </Button>
                  )}
                  <Button size="lg" variant="outline" className="h-12" onClick={() => setMode("move")}>
                    {t.plan.move}
                  </Button>
                </div>
              )}
              {mode === "move" && (
                <div>
                  <p className="mb-2 text-sm text-muted-foreground">{t.plan.moveTo}</p>
                  <div className="grid grid-cols-3 gap-2">
                    {moveTargets.map((d) => (
                      <Button
                        key={d}
                        variant="outline"
                        className="h-14 flex-col gap-0"
                        onClick={() => propose({ type: "move", itemId: selected.id, toDate: d })}
                      >
                        <span className="text-xs uppercase">{WD_SHORT[weekdayOf(d)]}</span>
                        <span className="tabular">{formatShortDate(d)}</span>
                      </Button>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </DialogContent>
      </Dialog>

      {/* Adaptation preview: core replan/diff + validatePlan */}
      <Dialog open={preview != null} onOpenChange={(o) => !o && setPreview(null)}>
        <DialogContent className="max-h-[85dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{t.plan.preview}</DialogTitle>
            <DialogDescription>{t.plan.previewIntro}</DialogDescription>
          </DialogHeader>
          {preview && checks && (
            <>
              {(checks.blocking.length > 0 || checks.blockedBySafety.length > 0) && (
                <div role="alert" className="space-y-1 rounded-lg border border-destructive/30 p-3 text-sm text-destructive" data-testid="preview-issues">
                  <p className="font-medium">{t.plan.issuesTitle}</p>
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
              {checks.warnings.length > 0 && (
                <div className="space-y-1 rounded-lg border p-3 text-sm" data-testid="preview-warnings">
                  <p className="font-medium">{t.plan.warningsTitle}</p>
                  <ul className="list-disc pl-5 text-muted-foreground">
                    {checks.warnings.map((v) => (
                      <li key={`${v.ruleId}${v.date}${v.message}`}>{violationText(v)}</li>
                    ))}
                  </ul>
                </div>
              )}
              <ul className="space-y-2">
                {previewItems.map((i) => (
                  <li key={i.id} className="rounded-lg border p-2">
                    <p className="text-xs text-muted-foreground">{formatShortDate(i.date)}</p>
                    <SessionSummary item={i} />
                  </li>
                ))}
              </ul>
            </>
          )}
          <DialogFooter>
            <Button variant="outline" size="lg" onClick={() => setPreview(null)}>
              {t.app.cancel}
            </Button>
            <Button size="lg" onClick={() => void apply()} disabled={busy || !checks || !canApply(checks, (preview?.diff.changes.length ?? 0) > 0)}>
              {t.plan.apply}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function PlanPageInner() {
  const params = useSearchParams();
  return <WithData>{(data) => <PlanView data={data} initialDay={params.get("dia")} />}</WithData>;
}

export default function PlanPage() {
  return (
    <Suspense fallback={<LoadingState />}>
      <PlanPageInner />
    </Suspense>
  );
}
