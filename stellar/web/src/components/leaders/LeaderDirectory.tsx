import { Link } from "@tanstack/react-router";
import { ChevronRightIcon } from "lucide-react";

import { AddressAvatar } from "@/components/sigmax/AddressAvatar";
import { CopyButton } from "@/components/sigmax/CopyButton";
import { Usd } from "@/components/sigmax/Amount";
import { VerifiedDomain } from "@/components/leaders/VerifiedDomain";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDateTime, formatRelative, shortAddress } from "@/lib/format";
import { fundsShare, LEADER_SORTS, type LeaderSort } from "@/lib/leaders";
import type { LeaderSummary } from "@/lib/relay";
import { cn } from "@/lib/utils";

/** What the bar under "Funds following" measures, said once under the list and in each bar's title. */
const BAR_SCALE = "The bar under Funds following compares each leader with the one most funds follow.";

/**
 * The leaders as a table on wide screens and as cards on phones (the same rows, two layouts).
 * Each row and card is one link to the leader's profile (a stretched link: the whole surface
 * opens it); the copy-address button and a verified domain, if any, sit above it. The one visual: a thin bar under "Funds
 * following", each leader's funds against the largest, so the directory reads at a glance
 * without a ranking badge.
 */
export function LeaderDirectory({ leaders, all, sort }: { leaders: LeaderSummary[]; all: LeaderSummary[]; sort: LeaderSort }) {
  const share = fundsShare(all);
  const sortLabel = LEADER_SORTS.find((s) => s.value === sort)!.label.toLowerCase();
  return (
    <div className="flex flex-col gap-2">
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
              <TableHead scope="col" className="w-44 text-right">
                Funds following
              </TableHead>
              <TableHead scope="col" className="text-right">
                Copied trades
              </TableHead>
              <TableHead scope="col" className="text-right">
                Last signal
              </TableHead>
              <TableHead scope="col" className="w-10 pr-4">
                <span className="sr-only">Open</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {leaders.map((l) => (
              <TableRow key={l.address} className="relative cursor-pointer hover:bg-muted/50 has-[a:focus-visible]:bg-muted/50 has-[a:focus-visible]:outline-2 has-[a:focus-visible]:-outline-offset-2 has-[a:focus-visible]:outline-ring" data-testid={`leader-${l.address}`}>
                <TableCell className="py-3 pl-5">
                  <LeaderName address={l.address} />
                </TableCell>
                <TableCell className="text-right tabular-nums">{l.signals}</TableCell>
                <TableCell className="text-right tabular-nums">{l.followers}</TableCell>
                <TableCell>
                  <FundsBar value={l.delegatedUsd} share={share.get(l.address) ?? 0} align="end" />
                </TableCell>
                <TableCell className="text-right tabular-nums">{l.copiedTrades}</TableCell>
                <TableCell className="text-right text-muted-foreground">
                  <LastSignal at={l.lastSignalAt} />
                </TableCell>
                <TableCell className="pr-4 text-muted-foreground">
                  <ChevronRightIcon className="size-4" aria-hidden="true" />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      <ul className="flex flex-col gap-3 md:hidden" aria-label={`Leaders, ${sortLabel} first`}>
        {leaders.map((l) => (
          <li
            key={l.address}
            className="relative rounded-xl border bg-card p-4 transition-colors hover:bg-muted/50 has-[a:focus-visible]:ring-2 has-[a:focus-visible]:ring-ring has-[a:focus-visible]:ring-offset-2 has-[a:focus-visible]:ring-offset-background"
            data-testid={`leader-${l.address}`}
          >
            <div className="flex items-center justify-between gap-3">
              <LeaderName address={l.address} />
              <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            </div>
            <dl className="mt-4 grid grid-cols-3 gap-3 text-sm">
              <Stat term="Signals" value={l.signals} />
              <Stat term="Vaults" value={l.followers} />
              <Stat term="Copied trades" value={l.copiedTrades} />
            </dl>
            <div className="mt-3 flex items-end justify-between gap-3 border-t pt-3 text-sm">
              <div className="min-w-0 flex-1">
                <div className="mb-1 text-muted-foreground">Funds following</div>
                <FundsBar value={l.delegatedUsd} share={share.get(l.address) ?? 0} />
              </div>
              <div className="text-right">
                <div className="mb-1 text-muted-foreground">Last signal</div>
                <LastSignal at={l.lastSignalAt} />
              </div>
            </div>
          </li>
        ))}
      </ul>
      <p className="text-xs text-muted-foreground">{BAR_SCALE}</p>
    </div>
  );
}

/**
 * The avatar, the address as the row's link, the copy button, and below them the verified domain
 * when there is one. The link's `::after` covers the whole row or card (its nearest positioned
 * ancestor), so anywhere on it opens the profile; the copy button and the domain's explanation are
 * lifted above that layer so they still work.
 */
function LeaderName({ address }: { address: string }) {
  return (
    <span className="flex min-w-0 items-center gap-3">
      <AddressAvatar address={address} size={32} />
      <span className="flex min-w-0 flex-col items-start">
        <span className="flex min-w-0 items-center gap-3">
          <Link
            to="/leaders/$address"
            params={{ address }}
            className="rounded-sm font-mono text-sm font-medium underline-offset-4 outline-none after:absolute after:inset-0 after:content-[''] hover:underline focus-visible:underline"
            aria-label={`Leader ${shortAddress(address)}: open profile`}
            translate="no"
            title={address}
            data-testid="leader-link"
          >
            {shortAddress(address)}
          </Link>
          <span className="relative z-10">
            <CopyButton value={address} label={`Copy address of leader ${shortAddress(address)}`} />
          </span>
        </span>
        <VerifiedDomain address={address} compact />
      </span>
    </span>
  );
}

function FundsBar({ value, share, align = "start" }: { value: string; share: number; align?: "start" | "end" }) {
  return (
    <div className={cn("flex flex-col gap-1.5", align === "end" && "items-end")}>
      <Usd value={value} className="font-medium" />
      <div className="h-1 w-full max-w-40 overflow-hidden rounded-full bg-muted" aria-hidden="true" title={BAR_SCALE}>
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
