import { Address } from "@/components/sigmax/Address";
import { Figure, Section } from "@/components/sigmax/Section";
import { COPY_TERMS } from "@/lib/copy";
import { symbolFor } from "@/lib/deployment";
import { delegationState } from "@/lib/policy";
import { statusHint, type VaultStatusKind } from "@/lib/portfolio";
import type { VaultView } from "@/lib/vault";

import { EndDate } from "./CopyingCard";

/**
 * What a visitor (no wallet, another account, or the proposed owner) sees instead of the owner's
 * controls: one card with how the vault stands and who owns it. No disabled buttons, no repeated
 * "owner only" notes: the page's single callout already says who can act.
 */
export function ReadOnlySummary({ view, status, pending }: { view: VaultView; status: VaultStatusKind; pending: string | null | undefined }) {
  const policy = view.state?.policy;
  const d = policy ? delegationState(policy.expiresAt) : null;
  return (
    <Section id="copying" title="Copying" data-testid="read-only-summary">
      <p className="text-sm text-muted-foreground">{statusHint[status]}</p>
      <dl className="grid grid-cols-2 gap-4">
        <Figure label="Trading">{view.paused ? "Paused by the owner" : "On"}</Figure>
        {policy && <Figure label="Funding asset">{symbolFor(policy.fundingAsset)}</Figure>}
        {policy && d ? (
          <Figure label={d.expired ? COPY_TERMS.ended : COPY_TERMS.ends} className="col-span-2">
            <EndDate at={policy.expiresAt} />
          </Figure>
        ) : (
          <Figure label={COPY_TERMS.period}>Could not be read</Figure>
        )}
        <Figure label="Owner" className="col-span-2">
          <Address value={view.owner} avatar />
        </Figure>
        {pending && (
          <Figure label="Proposed new owner" className="col-span-2">
            <Address value={pending} avatar />
          </Figure>
        )}
      </dl>
    </Section>
  );
}
