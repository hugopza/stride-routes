"use client";

import { useState } from "react";
import { toast } from "sonner";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { hasStopFlag, painGone, painQuestions, painRecords, painSkipped, painWord, setPainAside, skipPain, stillHurts, type PainQuestion, type PainRecord, type PainTrend } from "@/lib/pain";
import { browserStore } from "@/lib/repo/storage";
import { formatShortDate } from "@/lib/time";
import type { PainDetails } from "@/lib/types";
import { rebuildPlan } from "@/lib/engine";
import { splitByConsent } from "@/lib/safety-consent";
import { engineFor, useStride, type StrideData } from "./stride-provider";

const MORE_FLAGS = ["cannotBearWeight", "swelling", "numbness", "worsening"] as const;

/** 0–10 with words for the ranges. */
export function PainLevel({ value, onChange, disabled }: { value: number | null | undefined; onChange: (n: number) => void; disabled?: boolean }) {
  return (
    <div>
      <p className="mb-2 text-xs font-medium text-muted-foreground">{t.pain.level}</p>
      <div className="grid grid-cols-11 gap-1" role="group" aria-label={t.pain.level}>
        {Array.from({ length: 11 }, (_, n) => n).map((n) => (
          <button
            key={n}
            type="button"
            disabled={disabled}
            aria-pressed={value === n}
            aria-label={`Dolor ${n}`}
            onClick={() => onChange(n)}
            className={cn("min-h-11 rounded-lg text-sm font-bold tabular transition active:scale-95", value === n ? "bg-foreground text-background" : "bg-card ring-1 ring-border")}
            style={value === n ? undefined : { boxShadow: `inset 0 -3px 0 color-mix(in oklch, var(--type-intervals) ${n * 9}%, transparent)` }}
          >
            {n}
          </button>
        ))}
      </div>
      <p className="mt-1.5 text-xs text-muted-foreground">{value == null ? t.pain.ranges : t.pain.word[painWord(value)]}</p>
    </div>
  );
}

function Gait({ value, onChange, disabled }: { value: boolean | undefined; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-3" role="radiogroup" aria-label={t.pain.gait}>
      <p className="text-sm font-medium">{t.pain.gait}</p>
      <div className="flex shrink-0 gap-1.5">
        {[false, true].map((v) => (
          <Button key={String(v)} type="button" role="radio" aria-checked={value === v} variant={value === v ? "default" : "outline"} size="lg" className="h-11 min-w-12" disabled={disabled} onClick={() => onChange(v)}>
            {v ? t.pain.yes : t.pain.no}
          </Button>
        ))}
      </div>
    </div>
  );
}

/** Without a level the careful rule applies, and the screen says so. */
function NoLevelNote({ details }: { details: PainDetails }) {
  return details.severity == null && !hasStopFlag(details) ? <p className="rounded-xl bg-warning/10 px-3 py-2 text-xs" data-testid="pain-no-level">{t.pain.noLevel}</p> : null;
}

/** The one way to describe a pain, wherever it is reported. Only the level and the gait matter; the rest is optional. */
export function PainFields({
  details,
  note,
  onDetails,
  onNote,
  disabled,
  over = false,
}: {
  details: PainDetails;
  note: string | null;
  onDetails: (patch: PainDetails) => void;
  /** Called when the field is left. */
  onNote: (note: string | null) => void;
  disabled?: boolean;
  /** It no longer hurts: a missing level changes nothing. */
  over?: boolean;
}) {
  return (
    <div className="space-y-3" data-testid="pain-fields">
      <PainLevel value={details.severity} disabled={disabled} onChange={(severity) => onDetails({ severity })} />
      <Gait value={details.altersGait} disabled={disabled} onChange={(altersGait) => onDetails({ altersGait })} />
      {!over && <NoLevelNote details={details} />}
      <Input
        aria-label={t.checkin.painTitle}
        className="h-11 rounded-xl"
        placeholder={`${t.checkin.painTitle} ${t.checkin.painPlaceholder}`}
        defaultValue={note ?? ""}
        onBlur={(e) => {
          const next = e.target.value.trim() || null;
          if (next !== (note ?? null)) onNote(next);
        }}
        maxLength={500}
      />
      <div className="flex flex-wrap gap-2">
        {MORE_FLAGS.map((f) => (
          <button
            key={f}
            type="button"
            disabled={disabled}
            aria-pressed={details[f] === true}
            onClick={() => onDetails({ [f]: !details[f] })}
            className={cn("min-h-11 rounded-full border px-4 text-sm font-medium", details[f] ? "border-foreground bg-foreground text-background" : "border-border bg-surface-2")}
          >
            {t.checkin.painFlags[f]}
          </button>
        ))}
      </div>
    </div>
  );
}

type Step = "ask" | PainTrend | "gone-level" | "gone-walk" | "first-level";

function Question({ q, data, onSkip }: { q: PainQuestion; data: StrideData; onSkip: () => void }) {
  const { repo, reload } = useStride();
  const [step, setStep] = useState<Step>(q.onlyRecheck ? "gone-walk" : "ask");
  const [opened, setOpened] = useState(!q.quiet);
  const [level, setLevel] = useState<number | null>(null);
  const [gait, setGait] = useState<boolean | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const { today } = data;
  const reviewDue = q.reviewFrom !== null && today >= q.reviewFrom;

  async function run(fn: () => Promise<unknown>, message: string) {
    setBusy(true);
    try {
      await fn();
      await reload();
      toast.success(message);
    } catch {
      toast.error(t.checkin.saveError);
    } finally {
      setBusy(false);
    }
  }
  const gone = (walking = false, message: string = t.pain.goneSaved) => run(() => repo.addCheckin(painGone(today, q.note, walking)), message);
  /** The level of the first report, when the runner had not given it. */
  const complete = (severity: number) => (q.withoutLevel ? repo.updateCheckin(q.withoutLevel.id, { painDetails: { ...(q.withoutLevel.painDetails ?? {}), severity } }) : Promise.resolve());

  function answerGone() {
    // Nothing to stop for, or only the level was missing and enough time has passed: one tap is enough.
    if (!q.stop || (q.unknownLevel && reviewDue)) return void gone();
    setStep(q.unknownLevel ? "gone-level" : "gone-walk");
  }
  const choose = (trend: PainTrend) => {
    setLevel(trend === "same" ? q.lastSeverity : null);
    setStep(trend);
  };

  if (!opened) {
    return (
      <div className="flex items-center justify-between gap-3" data-testid="pain-quiet">
        <p className="text-sm">{(q.stop ? t.pain.quiet : q.worsening ? t.pain.quietWorse : t.pain.quietMild)(formatShortDate(q.lastDate))}</p>
        <Button type="button" variant="outline" size="lg" className="h-11 shrink-0" onClick={() => setOpened(true)}>{t.pain.answer}</Button>
      </div>
    );
  }
  return (
    <div className="space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className="text-base font-bold tracking-tight">{q.note ? t.pain.titleAt(q.note) : t.pain.title}</h2>
          <p className="text-xs text-muted-foreground">
            {t.pain.since(formatShortDate(q.lastDate), q.lastSeverity)}
            {q.cleanRuns > 0 && ` ${t.pain.cleanRuns(q.cleanRuns)}`}
          </p>
        </div>
        {!q.quiet && <Button variant="ghost" size="sm" onClick={onSkip}>{t.app.skip}</Button>}
      </div>

      {step === "ask" && (
        <>
          <div className="grid grid-cols-2 gap-2">
            <Button type="button" variant="outline" size="lg" className="col-span-2 h-12" disabled={busy} onClick={answerGone}>{t.pain.gone}</Button>
            <div className="col-span-2 grid grid-cols-3 gap-2">
              {(["better", "same", "worse"] as const).map((k) => (
                <Button key={k} type="button" variant="outline" size="lg" className="h-12" disabled={busy} onClick={() => choose(k)}>{t.pain.trend[k]}</Button>
              ))}
            </div>
          </div>
          {q.unknownLevel && (
            <button type="button" className="min-h-11 text-left text-xs font-semibold underline underline-offset-4" onClick={() => setStep("first-level")}>{t.pain.addLevel}</button>
          )}
        </>
      )}

      {(step === "same" || step === "better" || step === "worse") && (
        <>
          <PainLevel value={level} onChange={setLevel} disabled={busy} />
          <Gait value={gait} onChange={setGait} disabled={busy} />
          <NoLevelNote details={{ severity: level, altersGait: gait }} />
          <div className="flex gap-2">
            <Button type="button" variant="outline" size="lg" className="h-12 flex-1" onClick={() => setStep("ask")}>{t.app.back}</Button>
            <Button
              type="button"
              size="lg"
              className="h-12 flex-1"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  // "The same" as a day without a level: that day had this one.
                  if (step === "same" && level != null) await complete(level);
                  await repo.addCheckin(stillHurts(today, q.note, step, { ...(level != null ? { severity: level } : {}), ...(gait !== undefined ? { altersGait: gait } : {}) }));
                }, t.pain.saved)
              }
            >
              {t.app.save}
            </Button>
          </div>
        </>
      )}

      {(step === "gone-level" || step === "first-level") && (
        <>
          <p className="text-sm">{t.pain.whatLevel}</p>
          <PainLevel value={null} disabled={busy} onChange={(n) => void run(async () => {
            await complete(n);
            if (step === "gone-level") await repo.addCheckin(painGone(today, q.note));
          }, t.app.saved)} />
          <Button type="button" variant="outline" size="lg" className="h-12 w-full" disabled={busy} onClick={() => (step === "gone-level" ? void gone(false, t.pain.waitUnknown) : setStep("ask"))}>
            {step === "gone-level" ? t.pain.dontKnow : t.app.back}
          </Button>
        </>
      )}

      {step === "gone-walk" && (
        <>
          <p className="text-sm font-medium">{t.pain.walking}</p>
          <div className="grid grid-cols-2 gap-2">
            <Button type="button" size="lg" variant="outline" className="h-12" disabled={busy} onClick={() => (q.onlyRecheck ? onSkip() : setStep("ask"))}>{t.pain.notYet}</Button>
            <Button type="button" size="lg" className="h-12" disabled={busy} onClick={() => void gone(reviewDue, reviewDue ? t.pain.comeback : t.pain.wait)}>{t.pain.yes}</Button>
          </div>
        </>
      )}
    </div>
  );
}

/** One short question a day about a pain that is still open, next to the daily check-in. */
export function PainFollowUpCard() {
  const { data } = useStride();
  const [skipped, setSkipped] = useState<string | null>(null);
  if (!data) return null;
  const { today, decisionScope: scope } = data;
  const onHold = data.engine.recovery.runningSuspended || data.engine.recovery.qualityPaused || data.engine.recovery.intensityPaused;
  const questions = painQuestions(data.checkins, data.activities, today, onHold);
  const asking = skipped === today || painSkipped(browserStore(), scope, today) ? questions.filter((q) => q.quiet) : questions;
  if (asking.length === 0) return null;
  return (
    <section aria-label={t.pain.title} className="surface divide-y divide-border rounded-2xl p-3.5 [&>*+*]:mt-3 [&>*+*]:pt-3" data-testid="pain-follow-up">
      {asking.map((q) => (
        <Question
          key={`${q.location}:${q.lastDate}`}
          q={q}
          data={data}
          onSkip={() => {
            skipPain(browserStore(), scope, today);
            setSkipped(today);
          }}
        />
      ))}
    </section>
  );
}

/**
 * The discomforts reported so far. One that has passed can be left out of the plan, and counted
 * again: the report stays. What may be left out is decided by the core (`pastPains`).
 */
export function PainHistory() {
  const { data, repo, reload } = useStride();
  const [asking, setAsking] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!data) return null;
  const records = painRecords(data.checkins, data.today);
  if (records.length === 0) return null;
  const T = t.pain.history;

  async function save(fn: () => Promise<unknown>, message: string) {
    setBusy(true);
    try {
      await fn();
      await reload();
      toast.success(message);
    } catch {
      toast.error(t.checkin.saveError);
    } finally {
      setBusy(false);
    }
  }
  const mark = (r: PainRecord, aside: boolean) =>
    save(async () => {
      const c = await repo.addCheckin(setPainAside(data.today, r.note, aside));
      if (!data.plan) return;
      const state = engineFor({ ...data, checkins: splitByConsent([...data.checkins, c], data.decisions).planCheckins });
      await repo.savePlanVersion(rebuildPlan(state, data.plan, data.history, new Date().toISOString(), aside ? T.reasonAside : T.reasonBack).next);
    }, aside ? T.asideSaved : T.backSaved);

  return (
    <section aria-label={T.title} className="surface space-y-3 rounded-2xl p-3.5" data-testid="pain-history">
      <div>
        <h2 className="text-base font-bold tracking-tight">{T.title}</h2>
        <p className="text-xs text-muted-foreground">{T.help}</p>
      </div>
      <ul className="divide-y divide-border [&>*+*]:mt-3 [&>*+*]:pt-3">
        {records.map((r) => (
          <li key={r.location} className="space-y-2">
            <p className="text-sm font-semibold">
              {r.note ?? T.unspecified}
              <span className="block text-xs font-normal text-muted-foreground">{`${formatShortDate(r.lastDate)} · ${T.state[r.state]}`}</span>
            </p>
            {r.state === "can" && <Button type="button" variant="outline" size="lg" className="h-auto min-h-12 w-full whitespace-normal" disabled={busy} onClick={() => void mark(r, true)}>{T.aside}</Button>}
            {r.state === "aside" && <Button type="button" variant="outline" size="lg" className="h-12 w-full" disabled={busy} onClick={() => void mark(r, false)}>{T.back}</Button>}
            {r.state === "level" && (asking === r.location ? (
              <>
                <p className="text-sm">{t.pain.whatLevel}</p>
                <PainLevel value={null} disabled={busy} onChange={(severity) => void save(async () => {
                  for (const c of r.withoutLevel) await repo.updateCheckin(c.id, { painDetails: { ...(c.painDetails ?? {}), severity } });
                }, t.app.saved)} />
              </>
            ) : (
              <Button type="button" variant="outline" size="lg" className="h-12 w-full" onClick={() => setAsking(r.location)}>{T.giveLevel}</Button>
            ))}
          </li>
        ))}
      </ul>
    </section>
  );
}
