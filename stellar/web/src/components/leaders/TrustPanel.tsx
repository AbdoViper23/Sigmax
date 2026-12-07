import { Link } from "@tanstack/react-router";
import { ShieldCheckIcon } from "lucide-react";

import { cn } from "@/lib/utils";

/**
 * What copying a leader asks you to trust, in one sentence: the vault keeps your limits and your
 * exit; the risks are one link away (the Follow flow's Review step has them and the fees in full).
 */
export function TrustLine({ className }: { className?: string }) {
  return (
    <p className={cn("flex gap-2 text-sm text-muted-foreground", className)} data-testid="trust-line">
      <ShieldCheckIcon className="mt-0.5 size-4 shrink-0 text-success" aria-hidden="true" />
      <span>
        Your vault trades within the limits you set, and you can exit any time.{" "}
        <Link to="/network" hash="risks" className="font-medium whitespace-nowrap text-foreground underline underline-offset-4">
          What can go wrong
        </Link>
      </span>
    </p>
  );
}
