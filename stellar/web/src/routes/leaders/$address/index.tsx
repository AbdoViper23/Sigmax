import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { ArrowRightIcon } from "lucide-react";
import { Fragment, useCallback } from "react";

import { IndexingState } from "@/components/leaders/IndexingState";
import { ShareActions } from "@/components/leaders/ShareActions";
import { SignalJumpLink, SignalList } from "@/components/leaders/SignalList";
import { SignalStrip } from "@/components/leaders/SignalStrip";
import { CostPoints, TrustPoints } from "@/components/leaders/TrustPanel";
import { VerifiedDomain } from "@/components/leaders/VerifiedDomain";
import { FinishedTradesTable } from "@/components/positions/FinishedTradesTable";
import { NoFinishedTrades, PositionsBoundary } from "@/components/positions/PositionStates";
import { ResultChart } from "@/components/positions/ResultChart";
import { Address } from "@/components/sigmax/Address";
import { AddressAvatar } from "@/components/sigmax/AddressAvatar";
import { Usd } from "@/components/sigmax/Amount";
import { ButtonLink } from "@/components/sigmax/ButtonLink";
import { CopyButton } from "@/components/sigmax/CopyButton";
import { Hint } from "@/components/sigmax/Hint";
import { PageAction } from "@/components/sigmax/PageAction";
import { Page, PageHeader } from "@/components/sigmax/PageHeader";
import { EmptyState, ErrorState, LoadingState } from "@/components/sigmax/states";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { isAccountAddress } from "@/lib/address";
import { formatDateTime, formatRelative, shortAddress } from "@/lib/format";
import { FEE_NOTES } from "@/lib/copy";
import { isIndexing, isLeaderTab, type LeaderTab } from "@/lib/leaders";
import { titled } from "@/lib/meta";
import { POSITIONS_LIMIT, resultSeries, sharedFeeText, splitFinished, useLeaderPositions } from "@/lib/positions";
import { useLeader, useOwnedVaults } from "@/lib/queries";
import type { LeaderDetail } from "@/lib/relay";
import { useWallet } from "@/lib/wallet/context";

import { InvalidAddress } from "./-invalid";

/** `tab`: the open tab; the default (finished trades) is left out of the URL. */
export interface ProfileSearch {
  tab?: LeaderTab;
}

export const Route = createFileRoute("/leaders/$address/")({
  head: ({ params }) => titled(`Leader ${shortAddress(params.address)}`)(),
  validateSearch: (s: Record<string, unknown>): ProfileSearch => ({
    tab: isLeaderTab(s.tab) && s.tab !== "trades" ? s.tab : undefined,
  }),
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
            <PageAction>{copy}</PageAction>
          </>
        }
      >
        <div className="mt-2 flex flex-wrap items-center gap-1" data-testid="leader-address">
          <Address value={address} chars={8} className="text-sm text-muted-foreground" />
          <AddressCheck address={address} />
        </div>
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
        <Record leader={leader.data} />
      )}
    </Page>
  );
}

/**
 * For a visitor who arrived from a shared link: what Sigmax is, in one sentence. Hidden once the
 * connected wallet already has a vault copying this leader.
 */
function Intro({ address }: { address: string }) {
  const { address: owner } = useWallet();
  const owned = useOwnedVaults(owner);
  const following = owned.data?.some((v) => v.leader === address) ?? false;
  if (following || (owner && owned.isPending)) return null;
  return (
    <aside aria-label="About Sigmax" className="mb-8 rounded-xl border bg-muted/40 p-4 text-sm md:px-5" data-testid="leader-intro">
      <p className="max-w-[75ch]">
        <span className="font-medium">New to Sigmax?</span> It copies this trader&apos;s sealed signals into a vault only you control.{" "}
        <Link to="/" hash="path-title" className="font-medium whitespace-nowrap text-foreground underline underline-offset-4">
          How it works
        </Link>
      </p>
    </aside>
  );
}

/**
 * How to know this address really is the person who shared it (decision 3: no self-declared
 * names): the full address in groups of 4, to compare by eye with the one the leader posts.
 */
function AddressCheck({ address }: { address: string }) {
  return (
    <Hint label="checking this address">
      <p>Check that the leader links this exact address from their own X or Telegram:</p>
      <div className="flex min-w-0 items-start gap-1">
        {/* Groups of 4 to compare by eye; copying the text gives the address without spaces. */}
        <code className="min-w-0 rounded bg-muted px-1.5 py-1 font-mono text-xs leading-relaxed text-foreground" translate="no" data-testid="leader-full-address">
          {address.match(/.{1,4}/g)!.map((g, i) => (
            <Fragment key={i}>
              {i > 0 && <wbr />}
              <span className="mr-[0.6ch] last:mr-0">{g}</span>
            </Fragment>
          ))}
        </code>
        <CopyButton value={address} label="Copy the full address" />
      </div>
    </Hint>
  );
}

/** The counts newer relays add to `GET /leaders/:address` (round 4, decision 5); absent on older ones. */
type LeaderCounts = { finishedTrades?: unknown; endedByFollowers?: unknown };
const countOf = (v: unknown): number | null => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null);

function Record({ leader }: { leader: LeaderDetail }) {
  const isNew = leader.signals === 0 && leader.recentSignals.length === 0;
  const closed = useLeaderPositions(leader.address, "closed", { enabled: !isNew });
  const { tab = "trades" } = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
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

  // A new leader has no record to tab through: the empty state, then what copying asks you to trust and costs.
  if (isNew)
    return (
      <div className="flex flex-col gap-6">
        <div data-testid="leader-new">
          <EmptyState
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
        <TrustPoints className="max-w-3xl" />
        <CostPoints className="max-w-3xl" />
      </div>
    );

  const onTab = (next: unknown) => {
    if (!isLeaderTab(next)) return;
    void navigate({ search: { tab: next === "trades" ? undefined : next }, replace: true, resetScroll: false });
  };

  return (
    <div className="flex flex-col gap-8">
      <StatRow leader={leader} />
      <Tabs value={tab} onValueChange={onTab} className="gap-6">
        {/* On phones the four tabs scroll sideways inside this strip, never the page. */}
        <div data-scroll-strip className="-mx-4 overflow-x-auto border-b px-4 [scrollbar-width:none] md:-mx-1 md:px-1">
          <TabsList variant="line" aria-label="This leader's record" className="h-11 w-max min-w-full justify-start gap-2 p-0 pb-1 sm:h-11">
            <TabsTrigger value="trades" className="flex-none px-1" data-testid="tab-trades">
              Finished trades
              {typeof finished === "number" && (
                <Badge variant="secondary" className="tabular-nums" data-testid="finished-count">
                  {relayFinished === null && finished >= POSITIONS_LIMIT ? `${POSITIONS_LIMIT}+` : finished}
                </Badge>
              )}
            </TabsTrigger>
            <TabsTrigger value="signals" className="flex-none px-1" data-testid="tab-signals">
              Signals
              <Badge variant="secondary" className="tabular-nums" data-testid="signals-count">
                {leader.signalsTotal ?? leader.signals}
              </Badge>
            </TabsTrigger>
            <TabsTrigger value="trust" className="flex-none px-1" data-testid="tab-trust">
              What you trust
            </TabsTrigger>
            <TabsTrigger value="costs" className="flex-none px-1" data-testid="tab-costs">
              Costs
            </TabsTrigger>
          </TabsList>
        </div>
        <TabsContent value="trades">
          <FinishedTrades
            closed={closed}
            renderSignal={(seq) =>
              listed.has(seq) ? (
                // At least 24 px wide and tall, so neighbouring signal numbers are easy to hit.
                <SignalJumpLink address={leader.address} seq={seq} className="inline-block min-w-6 py-1 text-center">
                  {seq}
                </SignalJumpLink>
              ) : (
                seq
              )
            }
          />
        </TabsContent>
        <TabsContent value="signals" className="flex flex-col gap-6">
          {leader.recentSignals.length > 0 ? (
            <>
              <SignalStrip signals={leader.recentSignals} />
              {/* The tab's badge owns the count. */}
              <SignalList
                signals={leader.recentSignals}
                total={leader.signalsTotal ?? leader.signals}
                heading={leader.recentSignals.length < (leader.signalsTotal ?? leader.signals) ? "Latest signals" : "All signals"}
              />
            </>
          ) : (
            <EmptyState
              title="No signals listed yet"
              description={
                (leader.signalsTotal ?? leader.signals) > 0
                  ? "The index has counted this leader's signals but not listed them yet. Check again in a minute."
                  : "This leader has not published a signal yet."
              }
              className="border-dashed p-8"
            />
          )}
        </TabsContent>
        <TabsContent value="trust">
          <TrustPoints titled={false} className="max-w-3xl" />
        </TabsContent>
        <TabsContent value="costs">
          <CostPoints titled={false} className="max-w-3xl" />
        </TabsContent>
      </Tabs>
    </div>
  );
}

/** The leader's four headline figures; signal and finished-trade counts sit on their tabs. */
function StatRow({ leader }: { leader: LeaderDetail }) {
  const stats: { term: string; value: React.ReactNode }[] = [
    { term: "Vaults following", value: <span className="tabular-nums">{leader.followers}</span> },
    { term: "Funds in following vaults", value: <Usd value={leader.delegatedUsd} /> },
    { term: "Copied trades", value: <span className="tabular-nums">{leader.copiedTrades}</span> },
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
    <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border bg-border md:grid-cols-4" data-testid="leader-stats">
      {stats.map((s) => (
        <div key={s.term} className="bg-card p-4 md:p-5">
          <dt className="text-sm text-muted-foreground">{s.term}</dt>
          <dd className="mt-1 text-xl font-semibold tracking-tight md:text-2xl">{s.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * The leader's finished trades only (opened on their signals, then fully sold in follower vaults):
 * the running total, then each trade with chain-proven entry and exit prices and its result. Open
 * trades are never listed on the public profile; the note says plainly that the swaps themselves
 * are public on-chain.
 */
function FinishedTrades({ closed, renderSignal }: { closed: ReturnType<typeof useLeaderPositions>; renderSignal: (seq: number) => React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-6" data-testid="trade-list">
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
          <>
            <ResultChart series={resultSeries(data.positions)} className="max-w-2xl" />
            <FinishedTradesTable
              positions={data.positions}
              perspective="leader"
              heading="Finished trades"
              initial={{ wide: 10, narrow: 3 }}
              renderSignal={renderSignal}
              hint={
                <Hint label="finished trades">
                  <p>
                    Trades this leader&apos;s signals opened and later fully sold in follower vaults. Entry and exit prices are averages of the pool&apos;s
                    fills; each trade names its signals.
                  </p>
                  {data.positions.some((p) => p.state === "closed") && <p>{FEE_NOTES.resultsLine(sharedFeeText(data.positions))}</p>}
                </Hint>
              }
              empty={<NoFinishedTrades compact description="A trade is listed here once the vaults have fully sold it, with its entry and exit prices and its result." />}
            />
          </>
        )}
      </PositionsBoundary>
      <div className="flex max-w-[65ch] flex-col gap-2 text-sm text-muted-foreground">
        <p data-testid="results-note">
          Each finished trade shows its result from the pool&apos;s own fills on-chain, after the pool&apos;s fees. Sigmax ranks no one.{" "}
          <Link to="/network" className="font-medium text-foreground underline underline-offset-4">
            What the chain proves
          </Link>
        </p>
        <p data-testid="open-trades-note">
          Open trades are not listed here. Every copied swap is public on Stellar, so a determined viewer can still find them on an explorer.
        </p>
      </div>
    </div>
  );
}
