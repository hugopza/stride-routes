"use client";

import Link from "next/link";
import { ChevronRight, Target, Timer } from "lucide-react";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { formatDuration, formatPace } from "@/lib/format";
import type { StrideData } from "./stride-provider";

const CONF_STYLE = {
  low: "bg-warning/15 text-foreground ring-warning/40",
  medium: "bg-type-easy/15 text-foreground ring-type-easy/40",
  high: "bg-brand/15 text-foreground ring-brand/40",
} as const;

/** Confidence as dots + words (never colour alone). */
export function ConfidencePill({ level }: { level: "low" | "medium" | "high" }) {
  const n = level === "low" ? 1 : level === "medium" ? 2 : 3;
  return (
    <span className={cn("inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ring-1", CONF_STYLE[level])}>
      <span className="flex gap-0.5" aria-hidden>
        {[1, 2, 3].map((i) => (
          <span key={i} className={cn("size-1.5 rounded-full", i <= n ? "bg-current" : "bg-current/25")} />
        ))}
      </span>
      {t.home.confidence[level]}
    </span>
  );
}

/**
 * Faster ← expected → slower band, with the goal marker when it falls in view.
 * Shorter times on the left.
 */
export function RangeBar({ fast, expected, slow, goal }: { fast: number; expected: number; slow: number; goal: number | null }) {
  const pad = Math.max(30, (slow - fast) * 0.35);
  const lo = Math.min(fast, goal ?? fast) - pad;
  const hi = Math.max(slow, goal ?? slow) + pad;
  const pos = (v: number) => `${((v - lo) / (hi - lo)) * 100}%`;
  return (
    <div className="pt-6 pb-5" aria-hidden>
      <div className="relative h-2.5 rounded-full bg-surface-3">
        <div
          className="absolute inset-y-0 rounded-full animate-grow-x"
          style={{ left: pos(fast), width: `calc(${pos(slow)} - ${pos(fast)})`, background: "repeating-linear-gradient(135deg, var(--type-easy) 0 4px, color-mix(in oklch, var(--type-easy) 60%, transparent) 4px 8px)" }}
        />
        <span className="absolute top-1/2 size-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-[3px] border-card bg-foreground shadow" style={{ left: pos(expected) }} />
        {goal != null && (
          <span className="absolute -top-5 flex -translate-x-1/2 flex-col items-center" style={{ left: pos(goal) }}>
            <span className="rounded-full bg-foreground px-1.5 text-[9px] leading-4 font-bold text-background uppercase">{t.race.goalLabel}</span>
            <span className="mt-0.5 h-4 w-0.5 rounded-full bg-foreground" />
          </span>
        )}
        <span className="absolute top-4 -translate-x-1/2 text-[10px] font-semibold tabular text-muted-foreground" style={{ left: pos(fast) }}>
          {formatDuration(fast)}
        </span>
        <span className="absolute top-4 -translate-x-1/2 text-[10px] font-semibold tabular text-muted-foreground" style={{ left: pos(slow) }}>
          {formatDuration(slow)}
        </span>
      </div>
    </div>
  );
}

/**
 * Prediction from core `predict`: status (ok / insufficient / on hold),
 * slower–expected–faster scenarios with their assumptions, confidence with
 * its criteria, and intermediate targets when data is insufficient.
 */
/** Plain-language wording for technical core assumptions (formula names, exponents). */
const PLAIN_ASSUMPTION: Record<string, string> = {
  k_conservative: "Si la resistència no acompanya del tot en distàncies llargues.",
  k_baseline: "Si la resistència acompanya com fins ara.",
  k_optimistic: "Si tens bona base i has fet prou tirades llargues.",
};
function plain(r: { key: string; text: string }): string {
  return PLAIN_ASSUMPTION[r.key] ?? r.text.replace(/\s*\(Riegel k=[\d.]+\)/g, "").replace(/Riegel k=[\d.]+\s*·?\s*/g, "");
}

export function PredictionCard({ data, compact = false }: { data: StrideData; compact?: boolean }) {
  const p = data.engine.prediction;
  const title = compact ? t.home.estimate : t.prediction.title;
  if (!data.race || !p) {
    return (
      <section data-testid="prediction-card" className="surface rounded-[1.5rem] p-4">
        <h2 className="eyebrow">{title}</h2>
        <p className="mt-2 text-sm text-muted-foreground">{t.home.noEstimate}</p>
      </section>
    );
  }

  const ok = p.status === "ok" && p.expectedTimeS != null && p.range != null;
  const goal = data.race.goalTimeSec;
  const body = (
    <div className="space-y-3">
      {p.onHold && (
        <p className="rounded-xl bg-surface-2 p-2.5 text-sm" data-testid="prediction-on-hold">
          {t.prediction.onHold}
        </p>
      )}
      {ok ? (
        <div>
          <div className="flex flex-wrap items-end justify-between gap-2">
            <p className="num-display text-[2.6rem]" data-testid="prediction-expected">
              {formatDuration(p.expectedTimeS)}
            </p>
            <ConfidencePill level={p.confidence.level} />
          </div>
          <p className="sr-only">
            {t.performance.range} {formatDuration(p.range!.fastS)}–{formatDuration(p.range!.slowS)} · {t.home.confidence[p.confidence.level]}
          </p>
          <RangeBar fast={p.range!.fastS} expected={p.expectedTimeS!} slow={p.range!.slowS} goal={goal} />
          {p.goalGapS != null && Math.abs(p.goalGapS) >= 1 && (
            <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
              <Target className="size-4" aria-hidden />
              {t.prediction.goalGap(formatDuration(Math.abs(p.goalGapS)), p.goalGapS > 0)}
            </p>
          )}
        </div>
      ) : (
        <div data-testid="prediction-insufficient" className="space-y-1 rounded-2xl bg-surface-2 p-3">
          <p className="font-semibold">{t.prediction.insufficient}</p>
          {!compact && p.insufficiency.map((r) => <p key={r.key} className="text-sm text-muted-foreground">{r.text}</p>)}
        </div>
      )}
      {!ok && p.intermediateTargets.length > 0 && (
        <div>
          <p className="mb-1.5 eyebrow">{t.prediction.intermediate}</p>
          <ul className="space-y-1.5 text-sm" data-testid="intermediate-targets">
            {p.intermediateTargets.map((x) => (
              <li key={x.key} className="rounded-xl bg-surface-2 px-3 py-2">
                {plain(x)}
                {x.paceSPerKm != null && <span className="text-muted-foreground"> ({formatPace(x.paceSPerKm)})</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
      {!compact && ok && (
        <>
          <div>
            <p className="mb-1.5 eyebrow">{t.prediction.scenarios}</p>
            <ul className="grid gap-2" data-testid="prediction-scenarios">
              {[...p.scenarios]
                .sort((a, b) => a.timeS - b.timeS)
                .map((s) => (
                  <li key={s.name} className={cn("rounded-2xl p-3", s.bound === "expected" ? "bg-surface-3" : "bg-surface-2")}>
                    <p className="flex items-baseline justify-between">
                      <span className="text-sm font-semibold">{t.prediction.bound[s.bound]}</span>
                      <span className="num-display text-xl">{formatDuration(s.timeS)}</span>
                    </p>
                    <ul className="mt-1 list-disc pl-5 text-xs text-muted-foreground">
                      {s.assumptions.map((a) => (
                        <li key={a.key + a.text}>{plain(a)}</li>
                      ))}
                    </ul>
                  </li>
                ))}
            </ul>
          </div>
          {p.intermediateTargets.length > 0 && (
            <div>
              <p className="mb-1.5 eyebrow">{t.prediction.intermediate}</p>
              <ul className="space-y-1.5 text-sm">
                {p.intermediateTargets.map((x) => (
                  <li key={x.key} className="rounded-xl bg-surface-2 px-3 py-2">
                    {plain(x)}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
      {!compact && (
        <details className="text-sm">
          <summary className="cursor-pointer font-semibold">{t.prediction.confidenceWhy}</summary>
          <ul className="mt-1 space-y-1 text-xs text-muted-foreground" data-testid="confidence-reasons">
            {p.confidence.reasons.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
          {p.assumptions.length > 0 && (
            <>
              <p className="mt-2 font-semibold">{t.prediction.assumptions}</p>
              <ul className="mt-1 list-disc space-y-1 pl-5 text-xs text-muted-foreground">
                {p.assumptions.map((a) => (
                  <li key={a.key + a.text}>{plain(a)}</li>
                ))}
              </ul>
            </>
          )}
        </details>
      )}
    </div>
  );

  return (
    <section data-testid="prediction-card" className="surface rounded-[1.5rem] p-4">
      <h2 className="mb-2 flex items-center gap-1.5 eyebrow">
        <Timer className="size-3.5" aria-hidden /> {title}
      </h2>
      {compact ? (
        <Link href="/rendiment" className="flex items-center justify-between gap-3">
          <div className="min-w-0 flex-1">{body}</div>
          <ChevronRight className="size-5 shrink-0 text-muted-foreground" aria-hidden />
        </Link>
      ) : (
        body
      )}
    </section>
  );
}
