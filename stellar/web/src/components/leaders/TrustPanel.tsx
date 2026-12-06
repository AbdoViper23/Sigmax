import { Link } from "@tanstack/react-router";
import { CircleAlertIcon, ShieldCheckIcon } from "lucide-react";

import { IS_TESTNET } from "@/lib/deployment";

const KEPT = [
  "Your funds stay in a vault you own. Neither the leader nor Sigmax can withdraw them.",
  "Your limits live in that vault on-chain, and it refuses any trade outside them.",
  "Selling back into your funding asset is never capped, so you can always exit.",
  "No lockup: pause copying or withdraw at any time.",
];
const OPEN = [
  "The enclave runs in software mode: hardware attestation comes in a later release.",
  "The contracts are not audited yet.",
  IS_TESTNET ? "This is Stellar Testnet: assets here have no value." : "Mainnet: real funds are at risk.",
];

/** What copying this leader asks you to trust, and what it does not. */
export function TrustPanel() {
  return (
    <section aria-labelledby="trust-title" className="rounded-xl border bg-card p-5">
      <h2 id="trust-title" className="font-semibold">
        What you are trusting
      </h2>
      <h3 className="mt-4 text-sm font-medium">Enforced by your vault contract</h3>
      <ul className="mt-2 flex flex-col gap-2 text-sm text-muted-foreground">
        {KEPT.map((t) => (
          <li key={t} className="flex gap-2">
            <ShieldCheckIcon className="mt-0.5 size-4 shrink-0 text-success" aria-hidden="true" />
            <span>{t}</span>
          </li>
        ))}
      </ul>
      <h3 className="mt-5 text-sm font-medium">Not proven yet</h3>
      <ul className="mt-2 flex flex-col gap-2 text-sm text-muted-foreground">
        {OPEN.map((t) => (
          <li key={t} className="flex gap-2">
            <CircleAlertIcon className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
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
