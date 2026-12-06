import { createFileRoute } from "@tanstack/react-router";
import { SearchXIcon, VaultIcon } from "lucide-react";

import { Address } from "@/components/sigmax/Address";
import { AddressAvatar } from "@/components/sigmax/AddressAvatar";
import { ButtonLink } from "@/components/sigmax/ButtonLink";
import { Page, PageHeader } from "@/components/sigmax/PageHeader";
import { EmptyState } from "@/components/sigmax/states";
import { Button } from "@/components/ui/button";
import { isContractAddress } from "@/lib/address";
import { shortAddress } from "@/lib/format";
import { titled } from "@/lib/meta";

export const Route = createFileRoute("/portfolio/$vault")({
  head: ({ params }) => titled(`Vault ${shortAddress(params.vault)}`)(),
  component: VaultPage,
});

function VaultPage() {
  const { vault } = Route.useParams();
  if (!isContractAddress(vault)) {
    return (
      <Page narrow>
        <EmptyState
          icon={SearchXIcon}
          headingLevel={1}
          title="This is not a vault address"
          description="Vault links end in a contract address that starts with C and has 56 characters. Open the vault from your portfolio instead."
          action={
            <ButtonLink to="/portfolio" variant="outline">
              Open your portfolio
            </ButtonLink>
          }
        />
      </Page>
    );
  }
  return (
    <Page>
      <PageHeader media={<AddressAvatar address={vault} size={56} className="mt-1" />} title={<span translate="no">Vault {shortAddress(vault)}</span>}>
        <Address value={vault} chars={8} className="mt-2 text-sm text-muted-foreground" />
      </PageHeader>
      <EmptyState
        icon={VaultIcon}
        title="Vault details are on their way"
        description="This page will show the vault's balances, its limits, every copied trade, and the controls only its owner can use: deposit, withdraw, pause and edit limits."
      />
    </Page>
  );
}
