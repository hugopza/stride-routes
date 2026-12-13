"use client";

import { useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, ArrowRight, Phone, ShieldAlert, Sparkles } from "lucide-react";
import type { PlanChange } from "@stride/core";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { NewCheckIn } from "@/lib/repo/types";
import { browserStore } from "@/lib/repo/storage";
import { hasRedFlag, proposalKey, safetyFingerprint, writeDecision, type SafetyDecision } from "@/lib/safety-consent";
import { toWebItem } from "@/lib/core-mapping";
import { painWhy } from "@/lib/pain";
import { protectionKey, protectionOf, returnSteps, type ProtectionLevel, type ReturnSteps } from "@/lib/protection";
import { formatShortDate } from "@/lib/time";
import { BottomSheet, SheetTitle } from "./bottom-sheet";
import { TYPE_COLOR, sessionTargets } from "./session";
import { useStride, type StrideData } from "./stride-provider";

/** Unique, ordered texts (core reasons/advice can repeat across lists). */
function uniqueTexts(...lists: Array<Array<{ text: string }>>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const l of lists) {
    for (const r of l) {
      if (seen.has(r.text)) continue;
      seen.add(r.text);
      out.push(r.text);
    }
  }
  return out;
}

function summaryText(changes: PlanChange[], suspend: boolean): string {
  const n = (k: PlanChange["type"]) => changes.filter((c) => c.type === k).length;
  const parts = [
    n("removed") ? t.safety.summary.removed(n("removed"), suspend) : null,
    n("modified") ? t.safety.summary.modified(n("modified")) : null,
    n("added") ? t.safety.summary.added(n("added")) : null,
  ].filter(Boolean) as string[];
  return parts.join(t.safety.summary.and);
}

/** Red-flag check-ins answered by the current notice (acknowledged once). */
function redFlagKey(data: StrideData): string {
  return proposalKey(data.checkins.filter(hasRedFlag).flatMap((c) => safetyFingerprint(c) ?? []));
}

function useAttest() {
  const { data, repo, reload } = useStride();
  const [busy, setBusy] = useState(false);
  async function attest(patch: Partial<NewCheckIn>, message: string) {
    if (!data) return;
    setBusy(true);
    try {
      await repo.addCheckin({ date: data.today, kind: "pre", feeling: null, reasons: [], pain: false, painNote: null, rpe: null, activityId: null, ...patch });
      toast.success(message);
      await reload();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t.app.error);
    } finally {
      setBusy(false);
    }
  }
  return { busy, attest };
}

function ChangeRow({ c }: { c: PlanChange }) {
  const before = c.before ? toWebItem(c.before) : null;
  const after = c.after ? toWebItem(c.after) : null;
  const ref = after ?? before;
  if (!ref) return null;
  return (
    <li className="relative flex items-center gap-3 overflow-hidden rounded-xl bg-surface-2 py-2.5 pr-3 pl-4 text-sm">
      <span className="absolute inset-y-0 left-0 w-1" style={{ background: TYPE_COLOR[(before ?? ref).type] }} aria-hidden />
      <span className="w-12 shrink-0 text-xs font-semibold tabular text-muted-foreground">{formatShortDate(c.date)}</span>
      <span className="min-w-0 flex-1">
        <span className={cn("block truncate", c.type === "removed" && "line-through opacity-70")}>{before?.title ?? ref.title}</span>
        {c.type === "modified" && after && (
          <span className="flex items-center gap-1 text-xs text-muted-foreground">
            <ArrowRight className="size-3" aria-hidden /> {after.title}
            {sessionTargets(after, c.after) ? ` · ${sessionTargets(after, c.after)}` : ""}
          </span>
        )}
        {c.type === "removed" && <span className="block text-xs text-muted-foreground">{t.safety.removedLabel}</span>}
        {c.type === "added" && after && <span className="block text-xs text-muted-foreground">{sessionTargets(after, c.after)}</span>}
      </span>
    </li>
  );
}

/**
 * One proposal card on Avui with sporting advice (tiredness, a low day, a plain cold):
 * "Et proposem … perquè …", affected sessions, and the user's choice. The decision is stored and
 * the card disappears for good. Protections are never asked here: see `ProtectionNotice`.
 */
export function SafetyProposalCard() {
  const { data, repo, reload } = useStride();
  const [busy, setBusy] = useState(false);
  if (!data?.proposal) return null;
  const p = data.proposal;
  const changes = p.update.diff?.changes ?? [];
  const reasons = uniqueTexts(p.recovery.reasons, p.recovery.advice);

  async function decide(decision: SafetyDecision["decision"]) {
    if (!data?.proposal) return;
    setBusy(true);
    try {
      if (decision === "accepted") await repo.savePlanVersion(p.update.next);
      writeDecision(browserStore(), data.decisionScope, {
        key: p.key,
        decision,
        at: new Date().toISOString(),
        date: data.today,
        cause: p.cause,
        fingerprints: p.fingerprints,
        changes: changes.map((c) => ({ itemId: c.itemId, date: c.date, type: c.type, title: (c.before ?? c.after)?.title ?? c.itemId })),
      });
      toast.success(decision === "accepted" ? t.safety.acceptedToast : t.safety.keptToast);
      await reload();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t.app.error);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      aria-labelledby="proposal-title"
      data-testid="safety-proposal"
      className="animate-rise overflow-hidden rounded-[1.5rem] border border-warning/40 bg-card shadow-(--shadow-card)"
    >
      <div className="space-y-3 p-4">
        <p className="flex items-center gap-1.5 text-xs font-bold tracking-wider text-warning uppercase">
          <Sparkles className="size-3.5" aria-hidden /> {t.safety.proposalEyebrow}
        </p>
        <h2 id="proposal-title" className="text-lg leading-snug font-bold tracking-tight">
          {t.safety.proposalLead} {summaryText(changes, false)}
          <span className="font-medium text-muted-foreground">
            {" "}
            — {t.safety.because} {t.safety.causes[p.cause]}.
          </span>
        </h2>
        <div>
          <p className="mb-1.5 eyebrow">{t.safety.affected}</p>
          <ul className="space-y-1.5" data-testid="proposal-changes">
            {changes.slice(0, 6).map((c) => (
              <ChangeRow key={`${c.type}:${c.itemId}`} c={c} />
            ))}
          </ul>
        </div>
        {reasons.length > 0 && (
          <details className="group text-sm">
            <summary className="cursor-pointer list-none text-xs font-semibold text-muted-foreground underline-offset-4 hover:underline">{t.safety.details}</summary>
            <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-muted-foreground">
              {reasons.map((x) => (
                <li key={x}>{x}</li>
              ))}
            </ul>
          </details>
        )}
        <p className="text-xs text-muted-foreground">{t.safety.decisionNote}</p>
      </div>
      <div className="grid grid-cols-2 gap-2 border-t border-border bg-surface-2/60 p-3">
        <Button variant="outline" size="lg" className="h-12" disabled={busy} onClick={() => void decide("kept")}>
          {t.safety.keep}
        </Button>
        <Button size="lg" className="h-12" disabled={busy} onClick={() => void decide("accepted")}>
          {t.safety.accept}
        </Button>
      </div>
    </section>
  );
}

/** Why a protection is on, in one sentence. */
function protectionWhy(level: ProtectionLevel, r: StrideData["engine"]["recovery"]): string | null {
  if (level === "illness" || level === "illness_return") return t.safety.causes.illness;
  if (level === "heat" || level === "heat_return") return t.safety.causes.heat;
  return painWhy(r) ?? (level === "mild" ? t.safety.causes.pain : null);
}

function MissingSteps({ steps }: { steps: string[] }) {
  return (
    <div data-testid="return-steps">
      <p className="mb-1.5 eyebrow">{t.protection.missing}</p>
      <ol className="list-decimal space-y-1 pl-5 text-sm">
        {steps.map((x) => (
          <li key={x}>{x}</li>
        ))}
      </ol>
    </div>
  );
}

/**
 * The two answers that end a pause after heat symptoms. Both are needed, and the second counts for
 * today only: the app does not know the weather, and says so.
 */
function HeatReturn({ busy, attest }: ReturnType<typeof useAttest>) {
  const { data } = useStride();
  const p = data?.engine.recovery.reasons.find((x) => x.key === "heat.exhaustion")?.params;
  const T = t.protection.heat;
  const answer = (heatReturn: NonNullable<NonNullable<NewCheckIn["painDetails"]>["heatReturn"]>) => void attest({ painDetails: { heatReturn } }, T.saved);
  const ask = (title: string, value: unknown, yes: string, no: string, set: (v: boolean) => void) => (
    <div className="space-y-1.5">
      <p className="text-sm font-semibold">{title}</p>
      <div className="grid grid-cols-2 gap-2" role="group" aria-label={title}>
        {[true, false].map((v) => (
          <Button key={String(v)} variant={value === v ? "default" : "outline"} size="lg" aria-pressed={value === v} className="h-auto min-h-12 whitespace-normal" disabled={busy} onClick={() => set(v)}>
            {v ? yes : no}
          </Button>
        ))}
      </div>
    </div>
  );
  return (
    <div className="space-y-3" data-testid="heat-return">
      {ask(T.well, p?.symptomFree, T.wellYes, T.wellNo, (symptomFree) => answer({ symptomFree }))}
      {p?.symptomFree === false && <p className="text-xs text-muted-foreground">{T.notWell}</p>}
      {ask(T.conditions, p?.conditionsOk, T.conditionsYes, T.conditionsNo, (conditionsOk) => answer({ conditionsOk }))}
      <p className="text-xs text-muted-foreground">{p?.conditionsOk === false ? T.notToday : T.conditionsHint}</p>
    </div>
  );
}

/** The one answer that moves the return on today. When it would not count yet, the day it will. */
function ReturnAction({ next, busy, attest }: { next: ReturnSteps } & ReturnType<typeof useAttest>) {
  if (next.from) return <p className="text-xs text-muted-foreground">{t.protection.later(formatShortDate(next.from))}</p>;
  const buttons = {
    symptomFree: { label: t.safety.symptomFreeButton, patch: { symptomFree: true }, saved: t.safety.symptomFreeSaved, hint: t.safety.symptomFreeHint },
    walking: { label: t.safety.walkingButton, patch: { walkingPainFree: true }, saved: t.safety.walkingSaved, hint: null },
    painFreeRun: { label: t.safety.painFreeRunButton, patch: { painFreeRun: true }, saved: t.safety.painFreeRunSaved, hint: t.safety.painFreeRunHint },
  };
  if (next.action === "heat") return <HeatReturn busy={busy} attest={attest} />;
  if (!next.action || next.action === "clearance") return null;
  const b = buttons[next.action];
  return (
    <div className="space-y-1">
      <Button variant="outline" size="lg" className="h-auto min-h-12 w-full whitespace-normal" disabled={busy} onClick={() => void attest(b.patch, b.saved)}>
        {b.label}
      </Button>
      {b.hint && <p className="text-xs text-muted-foreground">{b.hint}</p>}
    </div>
  );
}

/**
 * A protection that has just started or changed step (pain, illness, heat): what is paused, why,
 * and what is missing to return. It is not a question, so there is no "keep the plan". "Entesos"
 * only puts the notice away; the header chip keeps the same information while it lasts.
 */
export function ProtectionNotice() {
  const { data, reload } = useStride();
  const { busy, attest } = useAttest();
  if (!data || data.fromCache) return null;
  const r = data.engine.recovery;
  const level = protectionOf(r);
  if (!level || level === "red_flag") return null;
  const key = protectionKey(level, data.checkins, data.today);
  if (data.decisions.some((d) => d.decision === "acknowledged" && d.key === key)) return null;
  const why = protectionWhy(level, r);
  const next = returnSteps(r, data.today);

  async function acknowledge() {
    if (!data) return;
    writeDecision(browserStore(), data.decisionScope, { key, decision: "acknowledged", at: new Date().toISOString(), date: data.today, cause: r.hold.active ? "illness" : "pain", fingerprints: [], changes: [] });
    await reload();
  }

  return (
    <section aria-labelledby="protection-title" aria-live="polite" data-testid="protection-notice" className="animate-rise space-y-3 rounded-[1.5rem] border border-warning/40 bg-card p-4 shadow-(--shadow-card)">
      <p className="flex items-center gap-1.5 text-xs font-bold tracking-wider text-warning uppercase">
        <ShieldAlert className="size-3.5" aria-hidden /> {t.protection.eyebrow}
      </p>
      <div className="space-y-1">
        <h2 id="protection-title" className="text-lg leading-snug font-bold tracking-tight">{t.protection.title[level]}</h2>
        <p className="text-sm">{t.protection.body[level]}</p>
        {why && <p className="text-sm text-muted-foreground">{`${why.charAt(0).toUpperCase()}${why.slice(1)}.`}</p>}
      </div>
      <MissingSteps steps={next.steps} />
      <ReturnAction next={next} busy={busy} attest={attest} />
      <Button size="lg" className="h-12 w-full" disabled={busy} onClick={() => void acknowledge()}>
        {t.safety.understood}
      </Button>
    </section>
  );
}

/**
 * Red flags (chest pain, fainting, palpitations…): no "keep" option. The stop +
 * 112 information is shown once with "Entesos"; afterwards only the header chip
 * remains until an attested medical clearance lifts the hold.
 */
export function RedFlagNotice() {
  const { data, reload } = useStride();
  const [busy, setBusy] = useState(false);
  if (!data) return null;
  const r = data.engine.recovery;
  if (!(r.hold.active && r.hold.kind === "red_flag")) return null;
  const key = redFlagKey(data);
  if (data.decisions.some((d) => d.decision === "acknowledged" && d.key === key)) return null;
  const texts = uniqueTexts(r.redFlags, r.reasons, r.advice);

  async function acknowledge() {
    if (!data) return;
    setBusy(true);
    writeDecision(browserStore(), data.decisionScope, {
      key,
      decision: "acknowledged",
      at: new Date().toISOString(),
      date: data.today,
      cause: "red_flag",
      fingerprints: [],
      changes: [],
    });
    await reload();
    setBusy(false);
  }

  return (
    <section role="alert" aria-live="assertive" data-testid="safety-hold" className="space-y-3 rounded-[1.5rem] border-2 border-destructive/50 bg-card p-4">
      <HoldBody texts={texts} />
      <Button size="lg" className="h-12 w-full" disabled={busy} onClick={() => void acknowledge()}>
        {t.safety.understood}
      </Button>
    </section>
  );
}

function HoldBody({ texts }: { texts: string[] }) {
  return (
    <>
      <div className="flex items-start gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-destructive/12 text-destructive" aria-hidden>
          <ShieldAlert className="size-5" />
        </span>
        <div className="space-y-1">
          <p className="text-lg leading-tight font-bold">{t.safety.redFlagTitle}</p>
          <p className="font-medium">{t.safety.stop}</p>
          <p>{t.safety.seekCare}</p>
        </div>
      </div>
      <a href="tel:112" className="flex min-h-12 items-center gap-2 rounded-xl bg-destructive px-3 py-2 text-sm font-semibold text-white" data-testid="emergency-112">
        <Phone className="size-4 shrink-0" aria-hidden /> {t.safety.emergency}
      </a>
      {texts.length > 0 && (
        <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
          {texts.map((x) => (
            <li key={x}>{x}</li>
          ))}
        </ul>
      )}
      <p className="text-xs text-muted-foreground">{t.safety.notDiagnosis}</p>
    </>
  );
}

/**
 * Small persistent chip (header) while a restriction the user agreed to — or a
 * red-flag hold — is active. Opens a calm sheet with the reasons and the
 * attestation that lifts it. Replaces the old page-level banners.
 */
export function SafetyStatusChip() {
  const { data } = useStride();
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const { busy, attest } = useAttest();
  if (!data) return null;
  const r = data.engine.recovery;
  if (r.status === "ok") return null;
  const redFlag = r.hold.active && r.hold.kind === "red_flag";
  const texts = uniqueTexts(r.redFlags, r.reasons, r.advice);
  const level = protectionOf(r);
  const next = returnSteps(r, data.today);
  const title = level ? t.protection.title[level] : t.safety.cautionTitle;

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        data-testid="safety-chip"
        aria-haspopup="dialog"
        className={cn(
          "inline-flex min-h-8 items-center gap-1 rounded-full px-2.5 text-xs font-bold",
          redFlag ? "bg-destructive text-white" : "bg-warning/15 text-foreground ring-1 ring-warning/50",
        )}
      >
        {redFlag ? <ShieldAlert className="size-3.5" aria-hidden /> : <AlertTriangle className="size-3.5 text-warning" aria-hidden />}
        {redFlag || r.hold.active ? t.safety.chipStopped : t.safety.chipAdapted}
        <span className="sr-only">: {title}</span>
      </button>
      <BottomSheet open={open} onOpenChange={setOpen} testId="safety-sheet">
        <div className="space-y-4 pt-2 pb-3" data-testid={r.hold.active ? "safety-hold-status" : "safety-caution"}>
          <SheetTitle className="sr-only">{t.safety.statusTitle}</SheetTitle>
          {redFlag ? (
            <HoldBody texts={texts} />
          ) : (
            <>
              <div className="flex items-start gap-3">
                <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-warning/15 text-warning" aria-hidden>
                  <AlertTriangle className="size-5" />
                </span>
                <div className="space-y-1">
                  <p className="text-lg leading-tight font-bold">{title}</p>
                  {r.hold.active && <p className="font-medium">{t.safety.stop}</p>}
                  {r.runningSuspended && <p className="text-sm">{t.safety.runningSuspendedBody}</p>}
                  {r.evaluationRecommended && <p className="text-sm font-medium">{t.safety.evaluation}</p>}
                </div>
              </div>
              {texts.length > 0 && (
                <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
                  {texts.map((x) => (
                    <li key={x}>{x}</li>
                  ))}
                </ul>
              )}
            </>
          )}
          {redFlag && (
            <Button variant="outline" size="lg" className="h-auto min-h-12 w-full whitespace-normal" disabled={busy} onClick={() => setConfirm(true)}>
              {t.safety.clearanceButton}
            </Button>
          )}
          {next.steps.length > 0 && <MissingSteps steps={next.steps} />}
          <ReturnAction next={next} busy={busy} attest={attest} />
          {r.hold.active && <p className="text-xs text-muted-foreground">{t.safety.raceSuspended}</p>}
        </div>
      </BottomSheet>
      <Dialog open={confirm} onOpenChange={setConfirm}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t.safety.clearanceTitle}</DialogTitle>
            <DialogDescription>{t.safety.clearanceBody}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" size="lg" onClick={() => setConfirm(false)}>
              {t.app.cancel}
            </Button>
            <Button
              size="lg"
              disabled={busy}
              onClick={async () => {
                await attest({ medicalClearance: true }, t.safety.clearanceSaved);
                setConfirm(false);
                setOpen(false);
              }}
            >
              {t.app.confirm}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
