import { WalletIcon } from "lucide-react";

import { IS_TESTNET } from "@/lib/deployment";
import { useWallet } from "@/lib/wallet/context";

import { EmptyState } from "./states";
import { WalletProblem } from "./WalletNotice";
import { WalletButton } from "./WalletButton";

/**
 * For pages that need an account: says why, what wallet it takes, and offers the connect button in
 * place. A failed connection (no wallet installed, refused) is explained right under the button.
 */
export function ConnectWalletState({ title, description }: { title: string; description: string }) {
  const wallet = useWallet();
  return (
    <EmptyState
      icon={WalletIcon}
      title={title}
      description={description}
      action={
        <div className="flex w-full max-w-md flex-col items-center gap-3">
          <WalletButton />
          {!wallet.error && (
            <p className="text-xs text-muted-foreground">Needs a Stellar wallet: Varial (formerly Freighter), set to {IS_TESTNET ? "Testnet" : "Mainnet"}.</p>
          )}
          <WalletProblem />
        </div>
      }
    />
  );
}
