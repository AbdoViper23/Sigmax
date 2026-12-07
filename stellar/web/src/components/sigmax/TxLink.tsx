import { DEMO } from "@/lib/demo/flag";
import { explorerUrl } from "@/lib/deployment";
import { shortAddress } from "@/lib/format";

import { ExternalLink } from "./ExternalLink";

/** A transaction hash, short, linking to Stellar Expert. On phones its hit area grows to 44 px tall. */
export function TxLink({ hash, label, chars = 6 }: { hash: string; label?: string; chars?: number }) {
  // The demo build's hashes are invented: nothing to open on an explorer.
  if (DEMO) {
    return (
      <span title={hash} className="font-mono text-[0.9em]" translate="no">
        {label ?? shortAddress(hash, chars)}
      </span>
    );
  }
  return (
    <ExternalLink href={explorerUrl("tx", hash)} title={hash} className="relative font-mono text-[0.9em] text-primary max-sm:after:absolute max-sm:after:-inset-x-1 max-sm:after:-inset-y-2.5">
      <span translate="no">{label ?? shortAddress(hash, chars)}</span>
    </ExternalLink>
  );
}
