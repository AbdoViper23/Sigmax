import { SearchXIcon } from "lucide-react";

import { ButtonLink } from "@/components/sigmax/ButtonLink";
import { Page } from "@/components/sigmax/PageHeader";
import { EmptyState } from "@/components/sigmax/states";

/** A leader link whose address is not a Stellar account (G...). */
export function InvalidAddress({ value }: { value: string }) {
  return (
    <Page narrow>
      <EmptyState
        icon={SearchXIcon}
        headingLevel={1}
        title="This is not a leader address"
        description={
          <>
            Leader links end in a Stellar account address that starts with G and has 56 characters. This link ends in:
            {/* On its own line, wrapping only where it must, so the value never splits mid-word inside a sentence. */}
            <code className="my-2 block rounded-md bg-muted px-2 py-1 font-mono text-sm break-words text-foreground" translate="no">
              {value.slice(0, 64)}
            </code>
            Ask the leader for their link again.
          </>
        }
        action={<ButtonLink to="/leaders">Browse leaders</ButtonLink>}
      />
    </Page>
  );
}
