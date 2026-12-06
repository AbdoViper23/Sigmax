import { createFileRoute } from "@tanstack/react-router";
import { ShieldCheckIcon } from "lucide-react";

import { Address } from "@/components/sigmax/Address";
import { ConnectWalletState } from "@/components/sigmax/ConnectWalletState";
import { Page, PageHeader } from "@/components/sigmax/PageHeader";
import { EmptyState } from "@/components/sigmax/states";
import { isAccountAddress } from "@/lib/address";
import { shortAddress } from "@/lib/format";
import { titled } from "@/lib/meta";
import { useWallet } from "@/lib/wallet/context";

import { InvalidAddress } from "./-invalid";

export const Route = createFileRoute("/leaders/$address/follow")({
  head: ({ params }) => titled(`Copy ${shortAddress(params.address)}`)(),
  component: FollowPage,
});

function FollowPage() {
  const { address } = Route.useParams();
  const wallet = useWallet();
  if (!isAccountAddress(address)) return <InvalidAddress value={address} />;
  return (
    <Page narrow>
      <PageHeader
        title="Copy this leader"
        description="You create your own vault, set the limits it trades within, and fund it. Only you can withdraw, pause or change those limits."
      >
        <p className="mt-3 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          Leader <Address value={address} avatar />
        </p>
      </PageHeader>
      {wallet.address ? (
        <EmptyState
          icon={ShieldCheckIcon}
          title="The guided setup is on its way"
          description="You will pick a risk level, see each limit explained in one sentence, review, then create and fund your vault."
        />
      ) : (
        <ConnectWalletState
          title="Connect your wallet to create a vault"
          description="Your vault is owned by your wallet's account. Creating it costs a small Testnet fee and moves no funds."
        />
      )}
    </Page>
  );
}
