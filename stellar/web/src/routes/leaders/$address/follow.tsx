import { createFileRoute } from "@tanstack/react-router";

import { FollowFlow } from "@/components/follow/FollowFlow";
import { Address } from "@/components/sigmax/Address";
import { Page, PageHeader } from "@/components/sigmax/PageHeader";
import { isAccountAddress } from "@/lib/address";
import { shortAddress } from "@/lib/format";
import { titled } from "@/lib/meta";

import { InvalidAddress } from "./-invalid";

export const Route = createFileRoute("/leaders/$address/follow")({
  head: ({ params }) => titled(`Copy ${shortAddress(params.address)}`)(),
  component: FollowPage,
});

function FollowPage() {
  const { address } = Route.useParams();
  if (!isAccountAddress(address)) return <InvalidAddress value={address} />;
  return (
    <Page>
      <PageHeader
        title="Copy this leader"
        description="You create your own vault, choose the limits it trades within, and fund it. Only you can withdraw, pause or change those limits."
      >
        <p className="mt-3 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          Leader <Address value={address} avatar leaderLink explorer={false} />
        </p>
      </PageHeader>
      <FollowFlow key={address} leader={address} />
    </Page>
  );
}
