"use client";

import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { t } from "@/i18n";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { formatDuration, formatPace } from "@/lib/format";
import type { StrideData } from "./stride-provider";

/**
 * Prediction from core `predict`: status (ok / insufficient / on hold),
 * slower–expected–faster scenarios with their assumptions, confidence with
 * its criteria, and intermediate targets when data is insufficient.
 */
export function PredictionCard({ data, compact = false }: { data: StrideData; compact?: boolean }) {
  const p = data.engine.prediction;
  const title = compact ? t.home.estimate : t.prediction.title;
  if (!data.race || !p) {
    return (
      <Card data-testid="prediction-card">
        <CardHeader>
          <CardTitle>{title}</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-muted-foreground">{t.home.noEstimate}</p>
        </CardContent>
      </Card>
    );
  }

  const ok = p.status === "ok" && p.expectedTimeS != null && p.range != null;
  const body = (
    <div className="space-y-3">
      {p.onHold && (
        <p className="rounded-lg bg-muted p-2 text-sm" data-testid="prediction-on-hold">
          {t.prediction.onHold}
        </p>
      )}
      {ok ? (
        <div>
          <p className="text-2xl font-semibold tabular" data-testid="prediction-expected">
            {formatDuration(p.expectedTimeS)}
          </p>
          <p className="text-sm tabular text-muted-foreground">
            {t.performance.range} {formatDuration(p.range!.fastS)}–{formatDuration(p.range!.slowS)} · {t.home.confidence[p.confidence.level]}
          </p>
          {p.goalGapS != null && Math.abs(p.goalGapS) >= 1 && (
            <p className="text-sm text-muted-foreground">{t.prediction.goalGap(formatDuration(Math.abs(p.goalGapS)), p.goalGapS > 0)}</p>
          )}
        </div>
      ) : (
        <div data-testid="prediction-insufficient" className="space-y-1">
          <p className="font-medium">{t.prediction.insufficient}</p>
          {!compact && p.insufficiency.map((r) => <p key={r.key} className="text-sm text-muted-foreground">{r.text}</p>)}
        </div>
      )}
      {!ok && p.intermediateTargets.length > 0 && (
        <div>
          <p className="text-xs font-medium uppercase text-muted-foreground">{t.prediction.intermediate}</p>
          <ul className="list-disc space-y-1 pl-5 text-sm" data-testid="intermediate-targets">
            {p.intermediateTargets.map((x) => (
              <li key={x.key}>
                {x.text}
                {x.paceSPerKm != null && <span className="text-muted-foreground"> ({formatPace(x.paceSPerKm)})</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
      {!compact && ok && (
        <>
          <div>
            <p className="text-xs font-medium uppercase text-muted-foreground">{t.prediction.scenarios}</p>
            <ul className="space-y-2" data-testid="prediction-scenarios">
              {[...p.scenarios]
                .sort((a, b) => b.timeS - a.timeS)
                .map((s) => (
                  <li key={s.name} className="rounded-lg border p-2">
                    <p className="flex justify-between text-sm font-medium">
                      <span>{t.prediction.bound[s.bound]}</span>
                      <span className="tabular">{formatDuration(s.timeS)}</span>
                    </p>
                    <ul className="mt-1 list-disc pl-5 text-xs text-muted-foreground">
                      {s.assumptions.map((a) => (
                        <li key={a.key + a.text}>{a.text}</li>
                      ))}
                    </ul>
                  </li>
                ))}
            </ul>
          </div>
          {p.intermediateTargets.length > 0 && (
            <div>
              <p className="text-xs font-medium uppercase text-muted-foreground">{t.prediction.intermediate}</p>
              <ul className="list-disc space-y-1 pl-5 text-sm">
                {p.intermediateTargets.map((x) => (
                  <li key={x.key}>{x.text}</li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
      {!compact && (
        <details className="text-sm">
          <summary className="cursor-pointer font-medium">{t.prediction.confidenceWhy}</summary>
          <ul className="mt-1 space-y-1 text-xs text-muted-foreground" data-testid="confidence-reasons">
            {p.confidence.reasons.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
          {p.assumptions.length > 0 && (
            <>
              <p className="mt-2 font-medium">{t.prediction.assumptions}</p>
              <ul className="mt-1 list-disc space-y-1 pl-5 text-xs text-muted-foreground">
                {p.assumptions.map((a) => (
                  <li key={a.key + a.text}>{a.text}</li>
                ))}
              </ul>
            </>
          )}
        </details>
      )}
    </div>
  );

  return (
    <Card data-testid="prediction-card">
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent>
        {compact ? (
          <Link href="/rendiment" className="flex items-center justify-between gap-3">
            {body}
            <ChevronRight className="size-5 shrink-0 text-muted-foreground" aria-hidden />
          </Link>
        ) : (
          body
        )}
      </CardContent>
    </Card>
  );
}
