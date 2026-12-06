import { TriangleAlertIcon, WalletIcon } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { IS_TESTNET } from "@/lib/deployment";
import { INSTALL_URL } from "@/lib/wallet/freighter";
import { useWallet, walletName } from "@/lib/wallet/context";

import { ExternalLink } from "./ExternalLink";

/**
 * Wallet problems, shown once under the header on every page: no wallet installed, a refused
 * connection, or a wallet on the wrong network. Says what happened and how to fix it.
 */
export function WalletNotice() {
  const wallet = useWallet();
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

  if (wallet.error) {
    return (
      <Notice>
        <Alert variant={wallet.unavailable ? "info" : "warning"} data-testid="wallet-error">
          <WalletIcon aria-hidden="true" />
          <AlertTitle>{wallet.unavailable ? "No wallet found" : "The wallet did not connect"}</AlertTitle>
          <AlertDescription>
            {wallet.unavailable ? (
              <p>
                Sigmax signs with Varial (formerly Freighter). <ExternalLink href={INSTALL_URL}>Install Varial</ExternalLink>, set it to{" "}
                {network}, then reload this page.
              </p>
            ) : (
              wallet.error
            )}
          </AlertDescription>
        </Alert>
      </Notice>
    );
  }

  return null;
}

function Notice({ children }: { children: React.ReactNode }) {
  return <div className="mx-auto w-full max-w-6xl px-4 pt-4">{children}</div>;
}
