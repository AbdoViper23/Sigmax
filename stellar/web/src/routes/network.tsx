import { createFileRoute } from "@tanstack/react-router";
import { ScanSearchIcon } from "lucide-react";

import { Page, PageHeader } from "@/components/sigmax/PageHeader";
import { EmptyState } from "@/components/sigmax/states";
import { titled } from "@/lib/meta";

export const Route = createFileRoute("/network")({
  head: titled("Network"),
  component: NetworkPage,
});

function NetworkPage() {
  return (
    <Page>
      <PageHeader
        title="Network"
        description="Everything that keeps your funds safe runs in contracts on Stellar. Check it yourself: the enclave's key, the contracts, and the price every trade is held to."
      />
      <EmptyState
        icon={ScanSearchIcon}
        title="The transparency page is on its way"
        description="It will show the enclave's mode and key, every contract address with a link to its code, and the pool price against the Reflector oracle."
      />
    </Page>
  );
}
