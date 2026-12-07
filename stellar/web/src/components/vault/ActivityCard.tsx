import { useQuery } from "@tanstack/react-query";
import { CircleAlertIcon, CircleSlashIcon, HistoryIcon } from "lucide-react";
import { useCallback, useMemo, useState } from "react";

import { Section } from "@/components/sigmax/Section";
import { EmptyState, ErrorState, LoadingState } from "@/components/sigmax/states";
import { tradesHeading, TradeTable } from "@/components/sigmax/TradeTable";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { formatDateTime, formatRelative, plural } from "@/lib/format";
import { missedOutcomes, outcomeSentence, useVaultOutcomes, type VaultOutcome } from "@/lib/portfolio";
import { qk, useVaultActivity } from "@/lib/queries";
import { relay, RelayError } from "@/lib/relay";
import { cn } from "@/lib/utils";

/**
 * Every trade this vault copied, newest first, from the relay's index of `SwapAuthorized` events,
 * in the same table the leader profile uses; then the signals it did not copy, each with its reason
 * (`GET /vaults/:vault/outcomes`, kept for the signals Sigmax's relay ran itself). A relay without
 * that route shows trades only. Trades carry their signal's number; for an older relay that sends
 * none, the leader's recent signals name them, else their commitment does.
 */
export function ActivityCard({ vault, leader }: { vault: string; leader: string | null }) {
  const q = useVaultActivity(vault);
  const outcomes = useVaultOutcomes(vault);
  const missed = missedOutcomes(outcomes.data);
  const count = q.data?.length;
  const unnumbered = !!q.data?.some((t) => t.signalSeq === undefined || t.signalSeq === null);
  const leaderQ = useQuery({
    queryKey: qk.leader(leader ?? ""),
    queryFn: ({ signal }) => relay.leader(leader!, { signal }),
    enabled: !!leader && unnumbered,
    staleTime: 30_000,
    retry: 0,
  });
  const seqs = useMemo(() => new Map((leaderQ.data?.recentSignals ?? []).map((s) => [s.commitment, s.seq])), [leaderQ.data]);
  const signalLabel = useCallback((c: string) => (seqs.has(c) ? `Signal ${seqs.get(c)}` : undefined), [seqs]);

  const description = count
    ? `Trades this vault copied, newest first. Amounts are what the pool returned on-chain.${missed.length ? " Below them, the signals it did not copy and why." : ""}`
    : "Trades this vault copied from its leader, and the signals it did not copy.";

  return (
    <Section id="activity" title="Activity" description={description}>
      <ActivityBody q={q} signalLabel={signalLabel} missed={missed} />
      {missed.length > 0 && <MissedList outcomes={missed} afterTrades={!!count} />}
    </Section>
  );
}

function ActivityBody({
  q,
  signalLabel,
  missed,
}: {
  q: ReturnType<typeof useVaultActivity>;
  signalLabel: (c: string) => string | undefined;
  missed: VaultOutcome[];
}) {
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
    // Skips below explain themselves; the empty state is for a vault with nothing to show at all.
    if (missed.length > 0) return <p className="text-sm text-muted-foreground">No copied trades yet.</p>;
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

const MISSED_SHOWN = 5;

/** Signals this vault skipped or failed, newest first, each with the reason the relay recorded. */
function MissedList({ outcomes, afterTrades }: { outcomes: VaultOutcome[]; afterTrades: boolean }) {
  const [all, setAll] = useState(false);
  const shown = all ? outcomes : outcomes.slice(0, MISSED_SHOWN);
  const skipped = outcomes.filter((o) => o.status === "skipped").length;
  const failed = outcomes.length - skipped;
  const counts = [skipped && `${skipped} skipped`, failed && `${failed} failed`].filter(Boolean).join(", ");
  return (
    <div className={cn("flex flex-col gap-3", afterTrades && "border-t pt-5")} data-testid="activity-missed">
      <div>
        <h3 className="text-sm font-semibold">Signals not copied ({counts})</h3>
        <p className="mt-0.5 text-xs text-muted-foreground">
          Recorded for the signals Sigmax&apos;s relay ran. A skip caused by this vault&apos;s own limits is the vault doing its job.
        </p>
      </div>
      <ul className="flex flex-col divide-y rounded-lg border">
        {shown.map((o) => (
          <li key={o.signal} className="flex items-start gap-3 px-3 py-2.5 text-sm" data-testid="missed-outcome" data-status={o.status} data-reason={o.reason ?? undefined}>
            {o.status === "failed" ? (
              <CircleAlertIcon className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden="true" />
            ) : (
              <CircleSlashIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            )}
            <span className="min-w-0 flex-1">{outcomeSentence(o)}</span>
            <time dateTime={o.at} title={formatDateTime(o.at)} className="shrink-0 text-xs whitespace-nowrap text-muted-foreground">
              {formatRelative(o.at)}
            </time>
          </li>
        ))}
      </ul>
      {outcomes.length > MISSED_SHOWN && (
        <Button variant="ghost" size="sm" className="-ml-2.5 self-start" onClick={() => setAll((a) => !a)} aria-expanded={all}>
          {all ? "Show fewer" : `Show ${plural(outcomes.length - MISSED_SHOWN, "more signal", "more signals")}`}
        </Button>
      )}
    </div>
  );
}
