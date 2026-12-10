"use client";

import { t } from "@/i18n";
import { useNow } from "@/hooks/use-now";
import { raceCountdown } from "@/lib/time";
import type { Race } from "@/lib/types";

const BLOCK_DAYS = 112; // 16-week reference block, only for the ring's visual fill.

/** Days-to-race ring with a big numeral. The text carries the meaning; the ring is decorative. */
export function CountdownRing({ race, size = 120 }: { race: Race; size?: number }) {
  const now = useNow();
  const cd = now ? raceCountdown(race.startLocal, now, race.timezone) : null;
  const days = cd && !cd.isPast ? cd.days : 0;
  const frac = cd ? (cd.isPast || cd.isRaceDay ? 1 : 1 - Math.min(days, BLOCK_DAYS) / BLOCK_DAYS) : 0;
  const r = size / 2 - 8;
  const c = 2 * Math.PI * r;
  const label = cd == null ? "…" : cd.isRaceDay ? t.home.raceDay : cd.isPast ? t.home.racePast : t.home.countdownDays(cd.days);
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90" aria-hidden>
        <defs>
          <linearGradient id="ring-grad" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="var(--type-race)" />
            <stop offset="100%" stopColor="var(--brand)" />
          </linearGradient>
        </defs>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--surface-3)" strokeWidth={9} />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke="url(#ring-grad)"
          strokeWidth={9}
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - frac)}
          style={{ transition: "stroke-dashoffset 900ms cubic-bezier(0.2,0.8,0.2,1)" }}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="num-display text-[2.2rem]" aria-hidden>
          {cd == null ? "…" : cd.isPast || cd.isRaceDay ? "0" : days}
        </span>
        <span className="text-[10px] font-bold tracking-wider text-muted-foreground uppercase" aria-hidden>
          {t.race.daysLeft}
        </span>
        <span className="sr-only">{label}</span>
      </div>
    </div>
  );
}
