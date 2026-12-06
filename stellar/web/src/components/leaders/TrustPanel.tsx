import { Link } from "@tanstack/react-router";
import { ShieldCheckIcon } from "lucide-react";

import { RiskList } from "@/components/sigmax/RiskList";
import { cardClass } from "@/components/ui/card";
import { TRUST_RISKS, VAULT_GUARANTEES } from "@/lib/copy";

/** What copying this leader asks you to trust, and what it does not. */
export function TrustPanel() {
  return (
    <section aria-labelledby="trust-title" className={cardClass}>
      <h2 id="trust-title" className="text-base font-semibold">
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
      <p className="mt-5 text-sm">
        <Link to="/network" className="font-medium text-primary underline-offset-4 hover:underline">
          Check the enclave key and contracts yourself
        </Link>
      </p>
    </section>
  );
}
