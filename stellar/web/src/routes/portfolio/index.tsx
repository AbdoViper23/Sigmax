import { createFileRoute } from "@tanstack/react-router";
import { RefreshCwIcon, VaultIcon } from "lucide-react";

import { ButtonLink } from "@/components/sigmax/ButtonLink";
import { ConnectWalletState } from "@/components/sigmax/ConnectWalletState";
import { Page, PageHeader } from "@/components/sigmax/PageHeader";
import { EmptyState, ErrorState, LoadingState } from "@/components/sigmax/states";
import { OpenVaultForm } from "@/components/portfolio/OpenVaultForm";
import { PortfolioSummary } from "@/components/portfolio/PortfolioSummary";
import { VaultRow } from "@/components/portfolio/VaultRow";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Spinner } from "@/components/ui/spinner";
import { titled } from "@/lib/meta";
import { useActivities, useMyVaults, useOraclePrices, useVaultChecks, useVaultViews, valueUsd, viewAssets } from "@/lib/portfolio";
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
        description="The vaults you own, what they hold, and the trades they copied. Pause or withdraw at any time: your funds never leave your own vault."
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
  const activities = useActivities(addresses);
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

  const scanButton = (
    <Button variant="ghost" size="sm" onClick={mine.scan} disabled={mine.scanning} data-testid="scan-vaults">
      {mine.scanning ? <Spinner data-icon="inline-start" aria-hidden="true" /> : <RefreshCwIcon data-icon="inline-start" aria-hidden="true" />}
      {mine.scanning ? "Checking every vault…" : "Check on-chain"}
    </Button>
  );

  const footer = (
    <Card className="mt-8">
      <CardContent className="flex flex-col gap-4">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="font-semibold">Missing a vault?</h2>
            <p className="text-sm text-muted-foreground">
              {mine.source === "chain"
                ? "This list was read from the chain, vault by vault."
                : "This list comes from Sigmax's index, which can be a couple of minutes behind. Check on-chain reads every vault's owner directly."}
            </p>
          </div>
          {scanButton}
        </div>
        <OpenVaultForm />
      </CardContent>
    </Card>
  );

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
          icon={VaultIcon}
          headingLevel={2}
          title="You are not copying anyone yet"
          description="Each vault follows one leader within limits you set, and only you can withdraw from it. Find a leader to create your first vault."
          action={<ButtonLink to="/leaders">Find a leader</ButtonLink>}
        />
        {footer}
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
  const tradesNote = activities.some((q) => q.isError) ? "Some vaults' trades could not be read." : undefined;

  return (
    <>
      {relayNotice}
      <PortfolioSummary totalUsd={totalUsd} partial={partial} vaults={mine.vaults.length} copiedTrades={copiedTrades} tradesNote={tradesNote} />
      <section aria-labelledby="my-vaults-title">
        <h2 id="my-vaults-title" className="mb-3 text-xl font-semibold tracking-tight">
          Your vaults
        </h2>
        <ul className="flex flex-col gap-4" data-testid="vault-list">
          {mine.vaults.map((v, i) => (
            <VaultRow key={v.vault} vault={v.vault} leaderHint={v.leader} view={views[i]!} check={checks[i]!} activity={activities[i]!} prices={prices.data} />
          ))}
        </ul>
      </section>
      {footer}
    </>
  );
}
