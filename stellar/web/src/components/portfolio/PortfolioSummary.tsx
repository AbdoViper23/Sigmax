import type { ReactNode } from "react";

import { Usd } from "@/components/sigmax/Amount";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

/**
 * The three figures on top of the portfolio: what the vaults hold in total, how many there are,
 * and how many trades they copied. `null` means still loading; a figure that could not be computed
 * says so in its note.
 */
export function PortfolioSummary({
  totalUsd,
  partial,
  vaults,
  copiedTrades,
  tradesNote,
}: {
  totalUsd: bigint | null;
  /** Some vault or price is missing from the total. */
  partial: boolean;
  vaults: number;
  copiedTrades: number | null;
  tradesNote?: string;
}) {
  return (
    <section aria-labelledby="portfolio-summary-title" className="mb-8">
      <h2 id="portfolio-summary-title" className="sr-only">
        Summary
      </h2>
      <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-xl bg-border ring-1 ring-foreground/10 md:grid-cols-[2fr_1fr_1fr]" data-testid="portfolio-summary">
        <Stat label="Total in your vaults" className="col-span-2 md:col-span-1" note={partial ? "Partial: some values could not be read." : "At the Reflector oracle price."}>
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

function Stat({ label, note, children, className }: { label: string; note: string; children: ReactNode; className?: string }) {
  return (
    <div className={cn("flex flex-col gap-1 bg-card p-5", className)}>
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="font-semibold tracking-tight tabular-nums">{children}</dd>
      <dd className="text-xs text-muted-foreground">{note}</dd>
    </div>
  );
}
