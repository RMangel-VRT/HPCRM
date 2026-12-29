import { useState } from "react";
import { useTranslation } from "react-i18next";
import { formatCentsUsd } from "@/lib/snowRun";
import type { SnowfallBand } from "../../../../../lib/db/src/snowGuideContracts";

export interface GuideDot { key: string; inches: number; cents: number; light: boolean; label: string }
const W = 640, H = 260, LEFT = 70, RIGHT = 12, TOP = 12, BOTTOM = 36;
const BAND_EDGES: Record<SnowfallBand, [number, number]> = { under_2: [0, 2], "2_4": [2, 4], "4_6": [4, 6], "6_plus": [6, Infinity] };

/** Snowfall across, amount up. Each dot is reachable by pointer and keyboard. */
export function GuideChart({ dots, lines }: { dots: GuideDot[]; lines: { band: SnowfallBand; cents: number }[] }) {
  const { t } = useTranslation();
  const [active, setActive] = useState<string | null>(null);
  const maxIn = Math.max(8, Math.ceil(Math.max(0, ...dots.map(d => d.inches))) + 1);
  const maxCents = Math.max(10000, ...dots.map(d => d.cents), ...lines.map(l => l.cents)) * 1.1;
  const x = (inches: number) => LEFT + (inches / maxIn) * (W - LEFT - RIGHT);
  const y = (cents: number) => H - BOTTOM - (cents / maxCents) * (H - TOP - BOTTOM);
  const shown = dots.find(d => d.key === active);
  return (
    <div className="relative text-muted-foreground" data-testid="guide-chart">
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto" role="group" aria-label={t("snow.guide.chartTitle")}>
        <line x1={LEFT} y1={H - BOTTOM} x2={W - RIGHT} y2={H - BOTTOM} stroke="currentColor" />
        <line x1={LEFT} y1={TOP} x2={LEFT} y2={H - BOTTOM} stroke="currentColor" />
        {[0, 2, 4, 6, maxIn].map(n => (
          <text key={n} x={x(n)} y={H - BOTTOM + 14} textAnchor="middle" fontSize="10" fill="currentColor">{n}"</text>
        ))}
        {[0, 0.5, 1].map(f => (
          <text key={f} x={LEFT - 6} y={y((maxCents / 1.1) * f) + 3} textAnchor="end" fontSize="10" fill="currentColor">
            {formatCentsUsd(Math.round((maxCents / 1.1) * f))}
          </text>
        ))}
        <text x={(LEFT + W - RIGHT) / 2} y={H - 4} textAnchor="middle" fontSize="10" fill="currentColor">{t("snow.guide.axisSnow")}</text>
        {lines.map(l => (
          <line key={l.band} x1={x(BAND_EDGES[l.band][0])} x2={x(Math.min(BAND_EDGES[l.band][1], maxIn))} y1={y(l.cents)} y2={y(l.cents)}
            className="text-primary" stroke="currentColor" strokeWidth={2} strokeDasharray="6 3" data-testid={`guide-line-${l.band}`} />
        ))}
        {dots.map(d => (
          <circle key={d.key} cx={x(d.inches)} cy={y(d.cents)} r={5} tabIndex={0} role="img" aria-label={d.label}
            className="text-primary cursor-pointer outline-none focus-visible:stroke-[4px]" stroke="currentColor" strokeWidth={2}
            fill={d.light ? "hsl(var(--card))" : "currentColor"} data-light={d.light} data-testid={`guide-dot-${d.key}`}
            onMouseEnter={() => setActive(d.key)} onMouseLeave={() => setActive(null)}
            onFocus={() => setActive(d.key)} onBlur={() => setActive(null)} />
        ))}
      </svg>
      {shown && (
        <div role="tooltip" data-testid="guide-tooltip"
          className="pointer-events-none absolute z-10 max-w-[240px] rounded-md border bg-popover px-2 py-1 text-xs text-popover-foreground shadow-md"
          style={{ left: `${(x(shown.inches) / W) * 100}%`, top: `${(y(shown.cents) / H) * 100}%`,
            transform: `translate(${x(shown.inches) > W / 2 ? "-105%" : "5%"}, -110%)` }}>
          {shown.label}
        </div>
      )}
    </div>
  );
}
