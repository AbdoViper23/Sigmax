import { ArrowRightIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cardClass } from "@/components/ui/card";
import { plural } from "@/lib/format";
import { FEE_NOTES } from "@/lib/copy";
import { assetSymbol, entriesLabel, fundingSymbol, poolFeeText, positionAmount, positionNotes, resultOf, signalName, type LeaderPosition, type SignalLeg } from "@/lib/positions";
import { cn } from "@/lib/utils";

import { DateText, Fig, FigureGrid, NotesList, PctText, PriceText, ResultText, StateBadge, When } from "./parts";

export interface LeaderPositionCardProps {
  /** One leader position as `GET /leaders/:address/positions` serves it (open or closed). */
  position: LeaderPosition;
  /**
   * @deprecated No longer shown (round 3: one figure, "Vaults still in it", from the position). Keep
   * `holdings` for the publish form's close summary instead.
   */
  holdingVaults?: number;
  /** Controls under the figures: the studio's "Close now" / "Partial close" buttons. */
  actions?: ReactNode;
  /** Shown under the actions, for example a close's outcome inline. */
  footer?: ReactNode;
  /** The asset's heading level (default 3: under a section's h2). */
  headingLevel?: 2 | 3 | 4;
  className?: string;
  "data-testid"?: string;
}

/**
 * A leader's trade in one asset across every follower vault in it: entries per signal (how many
 * vaults, what they paid and got), the average entry price, the current Reflector price and the
 * change since entry, what the vaults still hold is worth now; once finished, the average exit
 * price and the realized result. Open positions are for the leader alone (the relay serves them
 * only to the leader's session): never render an open one on a public page.
 *
 * Usage (studio, P-A): `<LeaderPositionCard position={p} holdingVaults={holdings?.[p.asset]?.vaults}
 * actions={<CloseButtons … />} footer={<CloseOutcome … />} />`.
 *
 * Root: `article[data-testid="leader-position"][data-asset][data-state]`.
 */
export function LeaderPositionCard({ position: p, actions, footer, headingLevel = 3, className, "data-testid": testId = "leader-position" }: LeaderPositionCardProps) {
  const H = `h${headingLevel}` as const;
  const sym = assetSymbol(p);
  const fund = fundingSymbol(p);
  const open = p.state === "open";
  const result = resultOf(p);

  return (
    <article className={cn(cardClass, "flex min-w-0 flex-col gap-4 p-4 sm:p-5", className)} data-testid={testId} data-asset={sym} data-state={p.state} aria-labelledby={`lpos-${p.id}`}>
      <header className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <H id={`lpos-${p.id}`} className="text-base font-semibold">
              {sym}
              <span className="sr-only"> trade</span>
            </H>
            <StateBadge state={p.state} />
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            {p.openedAt ? (
              <>
                Opened <DateText at={p.openedAt} />
              </>
            ) : (
              "Began before Sigmax's history"
            )}
            {!open && p.closedAt && (
              <>
                , finished <DateText at={p.closedAt} />
              </>
            )}{" "}
            · {entriesLabel(p.entries.length)} · {plural(p.vaults, "vault")}
          </p>
        </div>
        <div className="flex flex-col items-end text-right max-sm:items-start max-sm:text-left">
          <span className="text-xs text-muted-foreground">{open ? "Change since entry" : "Result"}</span>
          <span className="text-xl font-semibold tracking-tight" data-testid="position-result">
            <ResultText position={p} label={false} />
          </span>
          {result.label && <span className="text-xs text-muted-foreground">{result.label}</span>}
          <span className="max-w-[16rem] text-xs text-muted-foreground" data-testid="position-fee-note">
            {open ? FEE_NOTES.change(poolFeeText(p)) : result.kind === "realized" ? FEE_NOTES.result(poolFeeText(p)) : null}
          </span>
        </div>
      </header>

      <FigureGrid>
        <Fig label="Average entry" testId="position-avg-entry">
          <PriceText price={p.avgEntryPrice} position={p} />
        </Fig>
        {open ? (
          <Fig label="Current price" testId="position-current-price">
            <PriceText price={p.currentPrice} position={p} />
          </Fig>
        ) : (
          <Fig label="Average exit" testId="position-avg-exit">
            <PriceText price={p.avgExitPrice} position={p} />
          </Fig>
        )}
        {open ? (
          <Fig label="Value in vaults now" testId="position-value">
            {p.currentValue === null ? (
              <span className="text-muted-foreground">Not known</span>
            ) : (
              <span className="tabular-nums">
                {positionAmount(p.currentValue, p.fundingDecimals)} <span className="text-muted-foreground">{fund}</span>
              </span>
            )}
          </Fig>
        ) : (
          <Fig label="Paid, then received">
            <span className="tabular-nums">
              {positionAmount(p.spent, p.fundingDecimals)} <ArrowRightIcon aria-hidden="true" className="inline size-3 text-muted-foreground" />
              <span className="sr-only"> then </span> {positionAmount(p.received, p.fundingDecimals)} <span className="text-muted-foreground">{fund}</span>
            </span>
          </Fig>
        )}
        <Fig label={open ? "Vaults still in it" : "Vaults in it"} testId="position-vaults">
          <span className="tabular-nums">{open ? `${p.vaultsOpen} of ${p.vaults}` : p.vaults}</span>
          {p.exitedByWithdrawal + (p.exitedByOwner ?? 0) > 0 && (
            <span className="block text-xs font-normal text-muted-foreground">{plural(p.exitedByWithdrawal + (p.exitedByOwner ?? 0), "follower")} left on their own</span>
          )}
        </Fig>
      </FigureGrid>

      {open && p.realizedPct != null && (
        <p className="text-sm text-muted-foreground">
          Part of it was sold already: <PctText pct={p.realizedPct} className="font-medium" /> on what was sold.
        </p>
      )}

      <Legs position={p} />
      <NotesList notes={[...(result.note ? [result.note] : []), ...positionNotes(p)]} />
      {actions && <div className="flex flex-wrap items-center gap-2 border-t pt-4">{actions}</div>}
      {footer}
    </article>
  );
}

/** Buys and sells per signal, oldest first, summed over the vaults. */
function Legs({ position: p }: { position: LeaderPosition }) {
  const sym = assetSymbol(p);
  const fund = fundingSymbol(p);
  const legs: { side: "Buy" | "Sell"; leg: SignalLeg; inSym: string; outSym: string; inDec: number | null; outDec: number | null }[] = [
    ...p.entries.map((leg) => ({ side: "Buy" as const, leg, inSym: fund, outSym: sym, inDec: p.fundingDecimals, outDec: p.assetDecimals })),
    ...p.exits.map((leg) => ({ side: "Sell" as const, leg, inSym: sym, outSym: fund, inDec: p.assetDecimals, outDec: p.fundingDecimals })),
  ].sort((a, b) => Date.parse(a.leg.at) - Date.parse(b.leg.at));
  if (legs.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      <h4 className="text-xs font-medium text-muted-foreground">Signals in it</h4>
      <ol className="flex flex-col divide-y rounded-lg border text-sm" data-testid="position-legs">
        {legs.map(({ side, leg, inSym, outSym, inDec, outDec }) => (
          <li key={`${side}-${leg.signalSeq}-${leg.at}`} className="flex flex-col gap-1 px-3 py-2 sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-3" data-testid="position-leg" data-side={side.toLowerCase()}>
            <span className="min-w-28 font-medium whitespace-nowrap">
              {side} · {signalName(leg.signalSeq)}
            </span>
            <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 tabular-nums">
              <span className="whitespace-nowrap">
                {positionAmount(leg.amountIn, inDec)} <span className="text-muted-foreground">{inSym}</span>
              </span>
              <ArrowRightIcon aria-hidden="true" className="size-3 text-muted-foreground" />
              <span className="sr-only">for</span>
              <span className="whitespace-nowrap">
                {positionAmount(leg.amountOut, outDec)} <span className="text-muted-foreground">{outSym}</span>
              </span>
            </span>
            <span className="flex items-center gap-3 text-xs text-muted-foreground">
              <span className="whitespace-nowrap">{plural(leg.vaults, "vault")}</span>
              <When at={leg.at} />
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}
