import { Link } from "@tanstack/react-router";

import { DEMO } from "@/lib/demo/flag";
import { addressKind, explorerUrl } from "@/lib/deployment";
import { shortAddress } from "@/lib/format";
import { cn } from "@/lib/utils";

import { AddressAvatar } from "./AddressAvatar";
import { CopyButton } from "./CopyButton";
import { ExternalLink } from "./ExternalLink";

/**
 * A Stellar address, short ("GABC…WXYZ"), with the full value in the title, a copy button and a
 * link to Stellar Expert. `leaderLink` makes the address itself a link to the leader's profile
 * (accounts only). Addresses are identifiers, so they are marked `translate="no"`.
 */
export function Address({
  value,
  chars = 4,
  avatar = false,
  copy = true,
  explorer = true,
  leaderLink = false,
  className,
}: {
  value: string;
  chars?: number;
  avatar?: boolean;
  copy?: boolean;
  explorer?: boolean;
  leaderLink?: boolean;
  className?: string;
}) {
  const kind = addressKind(value);
  const text = (
    <span className="font-mono text-[0.9em]" translate="no" title={value}>
      {shortAddress(value, chars)}
    </span>
  );
  return (
    <span className={cn("inline-flex min-w-0 items-center gap-1.5 align-middle", className)}>
      {avatar && <AddressAvatar address={value} size={20} />}
      {leaderLink && kind === "account" ? (
        <Link to="/leaders/$address" params={{ address: value }} className="underline-offset-4 hover:underline" aria-label={`Leader ${shortAddress(value, chars)}`}>
          {text}
        </Link>
      ) : (
        text
      )}
      {(copy || explorer) && (
        <span className="inline-flex items-center max-sm:gap-1">
          {copy && <CopyButton value={value} label={`Copy ${kind === "contract" ? "contract" : "account"} address`} />}
          {explorer && !DEMO && (
            <ExternalLink
              href={explorerUrl(kind, value)}
              icon
              className="relative size-6 justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground max-sm:after:absolute max-sm:after:-inset-2.5"
              aria-label={`View ${shortAddress(value, chars)} on Stellar Expert`}
            />
          )}
        </span>
      )}
    </span>
  );
}
