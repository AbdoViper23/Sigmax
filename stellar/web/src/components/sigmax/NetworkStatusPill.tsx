import { Link } from "@tanstack/react-router";

import { Skeleton } from "@/components/ui/skeleton";
import { IS_TESTNET } from "@/lib/deployment";
import { useRegistryKeys, useRelayHealth } from "@/lib/queries";
import { enclaveKeysOf } from "@/lib/relay";
import { cn } from "@/lib/utils";
import { useWallet } from "@/lib/wallet/context";

import type { Tone } from "./StatusBadge";

export interface NetworkStatus {
  tone: Tone;
  /** One or two words for the pill. */
  label: string;
  /** A sentence for the accessible name and title. */
  detail: string;
}

/**
 * Where the stack stands, from two independent reads: the key registered on-chain in the Enclave
 * Registry, and the key the relay's enclave reports; a wallet on the wrong network comes first.
 * Null while either read is loading.
 */
export function useNetworkStatus(): NetworkStatus | null {
  const keys = useRegistryKeys();
  const health = useRelayHealth();
  const wallet = useWallet();
  // The connected wallet on another network is what the visitor must fix first: say it here too.
  if (wallet.address && !wallet.networkOk) {
    return {
      tone: "warning",
      label: "Wallet on wrong network",
      detail: `Your wallet is on another network. Switch it to Stellar ${IS_TESTNET ? "Testnet" : "Mainnet"} to sign.`,
    };
  }
  if (keys.isPending || health.isPending) return null;
  if (keys.isError) return { tone: "danger", label: "RPC unreachable", detail: "The Stellar RPC did not answer, so the enclave key could not be read." };
  if (!keys.data.signingKey) return { tone: "danger", label: "No enclave key", detail: "No enclave key is registered in the Enclave Registry: no vault can trade." };
  if (health.isError) return { tone: "warning", label: "Relay offline", detail: "The Sigmax relay did not answer. Signals cannot be copied until it is back. Your funds are not affected." };
  const relayKeys = enclaveKeysOf(health.data);
  if (!relayKeys) return { tone: "warning", label: "Enclave offline", detail: "The relay is up but cannot reach the enclave. No trades are copied until it is back." };
  if (relayKeys.signing_key.toLowerCase() !== keys.data.signingKey) {
    return { tone: "warning", label: "Key mismatch", detail: "The enclave's key differs from the one registered on-chain: vaults will refuse its trades." };
  }
  return { tone: "success", label: "Enclave online", detail: "The enclave is online, in software mode, with the key registered on-chain." };
}

const dot: Record<Tone, string> = {
  success: "bg-success",
  warning: "bg-warning",
  danger: "bg-danger",
  info: "bg-info",
  neutral: "bg-muted-foreground",
};

/** Network and enclave status in the header; links to the transparency page. */
export function NetworkStatusPill({ className }: { className?: string }) {
  const status = useNetworkStatus();
  if (!status) return <Skeleton className={cn("h-7 w-36 rounded-full", className)} />;
  const network = IS_TESTNET ? "Testnet" : "Mainnet";
  return (
    <Link
      to="/network"
      title={status.detail}
      data-testid="network-status"
      data-tone={status.tone}
      className={cn(
        "inline-flex h-7 items-center gap-2 rounded-full border bg-card px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-muted",
        status.tone === "warning" && "border-warning/50 bg-warning/10 hover:bg-warning/20",
        status.tone === "danger" && "border-danger/50 bg-danger/10 hover:bg-danger/20",
        className,
      )}
    >
      <span className="relative flex size-2" aria-hidden="true">
        {status.tone === "success" && <span className={cn("absolute inline-flex size-full animate-ping rounded-full opacity-60 motion-reduce:animate-none", dot.success)} />}
        <span className={cn("relative inline-flex size-2 rounded-full", dot[status.tone])} />
      </span>
      <span>{network}</span>
      <span className="h-3 w-px bg-border" aria-hidden="true" />
      <span className="text-muted-foreground">{status.label}</span>
      {/* The visible words start the accessible name; the sentence adds what they mean. */}
      <span className="sr-only">. {status.detail} Open the network page.</span>
    </Link>
  );
}
