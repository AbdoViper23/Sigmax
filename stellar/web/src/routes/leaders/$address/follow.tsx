import { createFileRoute } from "@tanstack/react-router";
import { useCallback } from "react";

import { FollowFlow } from "@/components/follow/FollowFlow";
import { IndexingState } from "@/components/leaders/IndexingState";
import { Address } from "@/components/sigmax/Address";
import { ButtonLink } from "@/components/sigmax/ButtonLink";
import { Page, PageHeader } from "@/components/sigmax/PageHeader";
import { EmptyState, ErrorState, LoadingState } from "@/components/sigmax/states";
import { isAccountAddress } from "@/lib/address";
import { shortAddress } from "@/lib/format";
import { isIndexing } from "@/lib/leaders";
import { titled } from "@/lib/meta";
import { useLeader } from "@/lib/queries";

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
      <Followable key={address} address={address} />
    </Page>
  );
}

/** The page header: the full promise only once the relay confirms Sigmax lists this leader. */
function FollowHeader({ address, state }: { address: string; state: "listed" | "unlisted" | "checking" }) {
  return (
    <PageHeader
      title={state === "unlisted" ? "Not listed" : "Copy this leader"}
      description={
        state === "listed" ? "You create your own vault, choose the limits it trades within, and fund it. Only you can withdraw, pause or change those limits." : undefined
      }
    >
      <p className="mt-3 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
        Leader <Address value={address} avatar leaderLink explorer={false} />
      </p>
    </PageHeader>
  );
}

/** The flow, once the relay confirms Sigmax lists this leader: an unlisted one cannot be copied here. */
function Followable({ address }: { address: string }) {
  const leader = useLeader(address);
  const refetch = leader.refetch;
  const onReady = useCallback(() => void refetch(), [refetch]);
  // A failed re-read keeps the last answer, so a flow under way is never unmounted by it.
  if (leader.data) {
    // Absent (an older relay) means listed.
    if (leader.data.listed === false)
      return (
        <>
          <FollowHeader address={address} state="unlisted" />
          <div data-testid="follow-not-listed">
            <EmptyState headingLevel={2} title="Sigmax does not list this leader." action={<ButtonLink to="/leaders">Find a leader</ButtonLink>} className="max-w-xl" />
          </div>
        </>
      );
    return (
      <>
        <FollowHeader address={address} state="listed" />
        <FollowFlow leader={address} />
      </>
    );
  }
  return (
    <>
      <FollowHeader address={address} state="checking" />
      {leader.isError ? (
        isIndexing(leader.error) ? (
          <IndexingState onReady={onReady} />
        ) : (
          <ErrorState title="This leader could not be checked" error={leader.error} onRetry={() => void refetch()} />
        )
      ) : (
        <LoadingState label="Checking this leader…" rows={4} className="max-w-xl" />
      )}
    </>
  );
}
