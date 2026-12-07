import { Link } from "@tanstack/react-router";
import { ChevronRightIcon } from "lucide-react";

import { AddressAvatar } from "@/components/sigmax/AddressAvatar";
import { Hint } from "@/components/sigmax/Hint";
import { CopyButton } from "@/components/sigmax/CopyButton";
import { Usd } from "@/components/sigmax/Amount";
import { VerifiedDomain } from "@/components/leaders/VerifiedDomain";
import { formatDateTime, formatRelative, shortAddress } from "@/lib/format";
import { fundsShare, LEADER_SORTS, type LeaderSort } from "@/lib/leaders";
import type { LeaderSummary } from "@/lib/relay";
import { cn } from "@/lib/utils";

/** What the bar under "Funds following" measures; said once, in the hint on the first card. */
const BAR_SCALE = "The bar compares each leader with the one most funds follow.";

/**
 * The leaders as one grid of cards. Each card is one stretched link to the leader's profile (the
 * whole surface opens it); the copy-address button, a verified domain and the bar's hint sit above
 * it. The one visual: a thin bar under "Funds following", each leader's funds against the largest,
 * so the directory reads at a glance without a ranking badge.
 */
export function LeaderDirectory({ leaders, all, sort }: { leaders: LeaderSummary[]; all: LeaderSummary[]; sort: LeaderSort }) {
  const share = fundsShare(all);
  const sortLabel = LEADER_SORTS.find((s) => s.value === sort)!.label.toLowerCase();
  return (
    <ul className="grid gap-3 md:grid-cols-2 lg:grid-cols-3" aria-label={`Leaders, ${sortLabel} first`}>
      {leaders.map((l, i) => (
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
              <div className="mb-1 flex items-center gap-1 text-muted-foreground">
                Funds following
                {i === 0 && (
                  <span className="relative z-10">
                    <Hint label="the funds bar">{BAR_SCALE}</Hint>
                  </span>
                )}
              </div>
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
