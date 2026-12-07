import { ArrowRightIcon } from "lucide-react";
import type { ReactNode } from "react";

import { TxLink } from "@/components/sigmax/TxLink";
import { cardClass } from "@/components/ui/card";
import { FEE_NOTES } from "@/lib/copy";
import { assetSymbol, entriesLabel, fundingSymbol, isWalletExit, poolFeeText, positionAmount, positionNotes, resultOf, signalName, valueAt, type VaultPosition } from "@/lib/positions";
import { cn } from "@/lib/utils";

import { DateText, Fig, FigureGrid, NotesList, PctText, PriceText, ResultText, StateBadge, When } from "./parts";

export interface VaultPositionCardProps {
  /** One vault position as `GET /vaults/:vault/positions` serves it (open or closed). */
  position: VaultPosition;
  /**
   * What the vault holds of the asset on-chain now (base units). When given, "In the vault" and
   * "Value now" use it instead of the relay's `holding`, which can trail the chain by a minute.
   */
  held?: bigint | null;
  /** Controls under the figures, for example the owner's "Exit now" button. */
  actions?: ReactNode;
  /** The holding's value in the Balances card's unit ("about $0.60"), shown beside "Value now". */
  valueUsd?: ReactNode;
  /** The asset's heading level (default 3: under a section's h2). */
  headingLevel?: 2 | 3 | 4;
  className?: string;
  "data-testid"?: string;
}

/**
 * One vault's trade in one asset: its entries (each with its signal number and transaction), the
 * average entry price, the current Reflector price and the change since entry, and what the
 * holding is worth now; once finished, the average exit price and the realized result. Figures
 * the relay cannot back are said as "Not known", and `complete: false` / `priced: false` add a
 * one-line note. Presentational: the caller fetches the position and the on-chain holding.
 *
 * Root: `article[data-testid="vault-position"][data-asset][data-state]`.
 */
export function VaultPositionCard({ position: p, held, actions, valueUsd, headingLevel = 3, className, "data-testid": testId = "vault-position" }: VaultPositionCardProps) {
  const H = `h${headingLevel}` as const;
  const sym = assetSymbol(p);
  const fund = fundingSymbol(p);
  const open = p.state === "open";
  const holding = held ?? (p.holding !== null ? BigInt(p.holding) : null);
  const value = open && holding !== null ? valueAt(holding, p.currentPrice, p.assetDecimals, p.fundingDecimals) : null;
  const result = resultOf(p);

  return (
    <article className={cn(cardClass, "flex min-w-0 flex-col gap-4 p-4 sm:p-5", className)} data-testid={testId} data-asset={sym} data-state={p.state} aria-labelledby={`pos-${p.id}`}>
      <header className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <H id={`pos-${p.id}`} className="text-base font-semibold">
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
            · {entriesLabel(p.entries.length)}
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
          <Fig label="In the vault" testId="position-held">
            {holding === null ? <span className="text-muted-foreground">Not known</span> : <span className="tabular-nums">{positionAmount(holding, p.assetDecimals)} <span className="text-muted-foreground">{sym}</span></span>}
          </Fig>
        ) : (
          <Fig label="Paid, then received">
            <span className="tabular-nums">
              {positionAmount(p.spent, p.fundingDecimals)} <ArrowRightIcon aria-hidden="true" className="inline size-3 text-muted-foreground" />
              <span className="sr-only"> then </span> {positionAmount(p.received, p.fundingDecimals)} <span className="text-muted-foreground">{fund}</span>
            </span>
          </Fig>
        )}
        {open ? (
          <Fig label="Value now" testId="position-value">
            {value === null ? (
              <span className="text-muted-foreground">Not known</span>
            ) : (
              <span className="tabular-nums">
                {positionAmount(value, p.fundingDecimals)} <span className="text-muted-foreground">{fund}</span>
                {valueUsd && <span className="block text-xs font-normal text-muted-foreground">{valueUsd}</span>}
              </span>
            )}
          </Fig>
        ) : (
          <Fig label="Closed by">{p.closedBy === "withdrawal" ? "Withdrawn, kept in the wallet" : p.closedBy === "owner_exit" ? "Exit now: sold from your wallet" : "A signal's sell"}</Fig>
        )}
      </FigureGrid>

      {open && p.realizedPct != null && (
        <p className="text-sm text-muted-foreground">
          Part of it was sold already: <PctText pct={p.realizedPct} className="font-medium" /> on what was sold.
        </p>
      )}

      <TradeLegs position={p} />
      <NotesList notes={[...(result.note && result.kind !== "realized" && result.kind !== "unrealized" ? [result.note] : []), ...positionNotes(p)]} />
      {actions && <div className="flex flex-wrap items-center gap-2 border-t pt-4">{actions}</div>}
    </article>
  );
}

/** Every buy and sell of the position, oldest first, each with its signal and transaction. */
function TradeLegs({ position: p }: { position: VaultPosition }) {
  const sym = assetSymbol(p);
  const fund = fundingSymbol(p);
  const legs = [
    ...p.entries.map((e) => ({ side: "Buy" as const, seq: e.signalSeq, wallet: false, at: e.at, tx: e.tx, paid: e.spent, paidSym: fund, paidDec: p.fundingDecimals, got: e.bought, gotSym: sym, gotDec: p.assetDecimals, exact: e.exact })),
    ...p.exits.map((x) => ({ side: "Sell" as const, seq: x.signalSeq, wallet: isWalletExit(x), at: x.at, tx: x.tx, paid: x.sold, paidSym: sym, paidDec: p.assetDecimals, got: x.received, gotSym: fund, gotDec: p.fundingDecimals, exact: x.exact })),
  ].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  if (legs.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      <h4 className="text-xs font-medium text-muted-foreground">Trades in it</h4>
      <ol className="flex flex-col divide-y rounded-lg border text-sm" data-testid="position-legs">
        {legs.map((l) => (
          <li key={`${l.side}-${l.tx}`} className="flex flex-col gap-1 px-3 py-2 sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-3" data-testid="position-leg" data-side={l.side.toLowerCase()} data-via={l.wallet ? "wallet" : "signal"}>
            <span className="min-w-28 font-medium whitespace-nowrap">{l.wallet ? "Sold from your wallet" : `${l.side} · ${signalName(l.seq)}`}</span>
            <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 tabular-nums">
              {l.paid === null ? <span className="text-muted-foreground">amount not known</span> : <span className="whitespace-nowrap">{positionAmount(l.paid, l.paidDec)} <span className="text-muted-foreground">{l.paidSym}</span></span>}
              <ArrowRightIcon aria-hidden="true" className="size-3 text-muted-foreground" />
              <span className="sr-only">for</span>
              {l.got === null ? (
                <span className="text-muted-foreground">not known</span>
              ) : (
                <span className="whitespace-nowrap">
                  {!l.exact && <span className="text-muted-foreground">at least </span>}
                  {positionAmount(l.got, l.gotDec)} <span className="text-muted-foreground">{l.gotSym}</span>
                </span>
              )}
            </span>
            <span className="flex items-center gap-3 text-muted-foreground">
              <When at={l.at} className="text-xs" />
              <TxLink hash={l.tx} chars={4} />
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}
