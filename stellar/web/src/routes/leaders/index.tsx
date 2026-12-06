import { createFileRoute } from "@tanstack/react-router";
import { UsersIcon } from "lucide-react";

import { ButtonLink } from "@/components/sigmax/ButtonLink";
import { Page, PageHeader } from "@/components/sigmax/PageHeader";
import { EmptyState } from "@/components/sigmax/states";
import { Button } from "@/components/ui/button";
import { titled } from "@/lib/meta";

export const Route = createFileRoute("/leaders/")({
  head: titled("Leaders"),
  component: LeadersPage,
});

function LeadersPage() {
  return (
    <Page>
      <PageHeader
        title="Leaders"
        description="Every leader is a Stellar account that commits sealed signals on-chain. What you see here comes from the chain: signals committed, vaults following, funds delegated and trades copied."
      />
      <EmptyState
        icon={UsersIcon}
        title="The leader directory is on its way"
        description="It will list every account that has committed a signal, with the vaults that copy it. Until then, open a profile from a link a leader shares with you, or publish your own signal."
        action={
          <ButtonLink to="/studio" variant="outline">
            Publish a signal
          </ButtonLink>
        }
      />
    </Page>
  );
}
