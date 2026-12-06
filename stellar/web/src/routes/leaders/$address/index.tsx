import { createFileRoute } from "@tanstack/react-router";
import { ActivityIcon } from "lucide-react";

import { Address } from "@/components/sigmax/Address";
import { AddressAvatar } from "@/components/sigmax/AddressAvatar";
import { ButtonLink } from "@/components/sigmax/ButtonLink";
import { Page, PageHeader } from "@/components/sigmax/PageHeader";
import { EmptyState } from "@/components/sigmax/states";
import { Button } from "@/components/ui/button";
import { isAccountAddress } from "@/lib/address";
import { shortAddress } from "@/lib/format";
import { titled } from "@/lib/meta";

import { InvalidAddress } from "./-invalid";

export const Route = createFileRoute("/leaders/$address/")({
  head: ({ params }) => titled(`Leader ${shortAddress(params.address)}`)(),
  component: LeaderProfilePage,
});

function LeaderProfilePage() {
  const { address } = Route.useParams();
  if (!isAccountAddress(address)) return <InvalidAddress value={address} />;
  return (
    <Page>
      <PageHeader
        media={<AddressAvatar address={address} size={56} className="mt-1" />}
        title={<span translate="no">Leader {shortAddress(address)}</span>}
        actions={
          <ButtonLink to="/leaders/$address/follow" params={{ address }} size="lg" data-testid="copy-leader">
            Copy this leader
          </ButtonLink>
        }
      >
        <Address value={address} chars={8} className="mt-2 text-sm text-muted-foreground" />
      </PageHeader>
      <EmptyState
        icon={ActivityIcon}
        title="Signal history is on its way"
        description="This profile will show the leader's committed signals and the trades vaults copied from each, with links to every transaction."
      />
    </Page>
  );
}
