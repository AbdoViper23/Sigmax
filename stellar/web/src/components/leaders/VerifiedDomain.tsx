import { BadgeCheckIcon } from "lucide-react";

import { ExternalLink } from "@/components/sigmax/ExternalLink";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { DEMO } from "@/lib/demo/flag";
import { formatDateTime } from "@/lib/format";
import { useVerifiedDomain, type VerifiedDomain as Verified } from "@/lib/leaders";
import { cn } from "@/lib/utils";

/**
 * "example.com · verified by stellar.toml" under a leader's address, only when the relay's SEP-1
 * check passed (`useVerifiedDomain`); nothing otherwise, never an "unverified" badge. The line is
 * a button: hovering, focusing or tapping it explains what the check proves and when it ran. In
 * the directory it sits above the row's stretched link (`relative z-10`), like the copy button.
 *
 * The domain is never shortened (decision 3): the end of a name is what identifies it, so a long
 * one wraps instead. `compact` (the directory) drops the "verified by stellar.toml" words for the
 * check icon, which keeps "verified" in the accessible name, so the domain gets the width.
 */
export function VerifiedDomain({ address, compact = false, className }: { address: string; compact?: boolean; className?: string }) {
  const verified = useVerifiedDomain(address);
  if (!verified) return null;
  return <VerifiedDomainBadge verified={verified} compact={compact} className={className} />;
}

export function VerifiedDomainBadge({ verified, compact = false, className }: { verified: Verified; compact?: boolean; className?: string }) {
  const { domain, checkedAt } = verified;
  return (
    <Popover>
      <PopoverTrigger
        openOnHover
        delay={150}
        className={cn(
          "relative z-10 inline-flex max-w-full min-w-0 items-start gap-1.5 rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background max-sm:min-h-11 max-sm:items-center",
          compact ? "text-xs" : "text-sm",
          className,
        )}
        aria-label={`${domain} · verified by stellar.toml`}
        data-testid="verified-domain"
      >
        <BadgeCheckIcon aria-hidden="true" className={cn("shrink-0 text-primary", compact ? "mt-px size-3.5" : "mt-0.5 size-4")} />
        <span className="min-w-0">
          {/* Never truncated: a long domain wraps, anywhere, so its end always shows. */}
          <span className="font-medium break-all text-foreground" translate="no" data-testid="verified-domain-name">
            {domain}
          </span>
          {!compact && <span className="text-muted-foreground"> · verified by stellar.toml</span>}
        </span>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 max-w-[calc(100vw-2rem)] gap-2" data-testid="verified-domain-detail">
        <p className="font-medium">
          <span translate="no" className="break-words">
            {domain}
          </span>{" "}
          lists this address
        </p>
        <p className="text-muted-foreground">
          This domain&apos;s stellar.toml lists this address. Sigmax checked it on{" "}
          <time dateTime={checkedAt}>{formatDateTime(checkedAt)}</time>.
        </p>
        <p className="text-muted-foreground">
          The address also names the domain as its home domain on Stellar, so the link goes both ways. It proves who controls the domain, not who the
          person is.
        </p>
        {!DEMO && (
          <ExternalLink href={`https://${domain}/.well-known/stellar.toml`} className="self-start font-medium">
            Read the stellar.toml
          </ExternalLink>
        )}
      </PopoverContent>
    </Popover>
  );
}
