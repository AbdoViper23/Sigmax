import type { Signer } from "@sigmax/stellar-client";
import { createContext, useContext } from "react";

/**
 * `restoring`: checking on load whether the wallet already shares an address.
 * `disconnected`: no address; `connect()` asks the wallet.
 * `connecting`: waiting for the user to approve in the wallet.
 * `connected`: `address` is set and `signer` signs for it.
 */
export type WalletStatus = "restoring" | "disconnected" | "connecting" | "connected";

export interface WalletState {
  /** The connected account (G...), or null. */
  address: string | null;
  status: WalletStatus;
  /** False when the wallet reports a network other than the deployment's. True when it matches or cannot say. */
  networkOk: boolean;
  /** The last connection problem, written for the user (for example "No wallet found…"). */
  error: string | null;
  /** True when no wallet extension was found on the last connect attempt. */
  unavailable: boolean;
  /** Which wallet is behind `signer`: Varial (Freighter), or the dev-only test bridge. */
  kind: "freighter" | "test" | null;
  /** Ask the wallet for an address. Never throws: problems land in `error`. */
  connect: () => Promise<void>;
  /** Forget the address in this app. The wallet keeps its own permission. */
  disconnect: () => void;
  /** Signs for `address` through the wallet. Throws when no wallet is connected. */
  signer: Signer;
  /**
   * SEP-53 signature of `message` by `address`, as standard base64 of the 64 bytes, checked against
   * the address. Throws a `WalletError` when no wallet is connected, or the wallet refuses or fails.
   */
  signMessage: (message: string) => Promise<string>;
}

export const WalletContext = createContext<WalletState | null>(null);

/** The connected wallet's product name, for sentences such as "Open Varial"; `fallback` when unknown. */
export function walletName(kind: WalletState["kind"], fallback = "your wallet"): string {
  return kind === "freighter" ? "Varial" : kind === "test" ? "the test wallet" : fallback;
}

/** The wallet. Must be used under `WalletProvider`. */
export function useWallet(): WalletState {
  const w = useContext(WalletContext);
  if (!w) throw new Error("useWallet must be used inside <WalletProvider>");
  return w;
}
