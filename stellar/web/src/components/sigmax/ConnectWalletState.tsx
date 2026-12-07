import { WalletIcon } from "lucide-react";

import { IS_TESTNET } from "@/lib/deployment";
import { useWallet } from "@/lib/wallet/context";

import { EmptyState } from "./states";
import { WalletProblem } from "./WalletNotice";
import { WalletButton } from "./WalletButton";

/** The wallets Sigmax connects, in one line. */
export const WALLETS_LINE = `Needs a Stellar wallet set to ${IS_TESTNET ? "Testnet" : "Mainnet"}: Varial (formerly Freighter), LOBSTR, xBull, Albedo or Hana.`;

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
            <p className="text-xs text-muted-foreground">{WALLETS_LINE}</p>
          )}
          <WalletProblem />
        </div>
      }
    />
  );
}
