import { createFileRoute } from "@tanstack/react-router";
import { LockKeyholeIcon } from "lucide-react";

import { ConnectWalletState } from "@/components/sigmax/ConnectWalletState";
import { Page, PageHeader } from "@/components/sigmax/PageHeader";
import { EmptyState } from "@/components/sigmax/states";
import { titled } from "@/lib/meta";
import { useWallet } from "@/lib/wallet/context";

export const Route = createFileRoute("/studio")({
  head: titled("Studio"),
  component: StudioPage,
});

function StudioPage() {
  const wallet = useWallet();
  return (
    <Page>
      <PageHeader
        title="Studio"
        description="Publish a sealed signal, watch which vaults copied it, and share your link so people can follow you."
      />
      {wallet.address ? (
        <EmptyState
          icon={LockKeyholeIcon}
          title="Signal publishing is on its way"
          description="You will seal a signal in this browser, commit its hash from your wallet, and see each follower vault's result as the enclave copies it."
        />
      ) : (
        <ConnectWalletState
          title="Connect your wallet to publish"
          description="Signals are committed from your account, and your address is your identity as a leader."
        />
      )}
    </Page>
  );
}
