import { createFileRoute } from "@tanstack/react-router";
import { ArrowRightIcon, SproutIcon } from "lucide-react";
import { useCallback } from "react";

import { IndexingState } from "@/components/leaders/IndexingState";
import { ShareActions } from "@/components/leaders/ShareActions";
import { SignalList } from "@/components/leaders/SignalList";
import { TradeList } from "@/components/leaders/TradeList";
import { TrustPanel } from "@/components/leaders/TrustPanel";
import { Address } from "@/components/sigmax/Address";
import { AddressAvatar } from "@/components/sigmax/AddressAvatar";
import { Usd } from "@/components/sigmax/Amount";
import { ButtonLink } from "@/components/sigmax/ButtonLink";
import { Page, PageHeader } from "@/components/sigmax/PageHeader";
import { EmptyState, ErrorState, LoadingState } from "@/components/sigmax/states";
import { isAccountAddress } from "@/lib/address";
import { formatDateTime, formatRelative, shortAddress } from "@/lib/format";
import { isIndexing } from "@/lib/leaders";
import { titled } from "@/lib/meta";
import { useLeader } from "@/lib/queries";
import type { LeaderDetail } from "@/lib/relay";

import { InvalidAddress } from "./-invalid";
import { NoResultsYet } from "@/components/sigmax/RiskList";
import { cardClass } from "@/components/ui/card";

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
      </PageHeader>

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

function Record({ leader, copy }: { leader: LeaderDetail; copy: React.ReactNode }) {
  const isNew = leader.signals === 0 && leader.recentSignals.length === 0;
  return (
    <div className="flex flex-col gap-10">
      {!isNew && (
        <div>
          <StatRow leader={leader} />
          <NoResultsYet className="mt-3" />
        </div>
      )}

      <div className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="flex min-w-0 flex-col gap-10">
          {isNew ? (
            <div data-testid="leader-new">
              <EmptyState
                icon={SproutIcon}
                headingLevel={2}
                title="New leader: no signals yet"
                description={
                  leader.followers > 0
                    ? `This account has not committed a signal on Stellar yet, and ${leader.followers === 1 ? "1 vault already follows" : `${leader.followers} vaults already follow`} it. A vault that copies it waits, untouched, until the first signal.`
                    : "This account has not committed a signal on Stellar yet. You can copy it now: your vault waits, untouched, until the first signal, and every signal will show here with the trades it caused."
                }
                action={copy}
              />
            </div>
          ) : (
            <>
              {leader.recentSignals.length > 0 && <SignalList signals={leader.recentSignals} />}
              {leader.recentTrades.length > 0 ? (
                <TradeList trades={leader.recentTrades} />
              ) : (
                <p className="text-sm text-muted-foreground">No vault has copied a trade from this leader yet.</p>
              )}
            </>
          )}
        </div>
        <aside className="flex flex-col gap-4" aria-label="Copying this leader">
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
