import { InfoIcon } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { cn } from "@/lib/utils";
import { messageSignerNames } from "@/lib/wallet/catalog";
import { useWallet, walletName } from "@/lib/wallet/context";

/**
 * False when the connected wallet cannot sign messages at all (Albedo; a phone wallet that does
 * not offer it over WalletConnect). Private views need one SEP-53 signature to prove the account is
 * yours; everything that moves funds is a transaction and works with any wallet.
 */
export function useCanSignMessages(): boolean {
  return useWallet().capabilities?.signMessage !== "no";
}

/**
 * In place of an "unlock" button when the wallet cannot sign messages: says so plainly, says what
 * still works, and names the wallets that can open the view. Nothing when the wallet can.
 */
export function NoMessageSigning({ what, className }: { what: string; className?: string }) {
  const wallet = useWallet();
  if (wallet.capabilities?.signMessage !== "no") return null;
  const name = walletName(wallet.kind);
  const Name = name.charAt(0).toUpperCase() + name.slice(1);
  return (
    <Alert variant="info" className={cn("text-left", className)} data-testid="no-message-signing">
      <InfoIcon aria-hidden="true" />
      <AlertTitle>
        {Name} cannot open {what}
      </AlertTitle>
      <AlertDescription>
        <p>
          Opening {what} takes one signed message that proves the account is yours, and {name} cannot sign messages. Following, deposits, withdrawals,
          Exit now and publishing signals all still work with {name}. To see {what}, connect the same account with {messageSignerNames()}.
        </p>
      </AlertDescription>
    </Alert>
  );
}
