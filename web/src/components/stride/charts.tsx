"use client";

import { Area, Bar, BarChart, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { WeekVolume } from "@/lib/engine";
import type { PredictionSnapshot } from "@/lib/types";
import { formatDuration } from "@/lib/format";
import { formatShortDate } from "@/lib/time";

const axis = { fontSize: 11, fill: "var(--muted-foreground)" };

export function WeeklyVolumeChart({ weeks }: { weeks: WeekVolume[] }) {
  const rows = weeks.map((w) => ({ label: formatShortDate(w.weekStart), km: w.distanceKm }));
  return (
    <div className="h-48 w-full" role="img" aria-label={`Volum setmanal: ${rows.map((r) => `${r.label} ${r.km ?? "sense dades"} km`).join(", ")}`}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={rows} margin={{ top: 8, right: 4, bottom: 0, left: -20 }}>
          <CartesianGrid vertical={false} stroke="var(--border)" />
          <XAxis dataKey="label" tick={axis} tickLine={false} axisLine={false} interval={0} />
          <YAxis tick={axis} tickLine={false} axisLine={false} allowDecimals={false} />
          <Tooltip
            cursor={{ fill: "var(--muted)" }}
            contentStyle={{ background: "var(--popover)", border: "1px solid var(--border)", borderRadius: 8, color: "var(--popover-foreground)" }}
            formatter={(v) => [v == null ? "sense dades" : `${v} km`, "Volum"]}
          />
          <Bar dataKey="km" fill="var(--chart-1)" radius={[6, 6, 0, 0]} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

export function PredictionHistoryChart({ snapshots }: { snapshots: PredictionSnapshot[] }) {
  // Insufficient snapshots have no times: they are not plotted (never as 0).
  const ok = snapshots.filter((s) => s.estimateSec != null && s.lowSec != null && s.highSec != null);
  const rows = ok.map((s) => ({
    label: formatShortDate(s.createdAt.slice(0, 10)),
    estimate: s.estimateSec as number,
    range: [s.lowSec as number, s.highSec as number] as [number, number],
  }));
  const lows = ok.map((s) => s.lowSec as number);
  const highs = ok.map((s) => s.highSec as number);
  const domain: [number, number] = [Math.floor(Math.min(...lows) / 60 - 1) * 60, Math.ceil(Math.max(...highs) / 60 + 1) * 60];
  return (
    <div className="h-52 w-full" role="img" aria-label={`Historial d'estimacions: ${rows.map((r) => `${r.label} ${formatDuration(r.estimate)}`).join(", ")}`}>
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={rows} margin={{ top: 8, right: 4, bottom: 0, left: 4 }}>
          <CartesianGrid vertical={false} stroke="var(--border)" />
          <XAxis dataKey="label" tick={axis} tickLine={false} axisLine={false} />
          <YAxis
            tick={axis}
            tickLine={false}
            axisLine={false}
            domain={domain}
            reversed
            width={52}
            tickFormatter={(v: number) => formatDuration(v)}
          />
          <Tooltip
            contentStyle={{ background: "var(--popover)", border: "1px solid var(--border)", borderRadius: 8, color: "var(--popover-foreground)" }}
            formatter={(v, name) =>
              Array.isArray(v)
                ? [`${formatDuration(Number(v[0]))}–${formatDuration(Number(v[1]))}`, "Rang"]
                : [formatDuration(Number(v)), name === "estimate" ? "Estimació" : String(name)]
            }
          />
          <Area dataKey="range" stroke="none" fill="var(--chart-1)" fillOpacity={0.25} />
          <Line dataKey="estimate" stroke="var(--chart-2)" strokeWidth={2} dot={{ r: 3 }} />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}
