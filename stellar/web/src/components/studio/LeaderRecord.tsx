import type { UseQueryResult } from "@tanstack/react-query";
import { HourglassIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Usd } from "@/components/sigmax/Amount";
import { ErrorState, LoadingState } from "@/components/sigmax/states";
import { TxLink } from "@/components/sigmax/TxLink";
import { Badge } from "@/components/ui/badge";
import { Spinner } from "@/components/ui/spinner";
import { RESULTS_NOT_SHOWN } from "@/lib/copy";
import { formatDateTime, formatRelative, plural, shortAddress } from "@/lib/format";
import { signalScale } from "@/lib/leaders";
import { RelayError, type LeaderDetail, type LeaderSignal } from "@/lib/relay";
import { entryStatusDetail, type Copies, type EntryStatus, type RecordRow, type RecordView } from "@/lib/studio";
import { SignalRow } from "@/components/leaders/SignalList";

import { FirstSignalSteps } from "./FirstSignalSteps";
import { EntryBadge } from "./PublishForm";

/**
 * The leader's record as the chain shows it, through the relay's index, merged with what this
 * browser saw (`recordView`): four counts, then recent signals with what is proven about each.
 * A count the index has not caught up with says "Updating…" instead of a stale number, so it
 * never contradicts the result shown above it.
 */
export function LeaderRecord({ leader, view }: { leader: UseQueryResult<LeaderDetail>; view: RecordView | null }) {
  if (leader.isPending) return <Shell><LoadingState label="Reading your record…" rows={4} /></Shell>;
  if (leader.isError) {
    if (leader.error instanceof RelayError && leader.error.status === 503) {
      return (
        <Shell>
          <div role="status" className="flex items-start gap-3 rounded-lg border border-dashed p-4 text-sm">
            <HourglassIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <p>
              <span className="font-medium">The relay is still reading the chain.</span>{" "}
              <span className="text-muted-foreground">Your record appears here in a minute or so.</span>
            </p>
          </div>
        </Shell>
      );
    }
    return (
      <Shell>
        <ErrorState title="Your record could not be loaded" error={leader.error} onRetry={() => void leader.refetch()} />
      </Shell>
    );
  }

  const data = leader.data;
  const rows = view?.rows ?? [];
  if (data.signals === 0 && rows.length === 0) return <Shell><FirstSignalSteps /></Shell>;
  const fromChainOnly = rows.some((r) => r.copies?.source === "chain");
  const shown = rows.slice(0, 10);
  const scale = signalScale(shown.flatMap((r) => (r.copies ? [asSignal(r, r.copies)] : [])));

  return (
    <Shell>
      <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border bg-border sm:grid-cols-4" data-testid="leader-stats">
        <Stat label="Signals" updating={view?.signalsUpdating} testId="stat-signals">
          {data.signals.toLocaleString("en-US")}
        </Stat>
        <Stat label="Vaults following">{data.followers.toLocaleString("en-US")}</Stat>
        <Stat label="Funds following">
          <Usd value={data.delegatedUsd} />
        </Stat>
        <Stat label="Copied trades" updating={view?.tradesUpdating} testId="stat-trades">
          {data.copiedTrades.toLocaleString("en-US")}
        </Stat>
      </dl>
      <p className="max-w-[65ch] text-sm text-muted-foreground">
        Funds following is what those vaults hold now, at the Reflector price. {RESULTS_NOT_SHOWN}
      </p>

      <div className="flex flex-col gap-2">
        <h3 className="font-semibold">Recent signals</h3>
        <ol className="flex flex-col divide-y rounded-xl border bg-card" data-testid="recent-signals">
          {shown.map((r) =>
            r.indexed && r.seq !== undefined && r.tx && r.copies ? (
              <SignalRow key={r.commitment} signal={asSignal(r, r.copies)} scale={scale} kind={r.kind} status={r.status && <StatusLine status={r.status} />} />
            ) : (
              <PendingRow key={r.commitment} r={r} />
            ),
          )}
        </ol>
        <p className="max-w-[65ch] text-xs text-muted-foreground">
          {fromChainOnly && "Skipped and failed copies, with each vault's reason, are known only for signals this relay ran itself. "}
          Entry or close, and whether an entry is still open, are known for signals sent from this browser; the chain stores only hashes.
        </p>
      </div>
    </Shell>
  );
}

function Shell({ children }: { children: ReactNode }) {
  return (
    <section aria-labelledby="record-title" className="flex flex-col gap-4" data-testid="leader-record">
      <h2 id="record-title" className="text-xl font-semibold tracking-tight">
        Your record
      </h2>
      {children}
    </section>
  );
}

function Stat({ label, updating, testId, children }: { label: string; updating?: boolean; testId?: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1 bg-card p-4" data-testid={testId} data-updating={updating || undefined}>
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="text-2xl font-semibold tracking-tight tabular-nums">
        {updating ? (
          <span className="inline-flex items-center gap-1.5 text-base font-medium text-muted-foreground">
            <Spinner className="size-3.5" aria-hidden="true" />
            Updating…
          </span>
        ) : (
          children
        )}
      </dd>
    </div>
  );
}

/** The profile's row shape for a record row (same words, same layout on both pages). */
function asSignal(r: RecordRow, copies: Copies): LeaderSignal {
  // A run with no vault result at all (no follower, or the relay could not reach the enclave) proves
  // only that nothing was copied: say it as the chain does, not as "no vault was following".
  const empty = copies.source === "relay" && copies.submitted + (copies.skipped ?? 0) + (copies.failed ?? 0) === 0;
  return {
    commitment: r.commitment,
    seq: r.seq ?? 0,
    committedAt: typeof r.at === "number" ? new Date(r.at).toISOString() : r.at,
    ledger: 0,
    tx: r.tx ?? "",
    vaults: empty ? { submitted: 0, skipped: null, failed: null, source: "chain" } : copies,
  };
}

/** An entry's status under its time: the badge, then where it stands. */
function StatusLine({ status }: { status: EntryStatus }) {
  const detail = entryStatusDetail(status);
  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground" data-testid="entry-status-line" data-entry-state={status.state}>
      <EntryBadge state={status.state} />
      {detail}
    </span>
  );
}

/** A signal sent from this browser that the relay's index has not listed yet: same layout as `SignalRow`. */
function PendingRow({ r }: { r: RecordRow }) {
  const at = typeof r.at === "number" ? new Date(r.at).toISOString() : r.at;
  return (
    <li className="grid gap-x-6 gap-y-2 px-4 py-3.5 sm:grid-cols-[10.5rem_minmax(0,1fr)_auto] sm:items-center sm:px-5" data-testid="signal-row" data-pending="">
      <div>
        <div className="flex items-center gap-2 font-medium">
          New signal
          {r.kind && <Badge variant="outline">{r.kind === "entry" ? "Entry" : "Close"}</Badge>}
        </div>
        <time dateTime={at} title={formatDateTime(at)} className="text-sm text-muted-foreground">
          Committed {formatRelative(at)}
        </time>
        {r.status && (
          <div className="mt-1">
            <StatusLine status={r.status} />
          </div>
        )}
      </div>
      <div className="min-w-0 text-sm text-muted-foreground">
        {r.copies ? <CopiesText copies={r.copies} /> : "Waiting for the relay's index…"}
      </div>
      <dl className="grid grid-cols-[auto_auto] justify-start gap-x-3 gap-y-0.5 text-sm sm:justify-end">
        <dt className="text-muted-foreground">Commitment</dt>
        <dd className="font-mono text-[0.9em]" translate="no" title={r.commitment}>
          {shortAddress(r.commitment, 4)}
        </dd>
        {r.tx && (
          <>
            <dt className="text-muted-foreground">Commit transaction</dt>
            <dd>
              <TxLink hash={r.tx} chars={4} />
            </dd>
          </>
        )}
      </dl>
    </li>
  );
}

function CopiesText({ copies }: { copies: Copies }) {
  const total = copies.submitted + (copies.skipped ?? 0) + (copies.failed ?? 0);
  if (total === 0) return <>No vault copied it</>;
  const parts = [`${copies.submitted} of ${plural(total, "vault")} copied`];
  if (copies.skipped) parts.push(`${copies.skipped} skipped`);
  if (copies.failed) parts.push(`${copies.failed} failed`);
  return <span className="text-foreground">{parts.join(", ")}</span>;
}
