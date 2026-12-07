import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowRightIcon, SproutIcon } from "lucide-react";
import { Fragment, useCallback, useMemo } from "react";

import { IndexingState } from "@/components/leaders/IndexingState";
import { ShareActions } from "@/components/leaders/ShareActions";
import { SignalList } from "@/components/leaders/SignalList";
import { TrustPanel } from "@/components/leaders/TrustPanel";
import { VerifiedDomain } from "@/components/leaders/VerifiedDomain";
import { Address } from "@/components/sigmax/Address";
import { AddressAvatar } from "@/components/sigmax/AddressAvatar";
import { Usd } from "@/components/sigmax/Amount";
import { ButtonLink } from "@/components/sigmax/ButtonLink";
import { CopyButton } from "@/components/sigmax/CopyButton";
import { Page, PageHeader } from "@/components/sigmax/PageHeader";
import { NoResultsYet } from "@/components/sigmax/RiskList";
import { EmptyState, ErrorState, LoadingState } from "@/components/sigmax/states";
import { TradeTable } from "@/components/sigmax/TradeTable";
import { cardClass } from "@/components/ui/card";
import { isAccountAddress } from "@/lib/address";
import { formatDateTime, formatRelative, shortAddress } from "@/lib/format";
import { isIndexing } from "@/lib/leaders";
import { titled } from "@/lib/meta";
import { useLeader, useOwnedVaults } from "@/lib/queries";
import type { LeaderDetail } from "@/lib/relay";
import { useWallet } from "@/lib/wallet/context";

import { InvalidAddress } from "./-invalid";

export const Route = createFileRoute("/leaders/$address/")({
  head: ({ params }) => titled(`Leader ${shortAddress(params.address)}`)(),
  component: LeaderProfilePage,
});

function LeaderProfilePage() {
  const { address } = Route.useParams();
  if (!isAccountAddress(address)) return <InvalidAddress value={address} />;
  return <Profile address={address} />;
}

function Profile({ address }: { address: string }) {
  const leader = useLeader(address);
  const refetch = leader.refetch;
  const onReady = useCallback(() => void refetch(), [refetch]);

  const copy = (
    <ButtonLink to="/leaders/$address/follow" params={{ address }} size="lg" className="group" data-testid="copy-leader">
      Copy this leader
      <ArrowRightIcon data-icon="inline-end" aria-hidden="true" className="transition-transform duration-150 group-hover:translate-x-0.5" />
    </ButtonLink>
  );

  return (
    <Page>
      <PageHeader
        media={<AddressAvatar address={address} size={56} className="mt-1" />}
        title={<span translate="no">Leader {shortAddress(address)}</span>}
        actions={
          <>
            <ShareActions address={address} />
            {copy}
          </>
        }
      >
        <Address value={address} chars={8} className="mt-2 text-sm text-muted-foreground" />
        <VerifiedDomain address={address} className="mt-1.5" />
      </PageHeader>

      <Intro address={address} />

      {leader.isPending ? (
        <LoadingState label="Loading this leader's record…" rows={6} />
      ) : leader.isError ? (
        isIndexing(leader.error) ? (
          <IndexingState onReady={onReady} />
        ) : (
          <ErrorState title="This leader's record could not be loaded" error={leader.error} onRetry={() => void refetch()} />
        )
      ) : (
        <Record leader={leader.data} copy={copy} />
      )}
    </Page>
  );
}

/**
 * For a visitor who arrived from a shared link: what Sigmax is, in two lines, and how to know
 * this address really is the person who shared it (decision 3: no self-declared names). Hidden
 * once the connected wallet already has a vault copying this leader.
 */
function Intro({ address }: { address: string }) {
  const { address: owner } = useWallet();
  const owned = useOwnedVaults(owner);
  const following = owned.data?.some((v) => v.leader === address) ?? false;
  if (following || (owner && owned.isPending)) return null;
  return (
    <aside aria-label="About Sigmax" className="mb-8 flex flex-col gap-2 rounded-xl border bg-muted/40 p-4 text-sm md:px-5" data-testid="leader-intro">
      <p className="max-w-[75ch]">
        <span className="font-medium">New to Sigmax?</span> It copies this trader&apos;s sealed signals into a vault only you control. You set the limits,
        and you can pause or withdraw at any time.{" "}
        <Link to="/" hash="path-title" className="font-medium whitespace-nowrap text-foreground underline underline-offset-4">
          How it works
        </Link>
      </p>
      <p className="max-w-[75ch] text-muted-foreground">Check that the leader links this exact address from their own X or Telegram:</p>
      <div className="flex min-w-0 items-start gap-1">
        {/* Groups of 4 to compare by eye; copying the text gives the address without spaces. */}
        <code className="min-w-0 rounded bg-background px-1.5 py-1 font-mono text-xs leading-relaxed text-foreground" translate="no" data-testid="leader-full-address">
          {address.match(/.{1,4}/g)!.map((g, i) => (
            <Fragment key={i}>
              {i > 0 && <wbr />}
              <span className="mr-[0.6ch] last:mr-0">{g}</span>
            </Fragment>
          ))}
        </code>
        <CopyButton value={address} label="Copy the full address" />
      </div>
    </aside>
  );
}

function Record({ leader, copy }: { leader: LeaderDetail; copy: React.ReactNode }) {
  const isNew = leader.signals === 0 && leader.recentSignals.length === 0;
  const seqs = useMemo(() => new Map(leader.recentSignals.map((s) => [s.commitment, s.seq])), [leader.recentSignals]);
  const signalLabel = useCallback((c: string) => (seqs.has(c) ? `Signal ${seqs.get(c)}` : undefined), [seqs]);

  const main = (
    <div className="flex min-w-0 flex-col gap-10 lg:col-start-1 lg:row-start-1">
      {isNew ? (
        <div data-testid="leader-new">
          <EmptyState
            icon={SproutIcon}
            headingLevel={2}
            title="New leader: no signals yet"
            description={
              <>
                {leader.followers > 0
                  ? `This account has not committed a signal on Stellar yet, though ${leader.followers === 1 ? "1 vault already follows" : `${leader.followers} vaults already follow`} it.`
                  : "This account has not committed a signal on Stellar yet."}{" "}
                No track record yet: if you copy it anyway, the Careful preset is a good start. Your vault waits, untouched, until the first signal.
              </>
            }
          />
        </div>
      ) : (
        <>
          {leader.recentSignals.length > 0 && <SignalList signals={leader.recentSignals} total={leader.signalsTotal ?? leader.signals} />}
          <TradeTable
            trades={leader.recentTrades}
            perspective="leader"
            total={leader.copiedTrades}
            initial={{ wide: 10, narrow: 3 }}
            signalLabel={signalLabel}
            description="Each is a swap a follower vault made on one of these signals, filled by the pool on-chain."
            empty={<p className="text-sm text-muted-foreground">No vault has copied a trade from this leader yet.</p>}
            data-testid="trade-list"
          />
        </>
      )}
    </div>
  );

  // The aside comes first in the page's order, so on phones the trust card sits right after the
  // stats (and focus follows what is seen); from 1024 px it moves to the right-hand column.
  const aside = (
    <aside className="flex flex-col gap-4 lg:col-start-2 lg:row-start-1" aria-label="Copying this leader">
      {!isNew && (
        <div className={cardClass}>
          <h2 className="text-base font-semibold">Copy from a vault you own</h2>
          <p className="mt-1.5 text-sm text-muted-foreground">
            Choose a risk level, deposit, and the enclave copies each new signal into your vault within your limits. Pause or withdraw any time.
          </p>
          <div className="mt-4 [&>a]:w-full">{copy}</div>
        </div>
      )}
      <TrustPanel />
    </aside>
  );

  return (
    <div className="flex flex-col gap-10">
      {!isNew && (
        <div>
          <StatRow leader={leader} />
          <NoResultsYet className="mt-3" />
        </div>
      )}

      <div className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start">
        {isNew ? (
          <>
            {main}
            {aside}
          </>
        ) : (
          <>
            {aside}
            {main}
          </>
        )}
      </div>
    </div>
  );
}

function StatRow({ leader }: { leader: LeaderDetail }) {
  const stats: { term: string; value: React.ReactNode }[] = [
    { term: "Signals committed", value: <span className="tabular-nums">{leader.signals}</span> },
    { term: "Vaults following", value: <span className="tabular-nums">{leader.followers}</span> },
    { term: "Funds in following vaults", value: <Usd value={leader.delegatedUsd} /> },
    { term: "Copied trades", value: <span className="tabular-nums">{leader.copiedTrades}</span> },
    {
      term: "Last signal",
      value: leader.lastSignalAt ? (
        <time dateTime={leader.lastSignalAt} title={formatDateTime(leader.lastSignalAt)}>
          {formatRelative(leader.lastSignalAt)}
        </time>
      ) : (
        "None indexed"
      ),
    },
  ];
  return (
    <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border bg-border sm:grid-cols-3 lg:grid-cols-5" data-testid="leader-stats">
      {stats.map((s, i) => (
        <div key={s.term} className={i === stats.length - 1 ? "col-span-2 bg-card p-4 sm:col-span-1 md:p-5" : "bg-card p-4 md:p-5"}>
          <dt className="text-sm text-muted-foreground">{s.term}</dt>
          <dd className="mt-1 text-xl font-semibold tracking-tight md:text-2xl">{s.value}</dd>
        </div>
      ))}
    </dl>
  );
}
