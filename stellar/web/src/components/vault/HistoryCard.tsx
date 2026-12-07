import { HistoryIcon } from "lucide-react";

import { FinishedTradesTable } from "@/components/positions/FinishedTradesTable";
import { NoFinishedTrades, PositionsBoundary } from "@/components/positions/PositionStates";
import { Section } from "@/components/sigmax/Section";
import { EmptyState } from "@/components/sigmax/states";
import { finishedHeading, POSITIONS_LIMIT, useVaultPositions } from "@/lib/positions";

/**
 * A vault's finished trades (opened on a signal, then fully sold, or withdrawn by its owner),
 * newest first, with chain-proven entry and exit prices and the realized result. Open trades are
 * never listed here.
 */
export function HistoryCard({ vault }: { vault: string }) {
  const q = useVaultPositions(vault, "closed");
  const count = q.data?.length;
  return (
    <Section
      id="history"
      title="History"
      description={`${count ? `${finishedHeading(count, POSITIONS_LIMIT)}, newest first. ` : ""}Finished trades only: opened on a signal, then fully sold, or withdrawn by the owner. Prices come from the pool's own fills, on-chain.`}
      data-testid="history"
    >
      <PositionsBoundary
        query={q}
        loadingLabel="Loading finished trades…"
        errorTitle="Finished trades could not be loaded"
        unavailable={
          <EmptyState
            icon={HistoryIcon}
            title="This vault is not in Sigmax's index"
            description="Only vaults made by Sigmax's vault factory are followed. Its balances and limits are read from the chain directly."
            className="border-dashed p-8"
          />
        }
      >
        {(positions) => (
          <FinishedTradesTable
            positions={positions}
            perspective="vault"
            heading={null}
            label="Finished trades of this vault"
            initial={{ wide: 10, narrow: 5 }}
            empty={<NoFinishedTrades />}
            data-testid="vault-history"
          />
        )}
      </PositionsBoundary>
    </Section>
  );
}
