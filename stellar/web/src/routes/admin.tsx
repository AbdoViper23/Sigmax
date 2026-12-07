import { createFileRoute } from "@tanstack/react-router";

import { ApplicationList } from "@/components/admin/ApplicationList";
import { ButtonLink } from "@/components/sigmax/ButtonLink";
import { Page, PageHeader } from "@/components/sigmax/PageHeader";
import { RoleCheckFailed } from "@/components/sigmax/RoleCheckFailed";
import { EmptyState, LoadingState } from "@/components/sigmax/states";
import { WalletButton } from "@/components/sigmax/WalletButton";
import { titled } from "@/lib/meta";
import { useRoles } from "@/lib/queries";
import { useWallet } from "@/lib/wallet/context";

export const Route = createFileRoute("/admin")({
  head: titled("Admin"),
  component: AdminPage,
});

/**
 * The Sigmax admin's page: applications to lead and the approved list. Only the admin address
 * (`useRoles`) gets past the gate, and the list itself needs the admin's session; the relay checks
 * both again on every route.
 */
function AdminPage() {
  const wallet = useWallet();
  const address = wallet.address;
  const roles = useRoles(address);
  return (
    <Page>
      <PageHeader title="Admin" />
      {!address ? (
        <div data-testid="admin-refused">
          <EmptyState
            headingLevel={2}
            title="This page is for the Sigmax admin."
            description="Connect the admin wallet to continue."
            action={<WalletButton />}
            className="max-w-xl"
          />
        </div>
      ) : roles.loading ? (
        <LoadingState label="Checking your role…" rows={2} className="max-w-xl" />
      ) : roles.error ? (
        <RoleCheckFailed address={address} />
      ) : roles.admin ? (
        <ApplicationList key={address} address={address} />
      ) : (
        <div data-testid="admin-refused">
          <EmptyState headingLevel={2} title="This page is for the Sigmax admin." action={<ButtonLink to="/leaders">Find a leader</ButtonLink>} className="max-w-xl" />
        </div>
      )}
    </Page>
  );
}
