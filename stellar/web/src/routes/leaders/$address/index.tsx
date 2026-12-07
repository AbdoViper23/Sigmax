import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowRightIcon, SproutIcon } from "lucide-react";
import { Fragment, useCallback } from "react";

import { IndexingState } from "@/components/leaders/IndexingState";
import { FinishedTradesTable } from "@/components/positions/FinishedTradesTable";
import { NoFinishedTrades, PositionsBoundary } from "@/components/positions/PositionStates";
import { ShareActions } from "@/components/leaders/ShareActions";
import { SignalJumpLink, SignalList } from "@/components/leaders/SignalList";
import { TrustPanel } from "@/components/leaders/TrustPanel";
import { VerifiedDomain } from "@/components/leaders/VerifiedDomain";
import { Address } from "@/components/sigmax/Address";
import { AddressAvatar } from "@/components/sigmax/AddressAvatar";
import { Usd } from "@/components/sigmax/Amount";
import { ButtonLink } from "@/components/sigmax/ButtonLink";
import { CopyButton } from "@/components/sigmax/CopyButton";
import { Page, PageHeader } from "@/components/sigmax/PageHeader";
import { EmptyState, ErrorState, LoadingState } from "@/components/sigmax/states";
import { cardClass } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { isAccountAddress } from "@/lib/address";
import { formatDateTime, formatRelative, shortAddress } from "@/lib/format";
import { FEE_NOTES } from "@/lib/copy";
import { isIndexing } from "@/lib/leaders";
import { titled } from "@/lib/meta";
import { POSITIONS_LIMIT, sharedFeeText, splitFinished, useLeaderPositions } from "@/lib/positions";
import { useLeader, useOwnedVaults } from "@/lib/queries";
import type { LeaderDetail } from "@/lib/relay";
import { cn } from "@/lib/utils";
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

/** The counts newer relays add to `GET /leaders/:address` (round 4, decision 5); absent on older ones. */
type LeaderCounts = { finishedTrades?: unknown; endedByFollowers?: unknown };
const countOf = (v: unknown): number | null => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null);

function Record({ leader, copy }: { leader: LeaderDetail; copy: React.ReactNode }) {
  const isNew = leader.signals === 0 && leader.recentSignals.length === 0;
  const closed = useLeaderPositions(leader.address, "closed", { enabled: !isNew });
  // Finished trades are the ones a close signal ended (decision 5): the relay's own count over all
  // of them (not only the 200 listed); an older relay without it: the signal-ended trades listed.
  const relayFinished = countOf((leader as LeaderDetail & LeaderCounts).finishedTrades);
  const finished =
    relayFinished !== null
      ? relayFinished
      : closed.isError || closed.data === null
        ? null
        : closed.data === undefined
          ? undefined
          : splitFinished(closed.data.positions).bySignal.length;
  const listed = new Set(leader.recentSignals.map((s) => s.seq));

  const copyCard = (className?: string) => (
    <div className={cn(cardClass, className)}>
      <h2 className="text-base font-semibold">Copy from a vault you own</h2>
      <p className="mt-1.5 text-sm text-muted-foreground">
        Choose a risk level, deposit, and the enclave copies each new signal into your vault within your limits. Pause or withdraw any time.
      </p>
      <div className="mt-4 [&>a]:w-full">{copy}</div>
    </div>
  );

  // Phones read: stats, the Copy card, finished trades (the only results), the trust card, then the
  // signals. From 1024 px the Copy card and the trust card share the right-hand column. The main
  // column comes first in the page's order, so focus reads the record before the sidebar; the Copy
  // card and the trust card are each placed once per layout (the other copy is display: none), so
  // the reading and focus order match what is seen in both.
  const main = (
    <div className="flex min-w-0 flex-col gap-10 lg:col-start-1 lg:row-start-1">
      {!isNew && copyCard("lg:hidden")}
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
          <FinishedTrades
            closed={closed}
            renderSignal={(seq) =>
              listed.has(seq) ? (
                // At least 24 px wide and tall, so neighbouring signal numbers are easy to hit.
                <SignalJumpLink seq={seq} className="inline-block min-w-6 py-1 text-center">
                  {seq}
                </SignalJumpLink>
              ) : (
                seq
              )
            }
          />
          <TrustPanel id="trust-title-narrow" className="lg:hidden" />
          {leader.recentSignals.length > 0 && <SignalList signals={leader.recentSignals} total={leader.signalsTotal ?? leader.signals} />}
        </>
      )}
    </div>
  );

  // From 1024 px: the right-hand column. On phones a new leader's trust card follows the empty state.
  const aside = (
    <aside className={cn("flex flex-col gap-4 lg:col-start-2 lg:row-start-1", !isNew && "max-lg:hidden")} aria-label="Copying this leader">
      {!isNew && copyCard()}
      <TrustPanel />
    </aside>
  );

  return (
    <div className="flex flex-col gap-10">
      {!isNew && (
        <div>
          <StatRow leader={leader} finished={finished} exact={relayFinished !== null} />
          <p className="mt-3 max-w-[75ch] text-sm text-muted-foreground" data-testid="results-note">
            {finished === 0
              ? "No trade has finished yet. Results appear once a trade is fully sold; trades still open are not listed."
              : `Each finished trade below shows its result, from the pool's own fills on-chain, after the pool's fees. Sigmax computes no average return and no ranking.`}{" "}
            <Link to="/network" className="font-medium text-foreground underline underline-offset-4">
              What the chain proves
            </Link>
          </p>
        </div>
      )}

      <div className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start">
        {main}
        {aside}
      </div>
    </div>
  );
}

/**
 * The leader's counts. `finished`: finished trades from the relay's closed positions (undefined
 * while loading, null when this relay does not serve them: the tile is left out).
 */
function StatRow({ leader, finished, exact }: { leader: LeaderDetail; finished: number | null | undefined; /** The relay's own count (not capped by the list). */ exact: boolean }) {
  const stats: { term: string; value: React.ReactNode }[] = [
    { term: "Signals committed", value: <span className="tabular-nums">{leader.signals}</span> },
    { term: "Vaults following", value: <span className="tabular-nums">{leader.followers}</span> },
    { term: "Funds in following vaults", value: <Usd value={leader.delegatedUsd} /> },
    { term: "Copied trades", value: <span className="tabular-nums">{leader.copiedTrades}</span> },
    ...(finished === null
      ? []
      : [
          {
            term: "Finished trades",
            value:
              finished === undefined ? (
                <Skeleton className="mt-1 h-7 w-10" />
              ) : (
                <span className="tabular-nums" data-testid="finished-count">
                  {!exact && finished >= POSITIONS_LIMIT ? `${POSITIONS_LIMIT}+` : finished}
                </span>
              ),
          },
        ]),
    {
      term: "Last signal",
      value: leader.lastSignalAt ? (
        <time dateTime={leader.lastSignalAt} title={formatDateTime(leader.lastSignalAt)} className="whitespace-nowrap">
          {formatRelative(leader.lastSignalAt).replace(/ minutes? ago$/, " min ago")}
        </time>
      ) : (
        "None indexed"
      ),
    },
  ];
  return (
    <dl className={cn("grid grid-cols-2 gap-px overflow-hidden rounded-xl border bg-border sm:grid-cols-3", stats.length === 6 ? "" : "lg:grid-cols-5")} data-testid="leader-stats">
      {stats.map((s, i) => (
        <div key={s.term} className={stats.length % 2 === 1 && i === stats.length - 1 ? "col-span-2 bg-card p-4 sm:col-span-1 md:p-5" : "bg-card p-4 md:p-5"}>
          <dt className="text-sm text-muted-foreground">{s.term}</dt>
          <dd className="mt-1 text-xl font-semibold tracking-tight md:text-2xl">{s.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * The leader's finished trades only (opened on their signals, then fully sold in follower vaults),
 * with chain-proven entry and exit prices and each trade's result. Open trades are never listed on
 * the public profile; the note says plainly that the swaps themselves are public on-chain.
 */
function FinishedTrades({ closed, renderSignal }: { closed: ReturnType<typeof useLeaderPositions>; renderSignal: (seq: number) => React.ReactNode }) {
  const note = (
    <p className="max-w-[65ch] text-sm text-muted-foreground" data-testid="open-trades-note">
      Open trades are not listed here. Every copied swap is public on Stellar, so a determined viewer can still find them on an explorer.
    </p>
  );
  return (
    <div className="flex min-w-0 flex-col gap-4" data-testid="trade-list">
      <PositionsBoundary
        query={closed}
        loadingLabel="Loading finished trades…"
        errorTitle="Finished trades could not be loaded"
        unavailable={
          <section aria-labelledby="finished-unavailable" className="flex flex-col gap-2">
            <h2 id="finished-unavailable" className="text-xl font-semibold tracking-tight">
              Finished trades
            </h2>
            <p className="text-sm text-muted-foreground">This relay does not list finished trades yet.</p>
          </section>
        }
      >
        {(data) => (
          <FinishedTradesTable
            positions={data.positions}
            perspective="leader"
            initial={{ wide: 10, narrow: 3 }}
            renderSignal={renderSignal}
            description={
              <>
                <p>Trades this leader&apos;s signals opened and later fully sold in follower vaults. Entry and exit prices are averages of the pool&apos;s fills, on-chain; each trade names its signals, listed below.</p>
                {data.positions.some((p) => p.state === "closed") && <p className="mt-1">{FEE_NOTES.resultsLine(sharedFeeText(data.positions))}</p>}
              </>
            }
            empty={<NoFinishedTrades compact description="A trade is listed here once the vaults have fully sold it, with its entry and exit prices and its result." />}
          />
        )}
      </PositionsBoundary>
      {note}
    </div>
  );
}
