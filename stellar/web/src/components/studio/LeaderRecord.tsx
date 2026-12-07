import type { UseQueryResult } from "@tanstack/react-query";
import { HourglassIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { Usd } from "@/components/sigmax/Amount";
import { Hint } from "@/components/sigmax/Hint";
import { ErrorState, LoadingState } from "@/components/sigmax/states";
import { TxLink } from "@/components/sigmax/TxLink";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { RESULTS_NOT_SHOWN } from "@/lib/copy";
import { formatDateTime, formatRelative, plural, shortAddress } from "@/lib/format";
import { signalScale } from "@/lib/leaders";
import { RelayError, type LeaderDetail, type LeaderSignal } from "@/lib/relay";
import type { SignalNote } from "@/lib/notebook";
import { signalsTotal, type Copies, type RecordRow, type RecordView } from "@/lib/studio";
import { cn } from "@/lib/utils";
import { SignalRow } from "@/components/leaders/SignalList";

import { FirstSignalSteps } from "./FirstSignalSteps";
import { NoteLine } from "./PrivateNotes";

/** Rows shown before "Show all": phones (below 768 px) and wider screens, as on the profile. */
const FIRST = { narrow: 3, wide: 10 } as const;

/** The record's counts are worth showing: read, and the leader has sent something. */
function hasRecord(leader: UseQueryResult<LeaderDetail>, view: RecordView | null): leader is UseQueryResult<LeaderDetail> & { data: LeaderDetail } {
  return leader.isSuccess && !(leader.data.signals === 0 && (view?.rows ?? []).length === 0);
}

/**
 * The leader's record in counts, as the chain shows it through the relay's index, merged with
 * what this browser saw (`recordView`). A count the index has not caught up with says "Updating…"
 * instead of a stale number, so it never contradicts the result shown beside it. Nothing while
 * the record loads, fails, or is empty: `RecentSignals` says so, once.
 */
export function RecordStats({
  leader,
  view,
  finished = null,
  finishedUpdating = false,
  className,
}: {
  leader: UseQueryResult<LeaderDetail>;
  view: RecordView | null;
  /** Finished trades (closed positions, as the public page counts them, "200+" at the relay's page size); null while not known. */
  finished?: string | null;
  /** A close's swaps are not indexed yet: the finished count may be about to change. */
  finishedUpdating?: boolean;
  className?: string;
}) {
  if (!hasRecord(leader, view)) return null;
  const data = leader.data;
  return (
    <section aria-labelledby="record-title" className={cn("flex min-w-0 flex-col gap-3", className)} data-testid="record-stats">
      <div className="flex items-center gap-1">
        <h2 id="record-title" className="text-xl font-semibold tracking-tight">
          Your record
        </h2>
        <Hint label="your record">
          <p>
            Funds following is what those vaults hold now, at the Reflector price. {RESULTS_NOT_SHOWN}
          </p>
        </Hint>
      </div>
      <dl className={cn("grid grid-cols-2 gap-px overflow-hidden rounded-xl border bg-border", finished !== null ? "sm:grid-cols-5" : "sm:grid-cols-4")} data-testid="leader-stats">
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
        {finished !== null && (
          <Stat label="Finished trades" updating={finishedUpdating} testId="stat-finished" className="max-sm:col-span-2">
            {finished}
          </Stat>
        )}
      </dl>
    </section>
  );
}

/**
 * The leader's recent signals with what is proven about each, and the notebook's bar above them.
 * Also where the record's states are said: loading, the relay still reading the chain, an error,
 * or the first-signal steps. The list shows 3 rows on phones and 10 on wider screens until "Show
 * all", and says "Latest N of M" whenever the relay lists fewer than all.
 */
export function RecentSignals({
  leader,
  view,
  notes,
  notebook,
  className,
}: {
  leader: UseQueryResult<LeaderDetail>;
  view: RecordView | null;
  /** The leader's private signal details by commitment, shown under each signal (studio only). */
  notes?: ReadonlyMap<string, SignalNote>;
  /** Where those details stand, above the list (the notebook's state and its unlock button). */
  notebook?: ReactNode;
  className?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  if (leader.isPending) return <RecordShell className={className}><LoadingState label="Reading your record…" rows={4} /></RecordShell>;
  if (leader.isError) {
    if (leader.error instanceof RelayError && leader.error.status === 503) {
      return (
        <RecordShell className={className}>
          <div role="status" className="flex items-start gap-3 rounded-lg border border-dashed p-4 text-sm">
            <HourglassIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <p>
              <span className="font-medium">The relay is still reading the chain.</span>{" "}
              <span className="text-muted-foreground">Your record appears here in a minute or so.</span>
            </p>
          </div>
        </RecordShell>
      );
    }
    return (
      <RecordShell className={className}>
        <ErrorState title="Your record could not be loaded" error={leader.error} onRetry={() => void leader.refetch()} />
      </RecordShell>
    );
  }

  const data = leader.data;
  const rows = view?.rows ?? [];
  if (!hasRecord(leader, view)) return <RecordShell className={className}><FirstSignalSteps /></RecordShell>;
  const fromChainOnly = rows.some((r) => r.copies?.source === "chain");
  const scale = signalScale(rows.flatMap((r) => (r.copies ? [asSignal(r, r.copies)] : [])));
  // Rows include signals sent from here that the index has not counted yet.
  const total = Math.max(signalsTotal(data), rows.length);
  const partial = rows.length < total;
  const hiddenNarrow = Math.max(0, rows.length - FIRST.narrow);
  const hiddenWide = Math.max(0, rows.length - FIRST.wide);
  const more = (hidden: number) => (partial ? `Show ${hidden} more` : `Show all ${plural(total, "signal")}`);

  return (
    <section aria-labelledby="recent-signals-title" className={cn("flex min-w-0 flex-col gap-3", className)} data-testid="leader-record">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h2 className="text-xl font-semibold tracking-tight" id="recent-signals-title">
          Recent signals
        </h2>
        {partial && (
          <p className="text-sm text-muted-foreground tabular-nums" data-testid="signals-window">
            Latest {rows.length.toLocaleString("en-US")} of {total.toLocaleString("en-US")}
          </p>
        )}
      </div>
      {notebook}
      <ol className="flex flex-col divide-y rounded-xl border bg-card" aria-labelledby="recent-signals-title" data-testid="recent-signals">
        {rows.map((r, i) => {
          const hide = cn(!expanded && i >= FIRST.narrow && "max-md:hidden", !expanded && i >= FIRST.wide && "md:hidden");
          const note = notes?.get(r.commitment);
          return r.indexed && r.seq !== undefined && r.tx && r.copies ? (
            <SignalRow
              key={r.commitment}
              signal={asSignal(r, r.copies)}
              scale={scale}
              kind={r.kind ?? note?.kind}
              status={note ? <NoteLine note={note} /> : undefined}
              className={hide}
            />
          ) : (
            <PendingRow key={r.commitment} r={r} note={note} className={hide} />
          );
        })}
      </ol>
      {(hiddenNarrow > 0 || hiddenWide > 0) && (
        <Button
          variant="outline"
          className={cn("self-start", hiddenWide === 0 && "md:hidden")}
          onClick={() => setExpanded((e) => !e)}
          aria-expanded={expanded}
          data-testid="record-more"
        >
          {expanded ? (
            "Show fewer"
          ) : (
            <>
              <span className="md:hidden">{more(hiddenNarrow)}</span>
              <span className="max-md:hidden">{more(hiddenWide)}</span>
            </>
          )}
        </Button>
      )}
      <p className="max-w-[65ch] text-xs text-muted-foreground">
        {fromChainOnly && "Skipped and failed copies, with each vault's reason, are known only for signals Sigmax copied since its index began. "}
        Entry or close, and each signal&apos;s details, are known from this browser and your private notebook; the chain stores only hashes.
      </p>
    </section>
  );
}

/** The record's states before there are signals to list (loading, waiting for the relay, an error, the first-signal steps). */
function RecordShell({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <section aria-labelledby="record-title" className={cn("flex min-w-0 flex-col gap-4", className)} data-testid="leader-record">
      <h2 id="record-title" className="text-xl font-semibold tracking-tight">
        Your record
      </h2>
      {children}
    </section>
  );
}

function Stat({ label, updating, testId, className, children }: { label: string; updating?: boolean; testId?: string; className?: string; children: ReactNode }) {
  return (
    <div className={cn("flex flex-col justify-between gap-1 bg-card p-4", className)} data-testid={testId} data-updating={updating || undefined}>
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
    ...(r.reasons ? { reasons: r.reasons } : {}),
  };
}

/** A signal sent from this browser that the relay's index has not listed yet: same layout as `SignalRow`. */
function PendingRow({ r, note, className }: { r: RecordRow; note?: SignalNote; className?: string }) {
  const at = typeof r.at === "number" ? new Date(r.at).toISOString() : r.at;
  return (
    <li className={cn("grid gap-x-6 gap-y-2 px-4 py-3.5 sm:grid-cols-[12.5rem_minmax(0,1fr)_auto] sm:items-center sm:px-5", className)} data-testid="signal-row" data-pending="">
      <div>
        <div className="flex items-center gap-2 font-medium">
          New signal
          {(r.kind ?? note?.kind) && <Badge variant="outline">{(r.kind ?? note?.kind) === "entry" ? "Entry" : "Close"}</Badge>}
        </div>
        <time dateTime={at} title={formatDateTime(at)} className="block text-sm whitespace-nowrap text-muted-foreground">
          Committed {formatRelative(at)}
        </time>
        {note && <NoteLine note={note} className="mt-1" />}
      </div>
      <div className="min-w-0 text-sm text-muted-foreground">
        {r.copies ? <CopiesText copies={r.copies} heldNone={r.reasons?.no_balance ?? 0} /> : "Waiting for the relay's index…"}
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

/** "1 of 2 vaults copied, 1 skipped"; a close's vaults that held none of the asset are said apart ("1 held none"), not as skips. */
function CopiesText({ copies, heldNone = 0 }: { copies: Copies; heldNone?: number }) {
  const total = copies.submitted + (copies.skipped ?? 0) + (copies.failed ?? 0);
  if (total === 0) return <>No vault copied it</>;
  const none = Math.min(heldNone, copies.skipped ?? 0);
  const parts = [none ? `Sold in ${copies.submitted} of ${plural(total, "vault")}` : `${copies.submitted} of ${plural(total, "vault")} copied`];
  if (none) parts.push(`${none} held none`);
  if ((copies.skipped ?? 0) - none > 0) parts.push(`${(copies.skipped ?? 0) - none} skipped`);
  if (copies.failed) parts.push(`${copies.failed} failed`);
  return <span className="text-foreground">{parts.join(", ")}</span>;
}
