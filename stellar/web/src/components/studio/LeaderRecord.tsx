import { HourglassIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Usd } from "@/components/sigmax/Amount";
import { ErrorState, LoadingState } from "@/components/sigmax/states";
import { TxLink } from "@/components/sigmax/TxLink";
import { formatDateTime, formatRelative, shortAddress } from "@/lib/format";
import { useLeader } from "@/lib/queries";
import { RelayError, type LeaderDetail, type LeaderSignal } from "@/lib/relay";
import type { SentSignal } from "@/lib/studio";

import { FirstSignalSteps } from "./FirstSignalSteps";

/**
 * The leader's record as the chain shows it, through the relay's index: four counts, then recent
 * signals with what each vault did. Signals sent from this browser but not indexed yet are listed
 * too, so a fresh publish shows up at once.
 */
export function LeaderRecord({ address, history }: { address: string; history: SentSignal[] }) {
  const leader = useLeader(address);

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
  const rows = mergeSignals(data, history);
  if (data.signals === 0 && rows.length === 0) return <Shell><FirstSignalSteps /></Shell>;

  return (
    <Shell>
      <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border bg-border sm:grid-cols-4" data-testid="leader-stats">
        <Stat label="Signals">{data.signals.toLocaleString("en-US")}</Stat>
        <Stat label="Vaults following">{data.followers.toLocaleString("en-US")}</Stat>
        <Stat label="Funds following">
          <Usd value={data.delegatedUsd} digits={0} />
        </Stat>
        <Stat label="Copied trades">{data.copiedTrades.toLocaleString("en-US")}</Stat>
      </dl>
      <p className="text-sm text-muted-foreground">
        Funds following is what those vaults hold now, at the Reflector price. Performance is not shown yet: Sigmax shows only what the chain
        proves.
      </p>

      <div className="flex flex-col gap-2">
        <h3 className="font-semibold">Recent signals</h3>
        <ul className="divide-y rounded-xl border bg-card" data-testid="recent-signals">
          {rows.slice(0, 10).map((r) => (
            <li key={r.commitment} className="flex flex-col gap-1.5 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
              <div className="flex min-w-0 flex-col">
                <span className="text-sm font-medium">
                  {r.kind ? (r.kind === "entry" ? "Entry" : "Close") : "Signal"}
                  {r.seq !== undefined && <span className="font-normal text-muted-foreground"> #{r.seq}</span>}{" "}
                  <span className="font-normal text-muted-foreground" title={formatDateTime(r.at)}>
                    {formatRelative(r.at)}
                  </span>
                </span>
                <span className="font-mono text-xs text-muted-foreground" translate="no" title={r.commitment}>
                  {shortAddress(r.commitment, 8)}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
                <Outcome vaults={r.vaults} />
                {r.tx && <TxLink hash={r.tx} label="Commit" />}
              </div>
            </li>
          ))}
        </ul>
        <p className="text-xs text-muted-foreground">Entry or close is known for signals sent from this browser; the chain stores only hashes.</p>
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

function Stat({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1 bg-card p-4">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="text-2xl font-semibold tracking-tight tabular-nums">{children}</dd>
    </div>
  );
}

function Outcome({ vaults }: { vaults: LeaderSignal["vaults"] | null }) {
  if (!vaults) return <span className="text-muted-foreground">Not indexed yet</span>;
  const parts: string[] = [`${vaults.submitted} copied`];
  if (vaults.source === "relay") {
    if (vaults.skipped) parts.push(`${vaults.skipped} skipped`);
    if (vaults.failed) parts.push(`${vaults.failed} failed`);
  }
  return (
    <span className="tabular-nums" title={vaults.source === "chain" ? "Seen on-chain; skips and failures are known only to the relay that ran it." : undefined}>
      {parts.join(", ")}
      {vaults.source === "chain" && <span className="text-muted-foreground"> (skips not known)</span>}
    </span>
  );
}

interface Row {
  commitment: string;
  kind?: "entry" | "close";
  seq?: number;
  at: number | string;
  tx?: string;
  vaults: LeaderSignal["vaults"] | null;
}

function mergeSignals(data: LeaderDetail, history: SentSignal[]): Row[] {
  const kinds = new Map(history.map((h) => [h.commitment, h.kind]));
  const rows: Row[] = data.recentSignals.map((s) => ({
    commitment: s.commitment,
    kind: kinds.get(s.commitment),
    seq: s.seq,
    at: s.committedAt,
    tx: s.tx,
    vaults: s.vaults,
  }));
  const known = new Set(rows.map((r) => r.commitment));
  // Sent from here within the last hour and not indexed yet: most likely still on its way.
  for (const h of history) {
    if (!known.has(h.commitment) && Date.now() - h.at < 3_600_000) rows.push({ commitment: h.commitment, kind: h.kind, at: h.at, tx: h.commitTx, vaults: null });
  }
  const time = (r: Row) => (typeof r.at === "number" ? r.at : Date.parse(r.at));
  return rows.sort((a, b) => time(b) - time(a));
}

