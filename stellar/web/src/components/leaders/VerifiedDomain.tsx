import { BadgeCheckIcon } from "lucide-react";

import { ExternalLink } from "@/components/sigmax/ExternalLink";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { formatDateTime } from "@/lib/format";
import { useVerifiedDomain, type VerifiedDomain as Verified } from "@/lib/leaders";
import { cn } from "@/lib/utils";

/**
 * "example.com · verified by stellar.toml" under a leader's address, only when the relay's SEP-1
 * check passed (`useVerifiedDomain`); nothing otherwise, never an "unverified" badge. The line is
 * a button: hovering, focusing or tapping it explains what the check proves and when it ran. In
 * the directory it sits above the row's stretched link (`relative z-10`), like the copy button.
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
          "relative z-10 inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-sm text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50 max-sm:min-h-11",
          // A table cell grows with its content: cap the badge there, the domain truncates first.
          compact ? "text-xs sm:max-w-72" : "text-sm",
          className,
        )}
        aria-label={`${domain} · verified by stellar.toml`}
        data-testid="verified-domain"
      >
        <BadgeCheckIcon aria-hidden="true" className={cn("shrink-0 text-primary", compact ? "size-3.5" : "size-4")} />
        {/* A long domain (up to 32 characters) shortens; "verified by stellar.toml" always shows. */}
        <span className="min-w-0 truncate font-medium text-foreground" translate="no" title={domain}>
          {domain}
        </span>
        <span className="shrink-0 whitespace-nowrap text-muted-foreground">· verified by stellar.toml</span>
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
        <ExternalLink href={`https://${domain}/.well-known/stellar.toml`} className="self-start font-medium">
          Read the stellar.toml
        </ExternalLink>
      </PopoverContent>
    </Popover>
  );
}
