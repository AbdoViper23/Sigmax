import { Link } from "@tanstack/react-router";

import { AddressAvatar } from "@/components/sigmax/AddressAvatar";
import { CopyButton } from "@/components/sigmax/CopyButton";
import { Usd } from "@/components/sigmax/Amount";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDateTime, formatRelative, shortAddress } from "@/lib/format";
import { fundsShare, LEADER_SORTS, type LeaderSort } from "@/lib/leaders";
import type { LeaderSummary } from "@/lib/relay";
import { cn } from "@/lib/utils";

/**
 * The leaders as a table on wide screens and as cards on phones (the same rows, two layouts).
 * The one visual: a thin bar under "Funds following", each leader's funds against the largest,
 * so the directory reads at a glance without a ranking badge.
 */
export function LeaderDirectory({ leaders, all, sort }: { leaders: LeaderSummary[]; all: LeaderSummary[]; sort: LeaderSort }) {
  const share = fundsShare(all);
  const sortLabel = LEADER_SORTS.find((s) => s.value === sort)!.label.toLowerCase();
  return (
    <>
      <div className="hidden overflow-hidden rounded-xl border bg-card md:block">
        <Table>
          <TableCaption className="sr-only">
            {leaders.length} {leaders.length === 1 ? "leader" : "leaders"}, {sortLabel} first
          </TableCaption>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead scope="col" className="pl-5">
                Leader
              </TableHead>
              <TableHead scope="col" className="text-right">
                Signals
              </TableHead>
              <TableHead scope="col" className="text-right">
                Vaults following
              </TableHead>
              <TableHead scope="col" className="w-48">
                Funds following
              </TableHead>
              <TableHead scope="col" className="text-right">
                Copied trades
              </TableHead>
              <TableHead scope="col" className="pr-5 text-right">
                Last signal
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {leaders.map((l) => (
              <TableRow key={l.address} data-testid={`leader-${l.address}`}>
                <TableCell className="py-3 pl-5">
                  <LeaderName address={l.address} />
                </TableCell>
                <TableCell className="text-right tabular-nums">{l.signals}</TableCell>
                <TableCell className="text-right tabular-nums">{l.followers}</TableCell>
                <TableCell>
                  <FundsBar value={l.delegatedUsd} share={share.get(l.address) ?? 0} />
                </TableCell>
                <TableCell className="text-right tabular-nums">{l.copiedTrades}</TableCell>
                <TableCell className="pr-5 text-right text-muted-foreground">
                  <LastSignal at={l.lastSignalAt} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      <ul className="flex flex-col gap-3 md:hidden" aria-label={`Leaders, ${sortLabel} first`}>
        {leaders.map((l) => (
          <li key={l.address} className="rounded-xl border bg-card p-4" data-testid={`leader-${l.address}`}>
            <div className="flex items-center justify-between gap-3">
              <LeaderName address={l.address} />
              <span className="text-sm text-muted-foreground">
                <LastSignal at={l.lastSignalAt} />
              </span>
            </div>
            <dl className="mt-4 grid grid-cols-3 gap-3 text-sm">
              <Stat term="Signals" value={l.signals} />
              <Stat term="Vaults" value={l.followers} />
              <Stat term="Copied trades" value={l.copiedTrades} />
            </dl>
            <div className="mt-3 border-t pt-3 text-sm">
              <div className="mb-1 text-muted-foreground">Funds following</div>
              <FundsBar value={l.delegatedUsd} share={share.get(l.address) ?? 0} />
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}

function LeaderName({ address }: { address: string }) {
  return (
    <span className="flex min-w-0 items-center gap-3">
      <AddressAvatar address={address} size={32} />
      <Link
        to="/leaders/$address"
        params={{ address }}
        className="rounded-sm font-mono text-sm font-medium underline-offset-4 hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
        aria-label={`Leader ${shortAddress(address)}: open profile`}
        translate="no"
        title={address}
      >
        {shortAddress(address)}
      </Link>
      <CopyButton value={address} label={`Copy address of leader ${shortAddress(address)}`} />
    </span>
  );
}

function FundsBar({ value, share }: { value: string; share: number }) {
  return (
    <div className="flex flex-col gap-1.5">
      <Usd value={value} className="font-medium" />
      <div className="h-1 w-full max-w-40 overflow-hidden rounded-full bg-muted" aria-hidden="true">
        <div className={cn("h-full rounded-full bg-primary", share === 0 && "hidden")} style={{ width: `${Math.max(share * 100, 2)}%` }} />
      </div>
    </div>
  );
}

function LastSignal({ at }: { at: string | null }) {
  if (!at) return <span>None yet</span>;
  return (
    <time dateTime={at} title={formatDateTime(at)}>
      {formatRelative(at)}
    </time>
  );
}

function Stat({ term, value }: { term: string; value: number }) {
  return (
    <div>
      <dt className="text-muted-foreground">{term}</dt>
      <dd className="font-medium tabular-nums">{value}</dd>
    </div>
  );
}
