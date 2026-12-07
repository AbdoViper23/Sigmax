import { ArrowUpRightIcon, CopyIcon, LogOutIcon, WalletIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";
import { toast } from "@/components/ui/toast";
import { explorerUrl, IS_TESTNET } from "@/lib/deployment";
import { shortAddress } from "@/lib/format";
import { cn } from "@/lib/utils";
import { walletInfo } from "@/lib/wallet/catalog";
import { useWallet, walletName } from "@/lib/wallet/context";

import { AddressAvatar } from "./AddressAvatar";
import { noteConnectOrigin } from "./WalletNotice";

/**
 * Connect, or the connected account with a small menu (copy, explorer, disconnect).
 *
 * Never a resting spinner: while the app checks whether the wallet already shares an address
 * (`restoring`), Connect is already offered and works. `compact` (the header) shortens it below
 * `sm`: "Connect", or the account's avatar alone. `inMenu` (the mobile menu's copy) gives it its own
 * test ids, so the header's stay unique.
 */
export function WalletButton({ className, block = false, compact = false, inMenu = false }: { className?: string; block?: boolean; compact?: boolean; inMenu?: boolean }) {
  const wallet = useWallet();
  const id = (name: string) => (inMenu ? `menu-${name}` : name);

  if (!wallet.address) {
    const connecting = wallet.status === "connecting";
    return (
      <Button
        onClick={() => {
          // The header's button (and its copy in the menu) gets the page-top notice; a button in the page explains beside itself.
          noteConnectOrigin(compact || inMenu ? "header" : "page");
          void wallet.connect();
        }}
        disabled={connecting}
        className={cn(block && "w-full", className)}
        data-testid={id(wallet.status === "restoring" ? "wallet-restoring" : "wallet-connect")}
      >
        {connecting ? <Spinner data-icon="inline-start" aria-hidden="true" /> : <WalletIcon data-icon="inline-start" aria-hidden="true" />}
        {connecting ? (
          <>
            <span className={cn(compact && "max-sm:hidden")}>Approve in your wallet…</span>
            {compact && <span className="sm:hidden">Approve…</span>}
          </>
        ) : (
          <>
            <span className={cn(compact && "max-sm:hidden")}>Connect wallet</span>
            {compact && <span className="sm:hidden">Connect</span>}
          </>
        )}
      </Button>
    );
  }

  const address = wallet.address;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="outline"
            className={cn("font-mono", block && "w-full justify-start", compact && "max-sm:px-3", className)}
            data-testid={id("wallet-account")}
            aria-label={`Wallet ${shortAddress(address)}${wallet.networkOk ? "" : ", on the wrong network"}: account menu`}
          />
        }
      >
        <AddressAvatar address={address} size={18} />
        <span translate="no" className={cn(compact && "max-sm:hidden")}>
          {shortAddress(address)}
        </span>
        {!wallet.networkOk && <span className="size-2 rounded-full bg-warning" aria-hidden="true" />}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        <DropdownMenuGroup>
          <DropdownMenuLabel className="flex flex-col gap-0.5">
            <span className="text-xs font-normal text-muted-foreground">{walletInfo(wallet.kind)?.label ?? walletName(wallet.kind)}</span>
            <span className="truncate font-mono text-xs" translate="no" title={address}>
              {shortAddress(address, 8)}
            </span>
            {wallet.capabilities?.network === "unknown" && (
              <span className="text-xs font-normal text-muted-foreground" data-testid="wallet-network-unknown">
                {walletName(wallet.kind)} does not report its network: keep it on {IS_TESTNET ? "Testnet" : "Mainnet"}.
              </span>
            )}
          </DropdownMenuLabel>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuItem onClick={() => void copyAddress(address)}>
            <CopyIcon aria-hidden="true" />
            Copy address
          </DropdownMenuItem>
          <DropdownMenuItem render={<a href={explorerUrl("account", address)} target="_blank" rel="noreferrer noopener" />}>
            <ArrowUpRightIcon aria-hidden="true" />
            View on Stellar Expert
          </DropdownMenuItem>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuItem onClick={wallet.disconnect} data-testid="wallet-disconnect">
            <LogOutIcon aria-hidden="true" />
            Disconnect
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Copy the address; a short toast confirms it (a trivial confirmation, so a toast is enough). */
async function copyAddress(address: string) {
  try {
    await navigator.clipboard.writeText(address);
    toast.add({ title: "Address copied", type: "success", timeout: 2500 });
  } catch {
    toast.add({ title: "Could not copy", description: "Select the address on Stellar Expert and copy it by hand.", type: "error" });
  }
}
