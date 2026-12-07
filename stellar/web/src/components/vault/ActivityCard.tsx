import { useQuery } from "@tanstack/react-query";
import { HistoryIcon } from "lucide-react";
import { useCallback, useMemo } from "react";

import { Section } from "@/components/sigmax/Section";
import { EmptyState, ErrorState, LoadingState } from "@/components/sigmax/states";
import { tradesHeading, TradeTable } from "@/components/sigmax/TradeTable";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { qk, useVaultActivity } from "@/lib/queries";
import { relay, RelayError } from "@/lib/relay";

/**
 * Every trade this vault copied, newest first, from the relay's index of `SwapAuthorized` events,
 * in the same table the leader profile uses. Signals are named "Signal N" when the leader's recent
 * signals are known (the profile's numbering), otherwise by their commitment.
 */
export function ActivityCard({ vault, leader }: { vault: string; leader: string | null }) {
  const q = useVaultActivity(vault);
  const count = q.data?.length;
  const leaderQ = useQuery({
    queryKey: qk.leader(leader ?? ""),
    queryFn: ({ signal }) => relay.leader(leader!, { signal }),
    enabled: !!leader && !!count,
    staleTime: 30_000,
    retry: 0,
  });
  const seqs = useMemo(() => new Map((leaderQ.data?.recentSignals ?? []).map((s) => [s.commitment, s.seq])), [leaderQ.data]);
  const signalLabel = useCallback((c: string) => (seqs.has(c) ? `Signal ${seqs.get(c)}` : undefined), [seqs]);

  return (
    <Section
      id="activity"
      title="Activity"
      description={count ? "Trades this vault copied, newest first. Amounts are what the pool returned on-chain." : "Trades this vault copied from its leader."}
    >
      <ActivityBody q={q} signalLabel={signalLabel} />
    </Section>
  );
}

function ActivityBody({ q, signalLabel }: { q: ReturnType<typeof useVaultActivity>; signalLabel: (c: string) => string | undefined }) {
  if (q.isPending) return <LoadingState label="Loading copied trades…" rows={4} />;
  if (q.isError) {
    const e = q.error;
    if (e instanceof RelayError && e.status === 503) {
      return (
        <Alert variant="info" role="none">
          <HistoryIcon aria-hidden="true" />
          <AlertTitle>Still reading the chain</AlertTitle>
          <AlertDescription>
            <p>Sigmax&apos;s relay is catching up with recent ledgers. Copied trades appear here in a minute.</p>
            <Button size="sm" variant="outline" onClick={() => void q.refetch()} className="mt-2">
              Check again
            </Button>
          </AlertDescription>
        </Alert>
      );
    }
    if (e instanceof RelayError && e.status === 404) {
      return (
        <EmptyState
          icon={HistoryIcon}
          title="This vault is not in Sigmax's index"
          description="Only vaults made by Sigmax's vault factory are followed. Its balances and limits are read from the chain directly."
        />
      );
    }
    return <ErrorState title="Copied trades could not be loaded" error={e} onRetry={() => void q.refetch()} />;
  }
  const trades = q.data;
  if (trades.length === 0) {
    return (
      <EmptyState
        icon={HistoryIcon}
        title="No copied trades yet"
        description="When your leader publishes a signal that fits your limits, the trade this vault makes appears here with its transaction."
        className="border-dashed"
      />
    );
  }
  return (
    <TradeTable
      trades={trades}
      perspective="vault"
      headingLevel={3}
      heading={tradesHeading(trades.length)}
      initial={{ wide: 10, narrow: 5 }}
      signalLabel={signalLabel}
      data-testid="activity-table"
    />
  );
}
