/**
 * Small pieces every position view shares: the result or change figure (sign in the text, colour
 * and arrow repeat it), a price, a time, the caveat notes, and the figure grid. Presentational.
 */

import { MinusIcon, TrendingDownIcon, TrendingUpIcon } from "lucide-react";
import type { ReactNode } from "react";

import { StatusBadge } from "@/components/sigmax/StatusBadge";
import { formatDateTime, formatRelative } from "@/lib/format";
import { formatDateOnly } from "@/lib/portfolio";
import { formatChangePct, priceLine, pctTone, resultOf, type AnyPosition, type PctTone, type PositionFigures } from "@/lib/positions";
import { cn } from "@/lib/utils";

const TONE_CLASS: Record<PctTone, string> = { gain: "text-success", loss: "text-danger", flat: "text-muted-foreground" };
const TONE_ICON: Record<PctTone, typeof TrendingUpIcon> = { gain: TrendingUpIcon, loss: TrendingDownIcon, flat: MinusIcon };
/** The badge tones' recipe (text on a 10% tint of itself, AA in both themes); flat is muted on muted. */
const PILL_CLASS: Record<PctTone, string> = {
  gain: "border-success/30 bg-success/10 text-success",
  loss: "border-danger/30 bg-danger/10 text-danger",
  flat: "border-border bg-muted text-muted-foreground",
};

/** A signed percentage ("+1.20%", "-1.99%") with an arrow; "Not known" when null. */
export function PctText({ pct, className, unknown = "Not known" }: { pct: string | null | undefined; className?: string; unknown?: string }) {
  const text = formatChangePct(pct);
  const tone = pctTone(pct);
  if (text === null || tone === null) return <span className={cn("text-muted-foreground", className)}>{unknown}</span>;
  const Icon = TONE_ICON[tone];
  return (
    <span className={cn("inline-flex items-center gap-1 whitespace-nowrap tabular-nums", TONE_CLASS[tone], className)} data-tone={tone}>
      <Icon aria-hidden="true" className="size-3.5 shrink-0" />
      {text}
    </span>
  );
}

/**
 * A position's result (realized, unrealized, withdrawn or not known). Its short label ("Exited:
 * sold from your wallet") shows under the figure; the explaining note is read out to screen readers
 * and kept in the title (cards also print it, `NotesList`). `label={false}` leaves the label out.
 * `pill`: a known percentage as a large tinted pill (finished trades); other results stay text.
 */
export function ResultText({ position, className, label = true, pill = false }: { position: AnyPosition; className?: string; label?: boolean; pill?: boolean }) {
  const r = resultOf(position);
  const extra = (
    <>
      {label && r.label && (
        <span className="block text-xs font-normal text-muted-foreground" data-testid="result-label">
          {r.label}
        </span>
      )}
      {r.note && <span className="sr-only"> ({r.note})</span>}
    </>
  );
  if (r.kind === "withdrawn" || r.kind === "unknown") {
    return (
      <span className={cn(className)} title={r.note} data-result={r.kind} data-closed-by={"closedBy" in position ? position.closedBy : undefined}>
        <span className="text-muted-foreground">{r.text}</span>
        {extra}
      </span>
    );
  }
  const text = formatChangePct(r.pct);
  const Icon = r.tone ? TONE_ICON[r.tone] : null;
  return (
    <span title={r.note} data-result={r.kind} data-closed-by={"closedBy" in position ? position.closedBy : undefined} className={className}>
      {pill && r.tone && Icon ? (
        <span
          className={cn("inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-base font-semibold whitespace-nowrap tabular-nums", PILL_CLASS[r.tone])}
          data-tone={r.tone}
          data-testid="result-pill"
        >
          <Icon aria-hidden="true" className="size-4 shrink-0" />
          {text}
        </span>
      ) : (
        <PctText pct={r.pct} />
      )}
      {extra}
    </span>
  );
}

/** "0.1196 USDC per XLM", or "Not known". The unit is muted, the figure tabular. */
export function PriceText({ price, position, className }: { price: string | null | undefined; position: Pick<PositionFigures, "asset" | "fundingAsset">; className?: string }) {
  const line = priceLine(price, position);
  if (line === null) return <span className={cn("text-muted-foreground", className)}>Not known</span>;
  const [figure, ...unit] = line.split(" ");
  return (
    <span className={cn("whitespace-nowrap tabular-nums", className)}>
      {figure} <span className="text-muted-foreground">{unit.join(" ")}</span>
    </span>
  );
}

/** A relative time with the absolute one in its title. */
export function When({ at, className }: { at: string; className?: string }) {
  return (
    <time dateTime={at} title={formatDateTime(at)} className={cn("whitespace-nowrap", className)}>
      {formatRelative(at)}
    </time>
  );
}

/** A calendar date ("Dec 7, 2026") with the absolute time in its title; "Before Sigmax's history" when null. */
export function DateText({ at, className }: { at: string | null | undefined; className?: string }) {
  if (!at) return <span className={cn("text-muted-foreground", className)}>Before Sigmax&apos;s history</span>;
  return (
    <time dateTime={at} title={formatDateTime(at)} className={cn("whitespace-nowrap", className)}>
      {formatDateOnly(new Date(at))}
    </time>
  );
}

/** "Open" or "Finished". */
export function StateBadge({ state }: { state: "open" | "closed" }) {
  return state === "open" ? <StatusBadge tone="info">Open</StatusBadge> : <StatusBadge tone="neutral">Finished</StatusBadge>;
}

/** A grid of label/value pairs (a `dl`): two columns on phones, up to four from 640 px. */
export function FigureGrid({ children, className }: { children: ReactNode; className?: string }) {
  return <dl className={cn("grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4", className)}>{children}</dl>;
}

export function Fig({ label, children, className, testId }: { label: ReactNode; children: ReactNode; className?: string; testId?: string }) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-0.5", className)} data-testid={testId}>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-sm font-medium">{children}</dd>
    </div>
  );
}

/** The position's caveats, one sentence each; nothing when there are none. */
export function NotesList({ notes, className }: { notes: string[]; className?: string }) {
  if (notes.length === 0) return null;
  return (
    <ul className={cn("flex flex-col gap-1 text-xs text-muted-foreground", className)} data-testid="position-notes">
      {notes.map((n) => (
        <li key={n}>{n}</li>
      ))}
    </ul>
  );
}
