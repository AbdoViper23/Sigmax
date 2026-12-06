import type { Tone } from "@/components/sigmax/StatusBadge";
import { Skeleton } from "@/components/ui/skeleton";
import { deployment } from "@/lib/deployment";
import { formatPercent } from "@/lib/format";
import { proposalsOf, useGovernance } from "@/lib/network";
import { useIndexStatus, useMarket, useRegistryKeys, useRelayHealth } from "@/lib/queries";
import { enclaveKeysOf } from "@/lib/relay";
import { cn } from "@/lib/utils";

import { toneDot } from "./parts";

interface Check {
  id: string;
  href: string;
  label: string;
  tone: Tone | null;
  verdict: string;
}

/**
 * The page's summary: six facts this page just read for itself, each linking to the section that
 * shows the evidence. Null tone means still reading.
 */
export function LiveChecks() {
  const keys = useRegistryKeys();
  const health = useRelayHealth();
  const gov = useGovernance();
  const market = useMarket();
  const index = useIndexStatus();

  const relayKeys = enclaveKeysOf(health.data);
  const checks: Check[] = [
    {
      id: "key",
      href: "#enclave",
      label: "Enclave key registered on-chain",
      tone: keys.isPending ? null : keys.isError ? "danger" : keys.data.signingKey ? "success" : "danger",
      verdict: keys.isError ? "Could not read" : keys.data?.signingKey ? "Yes" : "None registered",
    },
    {
      id: "relay",
      href: "#enclave",
      label: "The relay's enclave uses that key",
      tone: health.isPending || keys.isPending ? null : health.isError || !relayKeys ? "warning" : relayKeys.signing_key.toLowerCase() === keys.data?.signingKey ? "success" : "danger",
      verdict: health.isError
        ? "Relay offline"
        : !relayKeys
          ? "Enclave offline"
          : relayKeys.signing_key.toLowerCase() === keys.data?.signingKey
            ? "Same key"
            : "Different key",
    },
    {
      id: "code",
      href: "#contracts",
      label: "Contract code matches the deployment file",
      tone: gov.isPending ? null : gov.isError ? "danger" : codeMatches(gov.data) ? "success" : "danger",
      verdict: gov.isError ? "Could not read" : gov.data ? (codeMatches(gov.data) ? "All 4 match" : "Mismatch") : "",
    },
    {
      id: "proposals",
      href: "#governance",
      label: "Pending governance proposals",
      tone: gov.isPending ? null : gov.isError ? "danger" : proposalsOf(gov.data).length ? "warning" : "success",
      verdict: gov.isError ? "Could not read" : gov.data ? (proposalsOf(gov.data).length ? `${proposalsOf(gov.data).length} pending` : "None") : "",
    },
    {
      id: "market",
      href: "#market",
      label: "Pool price against Reflector",
      tone: market.isPending ? null : market.isError ? "danger" : Math.abs(market.data.deviation) < 0.01 ? "success" : "warning",
      verdict: market.isError ? "Could not read" : market.data ? `${formatPercent(market.data.deviation)} apart` : "",
    },
    {
      id: "index",
      href: "#indexer",
      label: "Relay index of the chain",
      tone: index.isPending ? null : index.isError ? "warning" : index.data.ready && index.data.caughtUp ? "success" : "info",
      verdict: index.isError ? "Relay offline" : index.data ? (index.data.ready ? (index.data.caughtUp ? "Caught up" : "Catching up") : "Still reading") : "",
    },
  ];

  return (
    <section aria-labelledby="checks-title" className="rounded-2xl border bg-card p-5 shadow-sm sm:p-6" data-testid="network-checks">
      <h2 id="checks-title" className="text-lg font-semibold tracking-tight">
        Checked by this page, just now
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">Read from Stellar and the relay in your browser. Follow a line to see the evidence.</p>
      <ul className="mt-4 grid gap-px overflow-hidden rounded-xl border bg-border sm:grid-cols-2 lg:grid-cols-3">
        {checks.map((c) => (
          <li key={c.id} className="bg-background" data-testid={`check-${c.id}`} data-state={c.tone ?? "loading"}>
            <a href={c.href} className="flex h-full flex-col gap-1 p-4 outline-none hover:bg-muted/50 focus-visible:bg-muted/60 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset">
              <span className="text-sm text-muted-foreground">{c.label}</span>
              {c.tone === null ? (
                <>
                  <Skeleton className="h-5 w-24" />
                  <span className="sr-only">Reading…</span>
                </>
              ) : (
                <span className="inline-flex items-center gap-2 font-semibold">
                  <span className={cn("size-2 shrink-0 rounded-full", toneDot[c.tone])} aria-hidden="true" />
                  {c.verdict}
                </span>
              )}
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}

function codeMatches(g: NonNullable<ReturnType<typeof useGovernance>["data"]>): boolean {
  return g.contracts.every((c) => c.expectedWasm !== null && c.wasmHash === c.expectedWasm) && g.vaultWasm !== null && g.vaultWasm === deployment.wasm?.vault;
}
