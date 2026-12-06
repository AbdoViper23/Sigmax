import { createFileRoute } from "@tanstack/react-router";
import { VaultIcon } from "lucide-react";

import { ConnectWalletState } from "@/components/sigmax/ConnectWalletState";
import { ButtonLink } from "@/components/sigmax/ButtonLink";
import { Page, PageHeader } from "@/components/sigmax/PageHeader";
import { EmptyState } from "@/components/sigmax/states";
import { Button } from "@/components/ui/button";
import { titled } from "@/lib/meta";
import { useWallet } from "@/lib/wallet/context";

export const Route = createFileRoute("/portfolio/")({
  head: titled("Portfolio"),
  component: PortfolioPage,
});

function PortfolioPage() {
  const wallet = useWallet();
  return (
    <Page>
      <PageHeader title="Portfolio" description="The vaults you own, what they hold, and every trade they copied. You can pause or withdraw at any time." />
      {wallet.address ? (
        <EmptyState
          icon={VaultIcon}
          title="Your vaults will appear here"
          description="Each vault follows one leader within the limits you set. Find a leader to create your first one."
          action={
            <ButtonLink to="/leaders">Find a leader</ButtonLink>
          }
        />
      ) : (
        <ConnectWalletState
          title="Connect your wallet to see your vaults"
          description="Your vaults are found by the account that owns them. Connecting shares only your address."
        />
      )}
    </Page>
  );
}
