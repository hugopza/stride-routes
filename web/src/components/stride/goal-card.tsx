"use client";

import { Target } from "lucide-react";
import { t } from "@/i18n";
import { formatDuration, formatPace } from "@/lib/format";
import { formatShortDate } from "@/lib/time";
import { seasonOutline } from "@/lib/engine";
import type { StrideData } from "./stride-provider";

/**
 * The goal and today's estimate as two separate things, with the gap between them and the
 * sessions that will show whether it closes. The plan follows the goal; nothing is promised.
 */
export function GoalCard({ data }: { data: StrideData }) {
  const goal = data.race?.goalTimeSec;
  if (!data.race || !goal) return null;
  const season = seasonOutline(data.engine, data.plan?.core);
  if (!season) return null;
  const p = data.engine.prediction;
  const estimate = p?.status === "ok" ? p.expectedTimeS : null;
  const gap = estimate != null ? estimate - goal : null;
  const { racePace } = season;
  return (
    <section className="surface rounded-[1.5rem] p-4" data-testid="goal-card">
      <h2 className="mb-3 flex items-center gap-1.5 eyebrow">
        <Target className="size-3.5" aria-hidden /> {t.goalCard.title}
      </h2>
      <dl className="grid grid-cols-2 gap-3">
        <div>
          <dt className="text-xs text-muted-foreground">{t.goalCard.goal}</dt>
          <dd className="num-display text-2xl">{formatDuration(goal)}</dd>
          <dd className="text-xs tabular text-muted-foreground">{formatPace(season.goalPaceSPerKm)}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">{t.goalCard.today}</dt>
          <dd className="num-display text-2xl">{estimate != null ? formatDuration(estimate) : "—"}</dd>
          <dd className="text-xs tabular text-muted-foreground">{estimate != null ? formatPace(estimate / (data.race.distanceM / 1000)) : t.goalCard.noEstimate}</dd>
        </div>
      </dl>
      <p className="mt-3 text-sm">{gap == null ? t.goalCard.unknown : gap >= 1 ? t.goalCard.gap(formatDuration(gap)) : t.goalCard.reached}</p>
      <p className="mt-1 text-sm text-muted-foreground" data-testid="working-pace">
        {racePace.workingPaceSPerKm == null
          ? t.goalCard.honest
          : racePace.basis === "form"
            ? t.goalCard.workingForm(formatPace(racePace.workingPaceSPerKm))
            : t.goalCard.workingGoal(formatPace(racePace.workingPaceSPerKm))}
      </p>
      {racePace.proposal && (
        <div className="mt-3 rounded-xl bg-surface-2 px-3 py-2 text-sm" data-testid="race-pace-proposal">
          <p className="font-semibold">{t.goalCard.proposal(formatPace(racePace.proposal.paceSPerKm), formatDuration(racePace.proposal.timeS))}</p>
          <p className="text-muted-foreground">{t.goalCard.proposalHelp}</p>
        </div>
      )}
      {season.checkpoints.length > 0 && (
        <>
          <h3 className="mt-4 mb-2 eyebrow">{t.goalCard.checkpoints}</h3>
          <ol className="space-y-1.5">
            {season.checkpoints.map((c) => (
              <li key={c.key} className="rounded-xl bg-surface-2 px-3 py-2 text-sm">
                <span className="block text-xs font-semibold text-muted-foreground">{t.goalCard.weekOf(formatShortDate(c.date))}</span>
                {c.text}
              </li>
            ))}
          </ol>
        </>
      )}
      {season.notes.map((n) => (
        <p key={n.key} className="mt-3 text-sm text-muted-foreground" data-testid="season-note">
          {n.text}
        </p>
      ))}
    </section>
  );
}
