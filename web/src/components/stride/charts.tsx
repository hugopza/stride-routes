"use client";

import { Area, Bar, BarChart, CartesianGrid, Cell, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { WeekVolume } from "@/lib/engine";
import type { PredictionSnapshot } from "@/lib/types";
import { formatDuration } from "@/lib/format";
import { formatShortDate } from "@/lib/time";

const axis = { fontSize: 11, fill: "var(--muted-foreground)", fontWeight: 500 };
const tooltipStyle = {
  background: "var(--popover)",
  border: "1px solid var(--border)",
  borderRadius: 14,
  color: "var(--popover-foreground)",
  boxShadow: "0 12px 32px -12px rgb(0 0 0 / 0.35)",
  fontSize: 12,
  padding: "8px 12px",
};

export function WeeklyVolumeChart({ weeks }: { weeks: WeekVolume[] }) {
  const rows = weeks.map((w, i) => ({ label: formatShortDate(w.weekStart), km: w.distanceKm, current: i === weeks.length - 1 }));
  return (
    <div className="h-52 w-full" role="img" aria-label={`Volum setmanal: ${rows.map((r) => `${r.label} ${r.km ?? "sense dades"} km`).join(", ")}`}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={rows} margin={{ top: 12, right: 4, bottom: 0, left: -22 }} barCategoryGap="22%">
          <defs>
            <linearGradient id="vol-current" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--brand)" stopOpacity={1} />
              <stop offset="100%" stopColor="var(--brand)" stopOpacity={0.55} />
            </linearGradient>
            <linearGradient id="vol-past" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--type-easy)" stopOpacity={0.85} />
              <stop offset="100%" stopColor="var(--type-easy)" stopOpacity={0.3} />
            </linearGradient>
          </defs>
          <CartesianGrid vertical={false} stroke="var(--grid)" strokeDasharray="3 4" />
          <XAxis dataKey="label" tick={axis} tickLine={false} axisLine={false} interval={0} tickFormatter={(v: string) => v.split(" ")[0]} />
          <YAxis tick={axis} tickLine={false} axisLine={false} allowDecimals={false} />
          <Tooltip cursor={{ fill: "var(--surface-2)", radius: 8 }} contentStyle={tooltipStyle} formatter={(v) => [v == null ? "sense dades" : `${v} km`, "Volum"]} />
          <Bar dataKey="km" radius={[8, 8, 3, 3]} maxBarSize={30}>
            {rows.map((r) => (
              <Cell key={r.label} fill={r.current ? "url(#vol-current)" : "url(#vol-past)"} />
            ))}
          </Bar>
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
        <ComposedChart data={rows} margin={{ top: 12, right: 6, bottom: 0, left: 4 }}>
          <defs>
            <linearGradient id="pred-band" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--brand)" stopOpacity={0.35} />
              <stop offset="100%" stopColor="var(--brand)" stopOpacity={0.08} />
            </linearGradient>
          </defs>
          <CartesianGrid vertical={false} stroke="var(--grid)" strokeDasharray="3 4" />
          <XAxis dataKey="label" tick={axis} tickLine={false} axisLine={false} />
          <YAxis tick={axis} tickLine={false} axisLine={false} domain={domain} reversed width={52} tickFormatter={(v: number) => formatDuration(v)} />
          <Tooltip
            contentStyle={tooltipStyle}
            formatter={(v, name) =>
              Array.isArray(v)
                ? [`${formatDuration(Number(v[0]))}–${formatDuration(Number(v[1]))}`, "Rang"]
                : [formatDuration(Number(v)), name === "estimate" ? "Estimació" : String(name)]
            }
          />
          <Area dataKey="range" stroke="none" fill="url(#pred-band)" type="monotone" />
          <Line
            dataKey="estimate"
            stroke="var(--foreground)"
            strokeWidth={2.5}
            type="monotone"
            dot={{ r: 3.5, fill: "var(--card)", stroke: "var(--foreground)", strokeWidth: 2 }}
            activeDot={{ r: 5, fill: "var(--brand)", stroke: "var(--card)", strokeWidth: 2 }}
          />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}
