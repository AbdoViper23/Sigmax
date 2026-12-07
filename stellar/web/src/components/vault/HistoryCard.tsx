import { FinishedTradesTable } from "@/components/positions/FinishedTradesTable";
import { NoFinishedTrades, PositionsBoundary } from "@/components/positions/PositionStates";
import { ResultChart } from "@/components/positions/ResultChart";
import { Hint } from "@/components/sigmax/Hint";
import { FEE_NOTES } from "@/lib/copy";
import { Section } from "@/components/sigmax/Section";
import { EmptyState } from "@/components/sigmax/states";
import { finishedHeading, POSITIONS_LIMIT, resultSeries, sharedFeeText, useVaultPositions } from "@/lib/positions";

/**
 * A vault's finished trades (opened on a signal, then fully sold on a signal or by the owner's Exit
 * now, or withdrawn and kept), newest first, with chain-proven entry and exit prices and the
 * realized result, after the pool's fees, under a running-total chart. Public. Open trades are
 * never listed here. The pool-fee line stays visible (with the count when no chart shows); what counts
 * as finished is behind the hint.
 */
export function HistoryCard({ vault }: { vault: string }) {
  const q = useVaultPositions(vault, "closed");
  const count = q.data?.length;
  const series = q.data ? resultSeries(q.data) : null;
  // The chart's caption carries the count; without a chart (fewer than two results) the description does.
  const countLine = count && (series?.points.length ?? 0) < 2 ? `${finishedHeading(count, POSITIONS_LIMIT)}. ` : "";
  return (
    <Section
      id="history"
      title={
        <span className="inline-flex items-center gap-1">
          History
          <Hint label="history">
            Finished trades only, newest first: opened on a signal, then fully sold on a signal or with Exit now, or withdrawn and kept. Prices come from the
            pool&apos;s own fills, on-chain.
          </Hint>
        </span>
      }
      description={count ? `${countLine}${FEE_NOTES.resultsLine(sharedFeeText(q.data ?? []))}` : undefined}
      data-testid="history"
    >
      <PositionsBoundary
        query={q}
        loadingLabel="Loading finished trades…"
        errorTitle="Finished trades could not be loaded"
        unavailable={
          <EmptyState
            title="This vault is not in Sigmax's index"
            description="Only vaults made by Sigmax's vault factory are followed. Its balances and limits are read from the chain directly."
            className="border-dashed p-8"
          />
        }
      >
        {(positions) => (
          <>
            {series && <ResultChart series={series} />}
            <FinishedTradesTable
              positions={positions}
              perspective="vault"
              heading={null}
              label="Finished trades of this vault"
              initial={{ wide: 10, narrow: 5 }}
              empty={<NoFinishedTrades compact />}
              data-testid="vault-history"
            />
          </>
        )}
      </PositionsBoundary>
    </Section>
  );
}
