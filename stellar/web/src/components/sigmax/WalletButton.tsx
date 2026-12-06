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
import { explorerUrl } from "@/lib/deployment";
import { shortAddress } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useWallet } from "@/lib/wallet/context";

import { AddressAvatar } from "./AddressAvatar";

/** Connect, or the connected account with a small menu (copy, explorer, disconnect). */
export function WalletButton({ className, block = false }: { className?: string; block?: boolean }) {
  const wallet = useWallet();

  if (wallet.status === "restoring") {
    return (
      <Button variant="outline" disabled className={cn(block && "w-full", className)}>
        <Spinner data-icon="inline-start" aria-hidden="true" />
        Checking wallet…
      </Button>
    );
  }

  if (!wallet.address) {
    const connecting = wallet.status === "connecting";
    return (
      <Button onClick={() => void wallet.connect()} disabled={connecting} className={cn(block && "w-full", className)} data-testid="wallet-connect">
        {connecting ? <Spinner data-icon="inline-start" aria-hidden="true" /> : <WalletIcon data-icon="inline-start" aria-hidden="true" />}
        {connecting ? "Approve in your wallet…" : "Connect wallet"}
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
            className={cn("font-mono", block && "w-full justify-start", className)}
            data-testid="wallet-account"
            aria-label={`Wallet ${shortAddress(address)}: account menu`}
          />
        }
      >
        <AddressAvatar address={address} size={18} />
        <span translate="no">{shortAddress(address)}</span>
        {!wallet.networkOk && <span className="size-2 rounded-full bg-warning" aria-hidden="true" />}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        <DropdownMenuGroup>
          <DropdownMenuLabel className="flex flex-col gap-0.5">
            <span className="text-xs font-normal text-muted-foreground">{wallet.kind === "test" ? "Test wallet (development)" : "Varial (Freighter)"}</span>
            <span className="truncate font-mono text-xs" translate="no" title={address}>
              {shortAddress(address, 8)}
            </span>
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
