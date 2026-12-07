import { ArrowRightIcon, KeyRoundIcon, LockKeyholeIcon } from "lucide-react";
import type { ReactNode } from "react";

import { DateText, Fig, FigureGrid, NotesList, PctText, PriceText, When } from "@/components/positions/parts";
import { StatusBadge } from "@/components/sigmax/StatusBadge";
import { Button } from "@/components/ui/button";
import { cardClass } from "@/components/ui/card";
import { Spinner } from "@/components/ui/spinner";
import { formatBps, plural } from "@/lib/format";
import type { SignalNote } from "@/lib/notebook";
import {
  assetSymbol,
  entriesLabel,
  fundingSymbol,
  poolFeeText,
  positionAmount,
  positionNotes,
  resultOf,
  signalName,
  type LeaderPosition,
  type SignalLeg,
} from "@/lib/positions";
import { ifClosedNowPct, useCloseQuote, type TradeClosing } from "@/lib/studio";
import { cn } from "@/lib/utils";

/**
 * One open trade in the leader's studio, for the leader alone: what a full close would realize now
 * (the pool's own quote for everything the vaults hold, after its fee) as the main figure, the
 * change at the Reflector price beside it, the figures, and each signal in it once, with the
 * leader's private details on its own row. While a close from this studio is ending it
 * (`closing`), the card says so and offers no action.
 *
 * Root: `article[data-testid="open-trade"][data-asset][data-state="open"][data-closing]`.
 */
export function OpenTradeCard({
  position: p,
  closing,
  noteOf,
  notesLocked,
  actions,
}: {
  position: LeaderPosition;
  /** A close from this studio is ending this trade; null otherwise. */
  closing: TradeClosing | null;
  /** The leader's private details of a signal, by its number, when known (notebook or this browser). */
  noteOf: (seq: number | null) => SignalNote | undefined;
  /** The notebook is locked: one line says where the details are, with its unlock button. */
  notesLocked: { busy: boolean; unlock: () => void } | null;
  /** "Close now" and "Partial close" (hidden while `closing`). */
  actions: ReactNode;
}) {
  const sym = assetSymbol(p);
  const quote = useCloseQuote(p, !closing);
  const ifClosed = quote.data !== undefined ? ifClosedNowPct(p, quote.data) : null;
  const fee = poolFeeText(p);
  const ownerLeft = p.exitedByWithdrawal + (p.exitedByOwner ?? 0);
  const result = resultOf(p);

  return (
    <article
      className={cn(cardClass, "flex min-w-0 flex-col gap-4 p-4 sm:p-5")}
      data-testid="open-trade"
      data-asset={sym}
      data-state="open"
      data-closing={closing ? (closing.full ? "full" : "partial") : undefined}
      aria-labelledby={`otrade-${p.id}`}
    >
      <header className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h3 id={`otrade-${p.id}`} className="text-base font-semibold">
              {sym}
              <span className="sr-only"> trade</span>
            </h3>
            {closing ? (
              <StatusBadge tone="neutral">{closing.full ? "Closing" : "Updating"}</StatusBadge>
            ) : (
              <StatusBadge tone="info">Open</StatusBadge>
            )}
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            {p.openedAt ? (
              <>
                Opened <DateText at={p.openedAt} />
              </>
            ) : (
              "Began before Sigmax's history"
            )}{" "}
            · {entriesLabel(p.entries.length)} · {plural(p.vaults, "vault")}
          </p>
        </div>
        <Headline position={p} closing={closing} ifClosed={ifClosed} quoteState={quote.isError ? "error" : quote.data !== undefined ? "ready" : quote.fetchStatus === "idle" ? "none" : "reading"} fee={fee} />
      </header>

      <FigureGrid>
        <Fig label="Average entry" testId="position-avg-entry">
          <PriceText price={p.avgEntryPrice} position={p} />
        </Fig>
        <Fig label="Current price" testId="position-current-price">
          <PriceText price={p.currentPrice} position={p} />
        </Fig>
        <Fig label="Value in vaults now" testId="position-value">
          {closing ? (
            <span className="text-muted-foreground">Updating…</span>
          ) : p.currentValue === null ? (
            <span className="text-muted-foreground">Not known</span>
          ) : (
            <span className="tabular-nums">
              {positionAmount(p.currentValue, p.fundingDecimals)} <span className="text-muted-foreground">{fundingSymbol(p)}</span>
            </span>
          )}
        </Fig>
        <Fig label="Vaults still in it" testId="position-vaults">
          <span className="tabular-nums">{`${p.vaultsOpen} of ${p.vaults}`}</span>
          {ownerLeft > 0 && <span className="block text-xs font-normal text-muted-foreground">{plural(ownerLeft, "follower")} left on their own</span>}
        </Fig>
      </FigureGrid>

      {p.realizedPct != null && (
        <p className="text-sm text-muted-foreground">
          Part of it was sold already: <PctText pct={p.realizedPct} className="font-medium" /> on what was sold.
        </p>
      )}

      <Legs position={p} noteOf={noteOf} />
      {notesLocked && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground" data-testid="trade-notes-locked">
          <span>Each signal&apos;s size and prices are in your locked notebook.</span>
          <Button variant="outline" size="sm" onClick={notesLocked.unlock} disabled={notesLocked.busy} data-testid="trade-notes-unlock">
            {notesLocked.busy ? <Spinner data-icon="inline-start" aria-hidden="true" /> : <KeyRoundIcon data-icon="inline-start" aria-hidden="true" />}
            {notesLocked.busy ? "Confirm in your wallet…" : "Show my signal details"}
          </Button>
        </div>
      )}
      <NotesList notes={[...(result.note ? [result.note] : []), ...positionNotes(p)]} />

      <div className="flex flex-wrap items-center gap-2 border-t pt-4">
        {closing ? <ClosingLine closing={closing} symbol={sym} /> : actions}
      </div>
    </article>
  );
}

/**
 * The card's main figure: "If closed now" from the pool's quote, with the change at the Reflector
 * price as the second line; without a quote, the change alone, said to be before the pool's price
 * and fee; while closing, "Closing…".
 */
function Headline({
  position: p,
  closing,
  ifClosed,
  quoteState,
  fee,
}: {
  position: LeaderPosition;
  closing: TradeClosing | null;
  ifClosed: number | null;
  quoteState: "ready" | "reading" | "error" | "none";
  fee: string | null;
}) {
  const box = "flex flex-col items-end text-right max-sm:items-start max-sm:text-left";
  if (closing) {
    return (
      <div className={box}>
        <span className="text-xs text-muted-foreground">{closing.full ? "Your close" : "Your partial close"}</span>
        <span className="inline-flex items-center gap-1.5 text-base font-medium text-muted-foreground" data-testid="position-closing">
          <Spinner className="size-3.5" aria-hidden="true" />
          {closing.full ? "Selling…" : "Updating…"}
        </span>
      </div>
    );
  }
  const change = (
    <PctText pct={p.resultPct} className="font-medium" />
  );
  if (ifClosed !== null || quoteState === "reading") {
    return (
      <div className={box}>
        <span className="text-xs text-muted-foreground">If closed now</span>
        <span className="text-xl font-semibold tracking-tight" data-testid="if-closed-now">
          {ifClosed !== null ? (
            <PctText pct={ifClosed.toFixed(2)} />
          ) : (
            <span className="inline-flex items-center gap-1.5 text-base font-medium text-muted-foreground">
              <Spinner className="size-3.5" aria-hidden="true" />
              Asking the pool…
            </span>
          )}
        </span>
        <span className="max-w-[20rem] text-xs text-muted-foreground" data-testid="if-closed-note">
          The pool&apos;s quote for all {positionAmount(p.holding ?? "0", p.assetDecimals)} {assetSymbol(p)}, after its {fee ?? "fee"}
          {fee ? " fee" : ""}.
        </span>
        <span className="mt-1 flex flex-wrap items-center justify-end gap-x-1.5 text-sm text-muted-foreground max-sm:justify-start" data-testid="position-result">
          Change since entry {change}
        </span>
        <span className="text-xs text-muted-foreground">At the Reflector price.</span>
      </div>
    );
  }
  return (
    <div className={box}>
      <span className="text-xs text-muted-foreground">Change since entry</span>
      <span className="text-xl font-semibold tracking-tight" data-testid="position-result">
        <PctText pct={p.resultPct} />
      </span>
      <span className="max-w-[16rem] text-xs text-muted-foreground" data-testid="position-fee-note">
        At the Reflector price, before the pool&apos;s price and fee.
      </span>
    </div>
  );
}

/** In place of the actions while a close from this studio is ending the trade. */
function ClosingLine({ closing, symbol }: { closing: TradeClosing; symbol: string }) {
  const sold = plural(closing.copied, "vault");
  const text =
    closing.copied === 0
      ? `Your close of ${symbol} is being copied into the vaults.`
      : closing.full
        ? `Your close sold in ${sold}. This trade leaves Open trades once Sigmax's relay has read the sells, usually within a minute.`
        : `Your partial close sold in ${sold}. These figures update once Sigmax's relay has read the sells, usually within a minute.`;
  return (
    <p role="status" className="flex items-start gap-2 text-sm text-muted-foreground" data-testid="trade-closing">
      <Spinner className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
      <span>{text}</span>
    </p>
  );
}

/** The private part of a signal, short, for its row: "10% of USDC · Take profit 0.45", or "100% of XLM". */
export function legNoteText(note: SignalNote): string {
  const size = formatBps(note.sizeBps);
  if (note.kind === "close") return `${size} of ${note.base}`;
  const parts = [`${size} of ${note.quote}`];
  if (note.takeProfit) parts.push(`Take profit ${note.takeProfit}`);
  if (note.stopLoss) parts.push(`Stop loss ${note.stopLoss}`);
  return parts.join(" · ");
}

/** Buys and sells per signal, oldest first, summed over the vaults; each with the leader's private details when known. */
function Legs({ position: p, noteOf }: { position: LeaderPosition; noteOf: (seq: number | null) => SignalNote | undefined }) {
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
        {legs.map(({ side, leg, inSym, outSym, inDec, outDec }) => {
          const note = noteOf(leg.signalSeq);
          return (
            <li key={`${side}-${leg.signalSeq}-${leg.at}`} className="flex flex-col gap-1 px-3 py-2 sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-3" data-testid="position-leg" data-side={side.toLowerCase()} data-signal={leg.signalSeq ?? undefined}>
              <span className="min-w-28 font-medium whitespace-nowrap" data-testid="leg-signal">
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
              {note && (
                <span className="inline-flex min-w-0 items-start gap-1.5 text-foreground" data-testid="leg-note" title="Only you see this">
                  <LockKeyholeIcon className="mt-0.5 size-3.5 shrink-0 text-primary" aria-hidden="true" />
                  <span>
                    <span className="sr-only">Your private details, only you see them: </span>
                    {legNoteText(note)}
                  </span>
                </span>
              )}
              <span className="flex items-center gap-3 text-xs text-muted-foreground">
                <span className="whitespace-nowrap">{plural(leg.vaults, "vault")}</span>
                <When at={leg.at} />
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
