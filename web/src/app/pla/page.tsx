"use client";

import { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";
import { toast } from "sonner";
import Link from "next/link";
import { Check, Map as MapIcon, RotateCcw, Shuffle, X } from "lucide-react";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { LoadingState, PageTitle, WithData, EmptyState } from "@/components/stride/states";
import { SessionSummary, StatusBadge, TypeBadge, sessionTargets } from "@/components/stride/session";
import { buildPlan, useStride, type StrideData } from "@/components/stride/stride-provider";
import { previewCantDo, previewMove, previewSoften, type AdaptationPreview } from "@/lib/engine";
import { adaptationIssues, type PlanIssue } from "@/lib/plan-safety";
import { diffDays, formatShortDate, weekStart, weekdayOf } from "@/lib/time";
import type { PlanItem } from "@/lib/types";

const WD_SHORT = ["dl", "dt", "dc", "dj", "dv", "ds", "dg"];

function changedItems(before: PlanItem[], after: PlanItem[]) {
  const key = (i: PlanItem) => `${i.date}|${i.type}|${i.status}|${i.targetDistanceM}|${i.title}`;
  const beforeByDate = new Map(before.map((i) => [i.date, i]));
  return after.filter((i) => {
    const b = beforeByDate.get(i.date);
    return !b || key(b) !== key(i);
  });
}

function PlanView({ data, initialDay }: { data: StrideData; initialDay: string | null }) {
  const { repo, reload } = useStride();
  const items = data.plan?.items ?? [];
  const [selectedId, setSelectedId] = useState<string | null>(() => items.find((i) => i.date === initialDay)?.id ?? null);
  const [mode, setMode] = useState<"detail" | "change" | "move">("detail");
  const [preview, setPreviewState] = useState<(AdaptationPreview & { reason: string; issues: PlanIssue[] }) | null>(null);
  const [busy, setBusy] = useState(false);

  const selected = items.find((i) => i.id === selectedId) ?? null;
  // Every adaptation is validated before preview (and again before save).
  const setPreview = (p: (AdaptationPreview & { reason: string }) | null) =>
    setPreviewState(p ? { ...p, issues: adaptationIssues(items, p.items, data.availability, data.today) } : null);
  const raceDate = data.race?.startLocal.slice(0, 10) ?? null;
  const currentPhase = items.find((i) => i.date === data.today)?.phase ?? items[0]?.phase;

  if (!data.plan || items.length === 0) {
    return (
      <EmptyState
        action={
          <Button size="lg" onClick={async () => { await repo.savePlanVersion(buildPlan(data), "Pla inicial"); await reload(); }}>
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
    await repo.undoLastPlanVersion(data.today);
    await reload();
    toast(t.plan.undone);
  }

  async function apply() {
    if (!preview) return;
    const issues = adaptationIssues(items, preview.items, data.availability, data.today);
    if (issues.length) {
      toast.error(issues[0].message);
      return;
    }
    setBusy(true);
    try {
      await repo.savePlanVersion(preview.items, preview.reason);
      setPreview(null);
      close();
      await reload();
      toast.success(t.plan.applied, { action: { label: t.app.undo, onClick: () => void undo() } });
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

  async function regenerate() {
    // Past days are kept verbatim: regeneration only replaces today/future.
    await repo.savePlanVersion([...items.filter((i) => i.date < data.today), ...buildPlan(data)], "Regenerat manualment");
    await reload();
    toast.success(t.plan.applied, { action: { label: t.app.undo, onClick: () => void undo() } });
  }

  // Group by ISO week.
  const weeks = new Map<string, PlanItem[]>();
  for (const i of items) weeks.set(weekStart(i.date), [...(weeks.get(weekStart(i.date)) ?? []), i]);

  const moveTargets = selected
    ? items.filter(
        (i) =>
          i.id !== selected.id &&
          i.date >= data.today &&
          i.status === "planned" &&
          (data.availability.find((a) => a.weekday === weekdayOf(i.date))?.available ?? false),
      )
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
          </div>
        }
      >
        {t.plan.title}
      </PageTitle>

      <div className="mb-4 flex flex-wrap items-center gap-2 text-sm">
        {currentPhase && (
          <span className="rounded-full bg-primary px-3 py-1 font-medium text-primary-foreground">
            {t.plan.phase[currentPhase]}
          </span>
        )}
        {raceDate && (
          <span className="text-muted-foreground">
            {Math.max(0, Math.ceil(diffDays(data.today, raceDate) / 7))} setmanes per a la cursa
          </span>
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
                    className={cn(
                      "flex min-h-16 w-full items-center gap-3 rounded-xl border bg-card p-3 text-left transition hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring",
                      i.date === data.today && "border-foreground",
                      i.date < data.today && "opacity-70",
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
                      </div>
                      <p className={cn("truncate font-medium", i.status === "skipped" && "line-through")}>{i.title}</p>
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
        <Button variant="ghost" onClick={() => void regenerate()}>
          {t.plan.regenerate}
        </Button>
      </div>

      {/* Session detail */}
      <Dialog open={selected != null && preview == null} onOpenChange={(o) => !o && close()}>
        <DialogContent className="max-h-[85dvh] overflow-y-auto">
          {selected && (
            <>
              <DialogHeader>
                <DialogTitle>{formatShortDate(selected.date)} · {t.plan.phase[selected.phase]}</DialogTitle>
                <DialogDescription className="sr-only">{selected.title}</DialogDescription>
              </DialogHeader>
              <SessionSummary item={selected} />
              <p className="text-sm">{selected.description}</p>
              {selected.targetDistanceM != null && selected.type !== "gym" && selected.type !== "rest" && (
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

              {selected.type !== "rest" && selected.status !== "done" && selected.status !== "skipped" && mode === "detail" && selected.date < data.today && (
                <Button size="lg" className="h-12" onClick={() => void markDone(selected)}>
                  <Check aria-hidden /> {t.plan.markDone}
                </Button>
              )}
              {selected.type !== "rest" && selected.status !== "done" && selected.status !== "skipped" && mode === "detail" && selected.date >= data.today && (
                <div className="grid grid-cols-3 gap-2">
                  <Button size="lg" className="h-12" onClick={() => void markDone(selected)}>
                    <Check aria-hidden /> {t.plan.markDone}
                  </Button>
                  <Button size="lg" variant="outline" className="h-12" onClick={() => setMode("change")}>
                    <Shuffle aria-hidden /> {t.plan.change}
                  </Button>
                  <Button
                    size="lg"
                    variant="destructive"
                    className="h-12"
                    onClick={() => setPreview({ ...previewCantDo(items, selected.id, data.availability), reason: `No puc: ${selected.title} (${selected.date})` })}
                  >
                    <X aria-hidden /> {t.plan.cantDo}
                  </Button>
                </div>
              )}
              {mode === "change" && (
                <div className="grid gap-2">
                  <Button
                    size="lg"
                    variant="outline"
                    className="h-12"
                    onClick={() => setPreview({ ...previewSoften(items, selected.id), reason: `Més suau: ${selected.title} (${selected.date})` })}
                  >
                    {t.plan.soften}
                  </Button>
                  <Button size="lg" variant="outline" className="h-12" onClick={() => setMode("move")}>
                    {t.plan.move}
                  </Button>
                </div>
              )}
              {mode === "move" && (
                <div>
                  <p className="mb-2 text-sm text-muted-foreground">{t.plan.moveTo}</p>
                  <div className="grid grid-cols-3 gap-2">
                    {moveTargets.map((m) => (
                      <Button
                        key={m.id}
                        variant="outline"
                        className="h-14 flex-col gap-0"
                        onClick={() => setPreview({ ...previewMove(items, selected.id, m.date), reason: `Moure ${selected.title} al ${m.date}` })}
                      >
                        <span className="text-xs uppercase">{WD_SHORT[weekdayOf(m.date)]}</span>
                        <span className="tabular">{formatShortDate(m.date)}</span>
                      </Button>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </DialogContent>
      </Dialog>

      {/* Adaptation preview */}
      <Dialog open={preview != null} onOpenChange={(o) => !o && setPreview(null)}>
        <DialogContent className="max-h-[85dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{t.plan.preview}</DialogTitle>
            <DialogDescription>{t.plan.previewIntro}</DialogDescription>
          </DialogHeader>
          {preview && (
            <>
              {preview.issues.length > 0 && (
                <ul role="alert" className="space-y-1 rounded-lg border border-destructive/30 p-3 text-sm text-destructive" data-testid="preview-issues">
                  {preview.issues.map((i) => (
                    <li key={i.message}>{i.message}</li>
                  ))}
                </ul>
              )}
              <ul className="list-disc space-y-1 pl-5 text-sm" data-testid="preview-changes">
                {preview.changes.map((c) => (
                  <li key={c}>{c}</li>
                ))}
              </ul>
              <ul className="space-y-2">
                {changedItems(items, preview.items).map((i) => (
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
            <Button size="lg" onClick={() => void apply()} disabled={busy || !preview?.changes.length || (preview?.issues.length ?? 0) > 0}>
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
