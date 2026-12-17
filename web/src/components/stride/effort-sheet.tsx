"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Check, Flag } from "lucide-react";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { BottomSheet, SheetDescription, SheetFooter, SheetTitle } from "./bottom-sheet";
import { engineFor, useStride, type StrideData } from "./stride-provider";
import { planBasisChanged, rebuildPlan } from "@/lib/engine";
import { splitByConsent } from "@/lib/safety-consent";
import { hasStopFlag, painGone, skipPain } from "@/lib/pain";
import { browserStore } from "@/lib/repo/storage";
import type { Activity, ActivityEffort, EffortPatch, PainDetails } from "@/lib/types";
import { PainFields } from "./pain";
import type { StrideRepository } from "@/lib/repo/types";

type Choice = Exclude<ActivityEffort, "controlled"> | null;
const OPTIONS: Choice[] = [null, "test", "race"];
/** "controlled" is no longer offered: marks saved with it read as normal training. */
const choiceOf = (a: Activity): Choice => (a.effort === "test" || a.effort === "race" ? a.effort : null);

/** Stores what the runner says about an activity and rebuilds the plan when its basis changes. Does not reload. */
export async function saveEffort(repo: StrideRepository, data: StrideData, activityId: string, patch: EffortPatch) {
  await repo.setActivityEffort(activityId, patch);
  const checkins = splitByConsent(data.checkins, data.decisions).planCheckins;
  const activities = data.activities.map((a) => (a.id === activityId ? { ...a, ...patch } : a));
  const before = engineFor({ ...data, checkins });
  const after = engineFor({ ...data, checkins, activities });
  if (data.plan && planBasisChanged(before, after)) {
    await repo.savePlanVersion(rebuildPlan(after, data.plan, data.history, new Date().toISOString(), t.effort.planReason).next);
  }
}

function EffortForm({ activity, data, onDone }: { activity: Activity; data: StrideData; onDone: () => void }) {
  const { repo, reload } = useStride();
  const post = data.checkins.find((c) => c.kind === "post" && c.activityId === activity.id);
  const [effort, setEffort] = useState<Choice>(choiceOf(activity));
  const [stopped, setStopped] = useState(activity.stoppedEarly === true);
  const [pain, setPain] = useState(false);
  const [details, setDetails] = useState<PainDetails>({});
  const [where, setWhere] = useState<string | null>(null);
  const [still, setStill] = useState<boolean | null>(null);
  // Days later the runner knows whether it lasted. On the same day it is too soon to tell: the usual rules apply.
  const askStill = activity.startLocal.slice(0, 10) < data.today;
  const [busy, setBusy] = useState(false);
  // The store cannot keep it before migration 0006: the option is not offered.
  const canStop = activity.stoppedEarly !== undefined;
  const needsStill = stopped && pain && !post?.pain && askStill;

  async function save() {
    setBusy(true);
    try {
      const patch: EffortPatch = canStop ? { effort, stoppedEarly: stopped } : { effort };
      if (stopped && pain && !post?.pain) {
        // The usual pain check-in, on the day of the activity: same safety rules, same consent.
        // Gone by now and nobody says it was strong: a note of that day, not a current pain report.
        const passed = askStill && still === false;
        const momentary = passed && details.severity == null && !hasStopFlag(details) && !details.worsening;
        const report = momentary ? { pain: false, painNote: t.effort.painGoneNote } : { pain: true, painNote: where, painDetails: { ...(post?.painDetails ?? {}), ...details } };
        if (post) await repo.updateCheckin(post.id, report);
        else
          await repo.addCheckin({
            date: activity.startLocal.slice(0, 10),
            kind: "post",
            feeling: null,
            reasons: [],
            rpe: null,
            activityId: activity.id,
            ...report,
          });
        // What it was stays on its day; that it is gone is said today. After a strong one the usual re-check follows.
        if (passed && !momentary) await repo.addCheckin(painGone(data.today, where));
        // Already answered: the daily question starts tomorrow.
        if (askStill && !passed) skipPain(browserStore(), data.decisionScope, data.today);
      }
      await saveEffort(repo, data, activity.id, patch);
      await reload();
      toast.success(t.app.saved);
      onDone();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t.app.error);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4 pt-2">
      <div className="space-y-1">
        <SheetTitle>{t.effort.title}</SheetTitle>
        <SheetDescription>{t.effort.help}</SheetDescription>
      </div>
      <div className="space-y-2" role="radiogroup" aria-label={t.effort.title}>
        {OPTIONS.map((o) => {
          const copy = t.effort.options[o ?? "none"];
          const on = effort === o;
          return (
            <button
              key={o ?? "none"}
              type="button"
              role="radio"
              aria-checked={on}
              onClick={() => setEffort(o)}
              className={cn("flex min-h-14 w-full items-center gap-3 rounded-2xl border px-3.5 py-2.5 text-left", on ? "border-foreground bg-surface-2" : "border-border bg-card")}
            >
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-semibold">{copy.title}</span>
                <span className="block text-xs text-muted-foreground">{copy.desc}</span>
              </span>
              {on && <Check className="size-4 shrink-0" strokeWidth={3} aria-hidden />}
            </button>
          );
        })}
      </div>
      {canStop && (effort !== null || stopped) && (
        <div className="space-y-3 rounded-2xl bg-surface-2 p-3.5">
          <label className="flex items-center justify-between gap-3 text-sm font-semibold">
            <span>
              {t.effort.stopped}
              <span className="block text-xs font-normal text-muted-foreground">{t.effort.stoppedHelp}</span>
            </span>
            <Switch checked={stopped} onCheckedChange={(c) => setStopped(c)} />
          </label>
          {stopped && !post?.pain && (
            <label className="flex items-center justify-between gap-3 text-sm font-semibold">
              <span>
                {t.effort.pain}
                <span className="block text-xs font-normal text-muted-foreground">{t.effort.painHelp}</span>
              </span>
              <Switch checked={pain} onCheckedChange={(c) => setPain(c)} />
            </label>
          )}
          {stopped && pain && !post?.pain && (
            <PainFields details={details} note={where} onDetails={(d) => setDetails({ ...details, ...d })} onNote={setWhere} disabled={busy} over={still === false} />
          )}
          {needsStill && (
            <div role="radiogroup" aria-label={t.effort.painNow}>
              <p className="mb-2 text-sm font-semibold">{t.effort.painNow}</p>
              <div className="grid grid-cols-2 gap-2">
                {[false, true].map((v) => (
                  <Button key={String(v)} type="button" role="radio" aria-checked={still === v} variant={still === v ? "default" : "outline"} size="lg" className="h-12" onClick={() => setStill(v)}>
                    {v ? t.effort.painStill : t.effort.painGone}
                  </Button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
      <SheetFooter>
        <Button type="button" variant="outline" size="lg" className="h-12 flex-1" onClick={onDone}>
          {t.app.cancel}
        </Button>
        <Button type="button" size="lg" className="h-12 flex-1" disabled={busy || (needsStill && still === null)} onClick={() => void save()}>
          {t.app.save}
        </Button>
      </SheetFooter>
    </div>
  );
}

/** Small control on a run: what kind of effort it was. Opens a sheet. */
export function EffortButton({ activity, data }: { activity: Activity; data: StrideData }) {
  const [open, setOpen] = useState(false);
  const choice = choiceOf(activity);
  const label = [choice ? t.effort.options[choice].title : null, activity.stoppedEarly ? t.effort.stoppedShort : null].filter(Boolean).join(" · ");
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        data-testid="effort-button"
        className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-border px-3 text-xs font-semibold hover:bg-surface-2"
      >
        <Flag className="size-3.5" aria-hidden /> {label || t.effort.mark}
      </button>
      <BottomSheet open={open} onOpenChange={setOpen} testId="effort-sheet">
        {open && <EffortForm activity={activity} data={data} onDone={() => setOpen(false)} />}
      </BottomSheet>
    </>
  );
}
