import { createFileRoute } from "@tanstack/react-router";
import { ChevronDownIcon, LockIcon, RefreshCwIcon } from "lucide-react";
import { useState } from "react";

import { ButtonLink } from "@/components/sigmax/ButtonLink";
import { ConnectWalletState } from "@/components/sigmax/ConnectWalletState";
import { Hint } from "@/components/sigmax/Hint";
import { Page, PageHeader } from "@/components/sigmax/PageHeader";
import { EmptyState, ErrorState, LoadingState } from "@/components/sigmax/states";
import { OpenVaultForm } from "@/components/portfolio/OpenVaultForm";
import { PortfolioSummary } from "@/components/portfolio/PortfolioSummary";
import { VaultRow } from "@/components/portfolio/VaultRow";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Spinner } from "@/components/ui/spinner";
import { NoMessageSigning, useCanSignMessages } from "@/components/wallet/MessageSigning";
import { titled } from "@/lib/meta";
import { useVaultsOpenPositions } from "@/lib/positions";
import { combinedNetDeposited, useActivities, useMyVaults, useOraclePrices, useVaultChecks, useVaultSummaries, useVaultViews, valueUsd, viewAssets } from "@/lib/portfolio";
import { useSession, type Session } from "@/lib/session";
import { cn } from "@/lib/utils";
import { useWallet } from "@/lib/wallet/context";

export const Route = createFileRoute("/portfolio/")({
  head: titled("Portfolio"),
  component: PortfolioPage,
});

function PortfolioPage() {
  const wallet = useWallet();
  return (
    <Page>
      <PageHeader
        title="Portfolio"
        description={
          <>
            The vaults you own, what they hold, and the trades they copied.{" "}
            <span className="inline-flex align-middle">
              <Hint label="your vaults">Pause or withdraw at any time: your funds never leave your own vault.</Hint>
            </span>
          </>
        }
        actions={
          wallet.address && (
            <ButtonLink to="/leaders" variant="outline">
              Find a leader
            </ButtonLink>
          )
        }
      />
      {wallet.address ? (
        <MyVaults owner={wallet.address} />
      ) : (
        <div className="flex flex-col gap-6">
          <ConnectWalletState
            title="Connect your wallet to see your vaults"
            description="Your vaults are found by the account that owns them. Connecting shares only your address."
          />
          <Card>
            <CardContent>
              <OpenVaultForm />
            </CardContent>
          </Card>
        </div>
      )}
    </Page>
  );
}

function MyVaults({ owner }: { owner: string }) {
  const mine = useMyVaults(owner);
  const addresses = mine.vaults.map((v) => v.vault);
  const views = useVaultViews(addresses);
  const checks = useVaultChecks(views.map((q) => q.data));
  // The owner's private view (open trades and their copies): one signature for every vault of this account.
  const session = useSession(owner);
  const unlocked = session.status === "unlocked";
  const activities = useActivities(addresses, session);
  const summaries = useVaultSummaries(addresses);
  const openPositions = useVaultsOpenPositions(addresses, session);
  const prices = useOraclePrices();

  if (mine.isPending) {
    return (
      <Card>
        <CardContent>
          <LoadingState label={mine.relayDown ? "The relay is unavailable: reading your vaults from the chain…" : "Finding your vaults…"} rows={4} />
        </CardContent>
      </Card>
    );
  }
  if (mine.error) return <ErrorState title="Your vaults could not be found" error={mine.error} onRetry={mine.refetch} />;

  const relayNotice = mine.relayDown && (
    <Alert variant="info" role="none" className="mb-6">
      <RefreshCwIcon aria-hidden="true" />
      <AlertTitle>{mine.indexing ? "Sigmax's index is still reading the chain" : "Sigmax's relay is unavailable"}</AlertTitle>
      <AlertDescription>Your vaults were read from the chain directly. Copied trades appear once the relay answers again.</AlertDescription>
    </Alert>
  );

  if (mine.vaults.length === 0) {
    return (
      <>
        {relayNotice}
        <EmptyState
          headingLevel={2}
          title="You are not copying anyone yet"
          description="Each vault follows one leader within limits you set, and only you can withdraw from it. Find a leader to create your first vault."
          action={<ButtonLink to="/leaders">Find a leader</ButtonLink>}
        />
        <MissingVault mine={mine} />
      </>
    );
  }

  // Totals: every vault and the price must be known, or the figure says it is partial.
  const loaded = views.every((q) => q.data);
  const valued = prices.data ? views.flatMap((q) => (q.data ? [valueUsd(q.data.balances, viewAssets(q.data), prices.data)] : [])) : null;
  const totalUsd = valued && (loaded || views.some((q) => q.isError)) ? valued.reduce((a, v) => a + v.usd, 0n) : prices.isError ? 0n : null;
  const partial = prices.isError || views.some((q) => q.isError) || !!valued?.some((v) => v.unpriced.length > 0);
  const tradesKnown = activities.every((q) => q.data || q.isError);
  const copiedTrades = tradesKnown ? activities.reduce((a, q) => a + (q.data?.length ?? 0), 0) : null;
  const tradesNote = activities.some((q) => q.isError)
    ? "Some vaults' trades could not be read."
    : unlocked
      ? undefined
      : "Counts the copies of finished trades only. Show your open trades to count them all.";
  // Every vault's net, in the assets deposited, once each vault and its summary are read.
  const net = loaded
    ? combinedNetDeposited(views.map((q, i) => ({ summary: summaries[i]?.data, assets: viewAssets(q.data!), funding: q.data!.state?.policy.fundingAsset })))
    : null;

  return (
    <>
      {relayNotice}
      <PortfolioSummary
        totalUsd={totalUsd}
        partial={partial}
        vaults={mine.vaults.length}
        copiedTrades={copiedTrades}
        tradesNote={tradesNote}
        net={net}
      />
      <PrivateView session={session} />
      <section aria-labelledby="my-vaults-title">
        <h2 id="my-vaults-title" className="mb-3 text-xl font-semibold tracking-tight">
          Your vaults
        </h2>
        <ul className="flex flex-col gap-4" data-testid="vault-list">
          {mine.vaults.map((v, i) => (
            <VaultRow
              key={v.vault}
              vault={v.vault}
              leaderHint={v.leader}
              netReported={typeof v.netDepositedUsd === "string"}
              summary={summaries[i]!}
              view={views[i]!}
              check={checks[i]!}
              activity={activities[i]!}
              privateView={unlocked}
              openPositions={unlocked ? openPositions[i]?.data : undefined}
              prices={prices.data}
            />
          ))}
        </ul>
      </section>
      <MissingVault mine={mine} />
    </>
  );
}

/**
 * Open trades are the owner's alone: one signature (no funds move) shows them for every vault of
 * this account, in this tab. Without it, the rows count finished trades only, and say so.
 */
function PrivateView({ session }: { session: Session }) {
  const canSign = useCanSignMessages();
  if (session.status === "unlocked") {
    return (
      <div className="-mt-4 mb-6 flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground" data-testid="portfolio-private-on">
        <span>Your open trades are shown. Only you see them.</span>
        <Button variant="ghost" size="sm" className="-ml-2 h-7 text-xs" onClick={session.end}>
          <LockIcon data-icon="inline-start" aria-hidden="true" />
          Hide again
        </Button>
      </div>
    );
  }
  const busy = session.status === "unlocking";
  if (!canSign) return <NoMessageSigning what="your open trades" className="-mt-4 mb-6" />;
  return (
    <div className="-mt-4 mb-6 flex flex-col items-start gap-2 rounded-xl border bg-muted/40 p-4 text-sm sm:flex-row sm:items-center sm:justify-between" data-testid="portfolio-private-off">
      <p className="max-w-[65ch] text-muted-foreground">
        Open trades are shown only to you. Your wallet signs one message to prove it owns these vaults; it moves no funds.
      </p>
      <Button variant="outline" size="sm" onClick={() => void session.start()} disabled={busy} data-testid="unlock-open-trades">
        {busy ? <Spinner data-icon="inline-start" aria-hidden="true" /> : <LockIcon data-icon="inline-start" aria-hidden="true" />}
        {busy ? "Waiting for your wallet…" : "Show my open trades"}
      </Button>
      {session.error && (
        <p role="alert" className="text-sm text-danger">
          {session.error}
        </p>
      )}
    </div>
  );
}

/** A folded "Missing a vault?": check every vault's owner on-chain, or open one by address. */
function MissingVault({ mine }: { mine: ReturnType<typeof useMyVaults> }) {
  const [open, setOpen] = useState(false);
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="mt-8">
      <CollapsibleTrigger render={<Button variant="ghost" size="sm" className="-ml-2.5" data-testid="missing-vault-toggle" />}>
        Missing a vault?
        <ChevronDownIcon data-icon="inline-end" aria-hidden="true" className={cn("transition-transform", open && "rotate-180")} />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <Card className="mt-3">
          <CardContent className="flex flex-col gap-4">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <p className="max-w-[65ch] text-sm text-muted-foreground">
                {mine.source === "chain"
                  ? "This list was read from the chain, vault by vault."
                  : "This list comes from Sigmax's index, which can be a couple of minutes behind. Check on-chain reads every vault's owner directly."}
              </p>
              <Button variant="outline" size="sm" onClick={mine.scan} disabled={mine.scanning} data-testid="scan-vaults">
                {mine.scanning ? <Spinner data-icon="inline-start" aria-hidden="true" /> : <RefreshCwIcon data-icon="inline-start" aria-hidden="true" />}
                {mine.scanning ? "Checking every vault…" : "Check on-chain"}
              </Button>
            </div>
            <OpenVaultForm />
          </CardContent>
        </Card>
      </CollapsibleContent>
    </Collapsible>
  );
}
