import { Link } from "@tanstack/react-router";
import { ArrowRightIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Skeleton } from "@/components/ui/skeleton";
import { formatPercent, formatPrice, errorMessage, plural } from "@/lib/format";
import { useMarket, useRegistryKeys, useRelayHealth, useVaultCount } from "@/lib/queries";
import { enclaveKeysOf } from "@/lib/relay";
import { cn } from "@/lib/utils";

type ProofState = "ok" | "warn" | "error" | "loading";

/**
 * Four facts read live from this page, so a visitor can see the system runs before trusting it:
 * the enclave key registered on-chain, the relay reaching an enclave with that key, the pool price
 * against the oracle, and how many vaults the factory has created. Nothing here is cached copy.
 */
export function NetworkProof() {
  const keys = useRegistryKeys();
  const health = useRelayHealth();
  const market = useMarket();
  const vaults = useVaultCount();

  const relayKey = enclaveKeysOf(health.data)?.signing_key.toLowerCase();
  const registryKey = keys.data?.signingKey ?? null;

  return (
    <div className="grid gap-px overflow-hidden rounded-xl border bg-border sm:grid-cols-2 lg:grid-cols-4">
      <Proof
        testId="proof-enclave"
        label="Enclave key"
        state={keys.isPending ? "loading" : keys.isError ? "error" : registryKey ? "ok" : "error"}
        value={keys.isError ? "Could not read" : registryKey ? "Registered on-chain" : "None registered"}
        detail={
          keys.isError ? (
            errorMessage(keys.error)
          ) : registryKey ? (
            <span className="font-mono" translate="no">
              {registryKey.slice(0, 16)}…
            </span>
          ) : (
            "Vaults refuse every trade until a key is registered."
          )
        }
      />
      <Proof
        testId="proof-relay"
        label="Relay and enclave"
        state={health.isPending || keys.isPending ? "loading" : health.isError ? "warn" : relayKey && relayKey === registryKey ? "ok" : "warn"}
        value={health.isError ? "Relay offline" : !relayKey ? "Enclave offline" : relayKey === registryKey ? "Online, same key" : "Different key"}
        detail={
          health.isError
            ? "Copying pauses until it is back. Funds are not affected."
            : !relayKey
              ? "The relay cannot reach the enclave right now."
              : relayKey === registryKey
                ? "Software mode, Testnet only."
                : "Vaults would refuse its trades."
        }
      />
      <Proof
        testId="proof-market"
        label="Pool against oracle"
        state={market.isPending ? "loading" : market.isError ? "error" : Math.abs(market.data.deviation) < 0.01 ? "ok" : "warn"}
        value={market.data ? `${formatPercent(market.data.deviation)} from Reflector` : "Could not read"}
        detail={
          market.data ? (
            <span className="tabular-nums">
              Pool {formatPrice(market.data.poolPrice)}, oracle {formatPrice(market.data.oraclePrice)} USDC per XLM
            </span>
          ) : market.isError ? (
            errorMessage(market.error)
          ) : null
        }
      />
      <Proof
        testId="proof-vaults"
        label="Follower vaults"
        state={vaults.isPending ? "loading" : vaults.isError ? "error" : "ok"}
        value={vaults.data !== undefined ? plural(vaults.data, "vault") : "Could not read"}
        detail={vaults.isError ? errorMessage(vaults.error) : "Created through the vault factory, each owned by its follower."}
      />
    </div>
  );
}

const marker: Record<ProofState, string> = {
  ok: "bg-success",
  warn: "bg-warning",
  error: "bg-danger",
  loading: "bg-muted-foreground/40",
};

function Proof({ testId, label, state, value, detail }: { testId: string; label: string; state: ProofState; value: string; detail: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 bg-card p-5" data-testid={testId} data-state={state} aria-busy={state === "loading"}>
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <span className={cn("size-2 shrink-0 rounded-full", marker[state])} aria-hidden="true" />
        {label}
      </div>
      {state === "loading" ? (
        <>
          <Skeleton className="mt-1 h-6 w-3/4" />
          <Skeleton className="h-4 w-1/2" />
          <span className="sr-only">Reading from Stellar…</span>
        </>
      ) : (
        <>
          <div className="text-lg font-semibold tracking-tight">{value}</div>
          {detail && <div className="text-sm break-words text-muted-foreground">{detail}</div>}
        </>
      )}
    </div>
  );
}

export function VerifyLink() {
  return (
    <Link to="/network" className="group inline-flex items-center gap-1 text-sm font-medium text-primary underline-offset-4 hover:underline">
      See how to check each of these yourself
      <ArrowRightIcon aria-hidden="true" className="size-4 transition-transform group-hover:translate-x-0.5" />
    </Link>
  );
}
