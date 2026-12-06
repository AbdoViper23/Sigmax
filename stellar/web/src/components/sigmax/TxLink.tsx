import { explorerUrl } from "@/lib/deployment";
import { shortAddress } from "@/lib/format";

import { ExternalLink } from "./ExternalLink";

/** A transaction hash, short, linking to Stellar Expert. */
export function TxLink({ hash, label, chars = 6 }: { hash: string; label?: string; chars?: number }) {
  return (
    <ExternalLink href={explorerUrl("tx", hash)} title={hash} className="font-mono text-[0.9em] text-primary">
      <span translate="no">{label ?? shortAddress(hash, chars)}</span>
    </ExternalLink>
  );
}
