/**
 * The running total of finished trades as one hand-written SVG: a line of the sum of results so far
 * (upper band) and one bar per trade (lower band). Trades are spaced evenly, not by time. Colours
 * come from theme tokens only; nothing animates. Renders nothing for fewer than two trades.
 */

import { formatDateTime, plural } from "@/lib/format";
import { POSITIONS_LIMIT, formatPoints, type ResultSeries } from "@/lib/positions";
import { cn } from "@/lib/utils";

const W = 600;
const PAD = 12;
const LINE_TOP = 8;
const LINE_BOTTOM = 96;
const BARS_TOP = 112;
const BARS_BOTTOM = 160;

const f = (n: number) => String(Math.round(n * 100) / 100);

export function ResultChart({ series, className }: { series: ResultSeries; className?: string }) {
  const { points, skipped, capped } = series;
  if (points.length < 2) return null;

  const n = points.length;
  const slot = (W - 2 * PAD) / n;
  const x = (i: number) => PAD + slot * (i + 0.5);

  const totals = [0, ...points.map((p) => p.total)];
  const span = Math.max(...totals.map(Math.abs)) || 1;
  const mid = (LINE_TOP + LINE_BOTTOM) / 2;
  const y = (v: number) => mid - (v / span) * ((LINE_BOTTOM - LINE_TOP) / 2);
  const path = [`${f(PAD)},${f(y(0))}`, ...points.map((p, i) => `${f(x(i))},${f(y(p.total))}`)].join(" ");
  const last = points[n - 1]!;

  const barSpan = Math.max(...points.map((p) => Math.abs(p.pct))) || 1;
  const barMid = (BARS_TOP + BARS_BOTTOM) / 2;
  const half = (BARS_BOTTOM - BARS_TOP) / 2;
  const barW = Math.max(1, Math.min(24, slot * 0.7));

  const total = formatPoints(last.total);
  const label = `Running total of ${plural(n, "finished trade")}: ${total} points`;
  const notes = [skipped > 0 ? `${skipped} without a known result left out.` : null, capped ? `Latest ${POSITIONS_LIMIT} trades.` : null].filter(Boolean);

  return (
    <figure className={cn("m-0", className)} data-testid="result-chart" data-total={last.total}>
      <svg viewBox={`0 0 ${W} 160`} width="100%" preserveAspectRatio="xMidYMid meet" role="img" aria-label={label} className="block h-auto w-full">
        <line x1={PAD} x2={W - PAD} y1={y(0)} y2={y(0)} className="stroke-muted-foreground" strokeWidth={1} strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />
        <polyline points={path} fill="none" stroke="var(--foreground)" strokeWidth={2} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
        <circle cx={x(n - 1)} cy={y(last.total)} r={4} fill="var(--foreground)" />
        <line x1={PAD} x2={W - PAD} y1={barMid} y2={barMid} className="stroke-border" strokeWidth={1} vectorEffect="non-scaling-stroke" />
        {points.map((p, i) => {
          const h = Math.abs(p.pct) / barSpan * half;
          const flat = p.pct === 0;
          const top = p.pct >= 0 ? barMid - h : barMid;
          return (
            <rect key={p.id} x={x(i) - barW / 2} y={flat ? barMid - 0.5 : top} width={barW} height={flat ? 1 : Math.max(h, 1)} fill={p.pct < 0 ? "var(--danger)" : p.pct > 0 ? "var(--success)" : "var(--muted-foreground)"}>
              <title>{`${formatDateTime(p.at)}, ${p.asset}, ${formatPoints(p.pct)}%`}</title>
            </rect>
          );
        })}
      </svg>
      <figcaption className="mt-1 text-xs text-muted-foreground">
        {`${plural(n, "finished trade")}, running total ${total} points (a sum of results, not a return on a deposit)`}
        {notes.length ? ` ${notes.join(" ")}` : ""}
      </figcaption>
    </figure>
  );
}
