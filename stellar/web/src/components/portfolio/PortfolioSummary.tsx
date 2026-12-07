import type { ReactNode } from "react";

import { Amount, Usd } from "@/components/sigmax/Amount";
import { Hint } from "@/components/sigmax/Hint";
import { Skeleton } from "@/components/ui/skeleton";
import { COMPARE_NET, plusTradesList, type NetDeposited } from "@/lib/portfolio";
import { cn } from "@/lib/utils";

/**
 * The three figures on top of the portfolio: what the vaults hold in total, how many there are,
 * and how many trades they copied. `null` means still loading; a figure that could not be computed
 * says so in its note. When the relay reports every vault's net deposits, their sum sits under the
 * total, in the assets deposited (`NetDeposited`); no gain or loss is computed (the results
 * sentence, in the hint beside Total value, says why).
 */
export function PortfolioSummary({
  totalUsd,
  partial,
  vaults,
  copiedTrades,
  tradesNote,
  net,
}: {
  totalUsd: bigint | null;
  /** Some vault or price is missing from the total. */
  partial: boolean;
  vaults: number;
  copiedTrades: number | null;
  tradesNote?: string;
  /** Every vault's deposits minus withdrawals added up; null when some vault does not report it. */
  net: NetDeposited | null;
}) {
  // The price source sits in the hint beside Total value; a partial total is said under it.
  const totalNote = partial ? "Partial: some values could not be read." : null;
  return (
    <section aria-labelledby="portfolio-summary-title" className="mb-8">
      <h2 id="portfolio-summary-title" className="sr-only">
        Summary
      </h2>
      <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-xl bg-border ring-1 ring-foreground/10 md:grid-cols-[2fr_1fr_1fr]" data-testid="portfolio-summary">
        <Stat
          label="Total value"
          hint={
            <Hint label="total value">
              <p>At the Reflector oracle price.</p>
              <p data-testid="results-note">
                Each trade&apos;s entry price and result are on its vault&apos;s page, under Open trades and History.
                {net?.complete && net.fromTrades.length === 0 && ` ${COMPARE_NET}`}
              </p>
            </Hint>
          }
          className="col-span-2 md:col-span-1"
          note={
            net ? (
              <>
                {totalNote && `${totalNote} `}
                <span data-testid="summary-net">
                  Net deposited:{" "}
                  {net.lines.length === 0 ? (
                    <Amount value={0n} symbol={net.fundingSymbol} />
                  ) : (
                    net.lines.map((l, i) => (
                      <span key={l.token}>
                        {i > 0 && " and "}
                        <Amount value={l.amount} symbol={l.symbol} />
                      </span>
                    ))
                  )}
                  {net.showUsd && net.usd !== null && (
                    <>
                      {" "}
                      (about <Usd value={net.usd} /> today)
                    </>
                  )}
                  {net.fromTrades.length > 0 && <>, plus trades ({plusTradesList(net)} withdrawn)</>}
                  {!net.complete && " (partial: some deposits predate Sigmax's history)"}.
                </span>
              </>
            ) : (
              totalNote
            )
          }
        >
          {totalUsd === null ? <Skeleton className="h-9 w-36" /> : <Usd value={totalUsd} className="text-3xl md:text-4xl" />}
        </Stat>
        <Stat label="Vaults" note={vaults === 1 ? "One leader followed." : "One leader each."}>
          <span className="text-3xl">{vaults}</span>
        </Stat>
        <Stat label="Copied trades" note={tradesNote ?? "All time, as Sigmax has indexed them."}>
          {copiedTrades === null ? <Skeleton className="h-9 w-12" /> : <span className="text-3xl">{copiedTrades}</span>}
        </Stat>
      </dl>
    </section>
  );
}

function Stat({ label, hint, note, children, className }: { label: string; hint?: ReactNode; note: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={cn("flex flex-col gap-1 bg-card p-5", className)}>
      <dt className={cn("text-sm text-muted-foreground", !!hint && "flex items-center gap-1")}>
        {label}
        {hint}
      </dt>
      <dd className="font-semibold tracking-tight tabular-nums">{children}</dd>
      {note && <dd className="text-xs text-muted-foreground">{note}</dd>}
    </div>
  );
}
