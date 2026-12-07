import { Link } from "@tanstack/react-router";
import { CoinsIcon, ShieldCheckIcon } from "lucide-react";

import { RiskList } from "@/components/sigmax/RiskList";
import { cardClass } from "@/components/ui/card";
import { FEES, TRUST_RISKS, VAULT_GUARANTEES } from "@/lib/copy";
import { cn } from "@/lib/utils";

/**
 * What copying this leader asks you to trust, what it does not, and what it costs. `id` names its
 * heading (a page that places it twice, one per layout, gives each its own).
 */
export function TrustPanel({ id = "trust-title", className }: { id?: string; className?: string }) {
  return (
    <section aria-labelledby={id} className={cn(cardClass, className)} data-testid="trust-panel">
      <h2 id={id} className="text-base font-semibold">
        What you are trusting
      </h2>
      <h3 className="mt-4 text-sm font-medium">Enforced by your vault contract</h3>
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
      <h3 className="mt-5 text-sm font-medium">What it costs</h3>
      <ul className="mt-2 flex flex-col gap-2 text-sm text-muted-foreground" data-testid="fees">
        {FEES.points.map((t) => (
          <li key={t} className="flex gap-2">
            <CoinsIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span>{t}</span>
          </li>
        ))}
      </ul>
      <p className="mt-5 text-sm">
        <Link to="/network" className="font-medium text-primary underline-offset-4 hover:underline">
          Check the enclave key and contracts yourself
        </Link>
      </p>
    </section>
  );
}
