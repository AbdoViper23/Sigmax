import { SearchXIcon } from "lucide-react";

import { ButtonLink } from "@/components/sigmax/ButtonLink";
import { Page } from "@/components/sigmax/PageHeader";
import { EmptyState } from "@/components/sigmax/states";
import { Button } from "@/components/ui/button";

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
            Leader links end in a Stellar account address that starts with G and has 56 characters. This link ends in{" "}
            <span className="font-mono break-all" translate="no">
              {value.slice(0, 64)}
            </span>
            . Ask the leader for their link again.
          </>
        }
        action={
          <ButtonLink to="/leaders" variant="outline">
            Browse leaders
          </ButtonLink>
        }
      />
    </Page>
  );
}
