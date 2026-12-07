import { TriangleAlertIcon, WalletIcon } from "lucide-react";
import { useSyncExternalStore } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { IS_TESTNET } from "@/lib/deployment";
import { cn } from "@/lib/utils";
import { INSTALL_URL } from "@/lib/wallet/freighter";
import { useWallet, walletName } from "@/lib/wallet/context";

import { ExternalLink } from "./ExternalLink";

/*
 * Where the last Connect was tapped. A button in the page (a connect panel, the follow flow's step,
 * the guest vault callout) explains a failed connection right under itself, so the page-top notice
 * speaks only for the header's button: the visitor sees one notice, where they are looking.
 */
let origin: "header" | "page" = "header";
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** Called by `WalletButton` before it connects. */
export function noteConnectOrigin(from: "header" | "page") {
  if (origin === from) return;
  origin = from;
  listeners.forEach((l) => l());
}

const useOrigin = () => useSyncExternalStore(subscribe, () => origin, () => "header" as const);

/**
 * Wallet problems, shown once under the header on every page: no wallet installed, a refused
 * connection, or a wallet on the wrong network. Says what happened and how to fix it. A failed
 * connection is shown here only when the header's button was tapped (`noteConnectOrigin`).
 */
export function WalletNotice() {
  const wallet = useWallet();
  const from = useOrigin();
  const network = IS_TESTNET ? "Testnet" : "Mainnet";

  if (wallet.address && !wallet.networkOk) {
    return (
      <Notice>
        <Alert variant="warning" data-testid="wallet-network-warning">
          <TriangleAlertIcon aria-hidden="true" />
          <AlertTitle>Your wallet is on another network</AlertTitle>
          <AlertDescription>
            Sigmax runs on Stellar {network}. Open {walletName(wallet.kind)}, switch the network to {network}, then come back to this tab.
          </AlertDescription>
        </Alert>
      </Notice>
    );
  }

  if (wallet.error && from === "header") {
    return (
      <Notice>
        <WalletProblem />
      </Notice>
    );
  }

  return null;
}

/** Why the last connection failed (no wallet installed, or refused), or nothing. */
export function WalletProblem({ className }: { className?: string }) {
  const wallet = useWallet();
  const network = IS_TESTNET ? "Testnet" : "Mainnet";
  if (!wallet.error) return null;
  return (
    <Alert variant={wallet.unavailable ? "info" : "warning"} className={cn("text-left", className)} data-testid="wallet-error">
      <WalletIcon aria-hidden="true" />
      <AlertTitle>{wallet.unavailable ? "No wallet found" : "The wallet did not connect"}</AlertTitle>
      <AlertDescription>
        {wallet.unavailable ? (
          <p>
            Sigmax signs with Varial (formerly Freighter). <ExternalLink href={INSTALL_URL}>Install Varial</ExternalLink>, set it to {network}, then
            reload this page.
          </p>
        ) : (
          wallet.error
        )}
      </AlertDescription>
    </Alert>
  );
}

function Notice({ children }: { children: React.ReactNode }) {
  return <div className="mx-auto w-full max-w-6xl px-4 pt-4">{children}</div>;
}
