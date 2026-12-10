"use client";

import { useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, Phone, ShieldAlert } from "lucide-react";
import { t } from "@/i18n";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { NewCheckIn } from "@/lib/repo/types";
import { useStride } from "./stride-provider";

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

/**
 * Safety state from core `evaluateRecovery` (SAFE-001 / SAFE-008), shown
 * prominently on Avui and Pla. Calm wording; attestations are separate check-ins
 * (a red flag is lifted only by an attested medical clearance).
 */
export function SafetyBanner() {
  const { data, repo, reload } = useStride();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!data) return null;
  const r = data.engine.recovery;
  if (r.status === "ok") return null;

  async function attest(patch: Partial<NewCheckIn>, message: string) {
    if (!data) return;
    setBusy(true);
    try {
      await repo.addCheckin({
        date: data.today,
        kind: "pre",
        feeling: null,
        reasons: [],
        pain: false,
        painNote: null,
        rpe: null,
        activityId: null,
        ...patch,
      });
      toast.success(message);
      await reload();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t.app.error);
    } finally {
      setBusy(false);
      setConfirm(false);
    }
  }

  const texts = uniqueTexts(r.redFlags, r.reasons, r.advice);

  if (r.hold.active) {
    const redFlag = r.hold.kind === "red_flag";
    return (
      <Card role="alert" aria-live="assertive" data-testid="safety-hold" className="border-destructive/40 bg-destructive/5 ring-0">
        <CardContent className="space-y-3">
          <div className="flex items-start gap-2">
            <ShieldAlert className="mt-0.5 size-5 shrink-0 text-destructive" aria-hidden />
            <div className="space-y-1">
              <p className="text-lg font-semibold">{redFlag ? t.safety.redFlagTitle : t.safety.illnessTitle}</p>
              <p className="font-medium">{t.safety.stop}</p>
              {redFlag && <p>{t.safety.seekCare}</p>}
            </div>
          </div>
          <a
            href="tel:112"
            className="flex min-h-11 items-center gap-2 rounded-lg border border-destructive/40 px-3 py-2 text-sm font-medium"
            data-testid="emergency-112"
          >
            <Phone className="size-4 shrink-0" aria-hidden /> {t.safety.emergency}
          </a>
          <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
            {texts.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
          <p className="text-xs text-muted-foreground">{t.safety.notDiagnosis}</p>
          {redFlag ? (
            <Button variant="outline" size="lg" className="h-auto min-h-11 w-full whitespace-normal" disabled={busy} onClick={() => setConfirm(true)}>
              {t.safety.clearanceButton}
            </Button>
          ) : (
            <div className="space-y-1">
              <Button
                variant="outline"
                size="lg"
                className="h-auto min-h-11 w-full whitespace-normal"
                disabled={busy}
                onClick={() => void attest({ symptomFree: true }, t.safety.symptomFreeSaved)}
              >
                {t.safety.symptomFreeButton}
              </Button>
              <p className="text-xs text-muted-foreground">{t.safety.symptomFreeHint}</p>
            </div>
          )}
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
                <Button size="lg" disabled={busy} onClick={() => void attest({ medicalClearance: true }, t.safety.clearanceSaved)}>
                  {t.app.confirm}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </CardContent>
      </Card>
    );
  }

  const title = r.runningSuspended
    ? t.safety.runningSuspendedTitle
    : r.noExerciseUntil
      ? t.safety.heatTitle
      : r.maxRunMinutes != null || r.qualityPaused
        ? t.safety.returnTitle
        : t.safety.cautionTitle;
  return (
    <Card role="status" data-testid="safety-caution" className="border-amber-500/40 bg-amber-500/5 ring-0">
      <CardContent className="space-y-2">
        <div className="flex items-start gap-2">
          <AlertTriangle className="mt-0.5 size-5 shrink-0 text-amber-600" aria-hidden />
          <div className="space-y-1">
            <p className="font-semibold">{title}</p>
            {r.runningSuspended && <p className="text-sm">{t.safety.runningSuspendedBody}</p>}
            {r.evaluationRecommended && <p className="text-sm font-medium">{t.safety.evaluation}</p>}
          </div>
        </div>
        <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
          {texts.map((x) => (
            <li key={x}>{x}</li>
          ))}
        </ul>
        {r.runningSuspended && (
          <Button variant="outline" size="lg" className="h-auto min-h-11 w-full whitespace-normal" disabled={busy} onClick={() => void attest({ walkingPainFree: true }, t.safety.walkingSaved)}>
            {t.safety.walkingButton}
          </Button>
        )}
        {!r.runningSuspended && r.maxRunMinutes != null && (
          <Button variant="outline" size="lg" className="h-auto min-h-11 w-full whitespace-normal" disabled={busy} onClick={() => void attest({ painFreeRun: true }, t.safety.painFreeRunSaved)}>
            {t.safety.painFreeRunButton}
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
