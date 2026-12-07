import { Link } from "@tanstack/react-router";
import { CoinsIcon, ShieldCheckIcon } from "lucide-react";

import { RiskList } from "@/components/sigmax/RiskList";
import { cardClass } from "@/components/ui/card";
import { FEES, TRUST_RISKS, VAULT_GUARANTEES } from "@/lib/copy";
import { cn } from "@/lib/utils";

/**
 * What copying this leader asks you to trust: what the vault contract enforces and what is not
 * proven yet. `titled`: false inside a tab that already names it (the section takes the tab's
 * name for screen readers instead of a repeated heading).
 */
export function TrustPoints({ titled = true, className }: { titled?: boolean; className?: string }) {
  return (
    <section
      aria-labelledby={titled ? "trust-title" : undefined}
      aria-label={titled ? undefined : "What you are trusting"}
      className={cn(cardClass, className)}
      data-testid="trust-panel"
    >
      {titled && (
        <h2 id="trust-title" className="mb-4 text-base font-semibold">
          What you are trusting
        </h2>
      )}
      <h3 className="text-sm font-medium">Enforced by your vault contract</h3>
      <ul className="mt-2 flex flex-col gap-2 text-sm text-muted-foreground">
        {VAULT_GUARANTEES.map((t) => (
          <li key={t} className="flex gap-2">
            <ShieldCheckIcon className="mt-0.5 size-4 shrink-0 text-success" aria-hidden="true" />
            <span>{t}</span>
          </li>
        ))}
      </ul>
      <h3 className="mt-5 text-sm font-medium">Not proven yet</h3>
      <RiskList density="compact" only={TRUST_RISKS} className="mt-2" />
      <p className="mt-5 text-sm">
        <Link to="/network" className="font-medium text-primary underline-offset-4 hover:underline">
          Check the enclave key and contracts yourself
        </Link>
      </p>
    </section>
  );
}

/** What copying costs, as true today. `titled` as for `TrustPoints`. */
export function CostPoints({ titled = true, className }: { titled?: boolean; className?: string }) {
  return (
    <section
      aria-labelledby={titled ? "costs-title" : undefined}
      aria-label={titled ? undefined : "What it costs"}
      className={cn(cardClass, className)}
      data-testid="fees"
    >
      {titled && (
        <h2 id="costs-title" className="mb-4 text-base font-semibold">
          What it costs
        </h2>
      )}
      <ul className="flex flex-col gap-2 text-sm text-muted-foreground">
        {FEES.points.map((t) => (
          <li key={t} className="flex gap-2">
            <CoinsIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span>{t}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
