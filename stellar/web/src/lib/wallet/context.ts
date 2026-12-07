import type { Signer } from "@sigmax/stellar-client";
import { createContext, useContext } from "react";

import type { WalletCapabilities, WalletId } from "./adapter";
import { walletName as catalogName, type WalletInfo } from "./catalog";

/**
 * `restoring`: checking on load whether the wallet already shares an address.
 * `disconnected`: no address; `connect()` opens the wallet picker.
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
  /** The last connection problem, written for the user (for example "LOBSTR was not found…"). */
  error: string | null;
  /** True when the last connect failed because the wallet is not installed in this browser. */
  unavailable: boolean;
  /** Which wallet is connected, or was tried last (`error`); `test` is the dev-only bridge. */
  kind: WalletId | null;
  /** What the connected wallet can do (message signing, network report); null when none is connected. */
  capabilities: WalletCapabilities | null;
  /**
   * Start connecting: opens the wallet picker. (In a development build with the e2e test bridge
   * installed, connects the bridge directly.) Never throws: problems land in `error`.
   */
  connect: () => Promise<void>;
  /** Connect one wallet from the picker. Never throws: problems land in `error`. */
  connectWith: (id: WalletInfo["id"]) => Promise<void>;
  /** Whether the wallet picker is open, and a way to open or close it. */
  pickerOpen: boolean;
  setPickerOpen: (open: boolean) => void;
  /** The wallet the user connected last time (first in the picker), or null. */
  lastUsed: WalletInfo["id"] | null;
  /** Forget the address in this app. The wallet keeps its own permission (WalletConnect sessions end). */
  disconnect: () => void;
  /** Signs for `address` through the wallet. Throws when no wallet is connected. */
  signer: Signer;
  /**
   * SEP-53 signature of `message` by `address`, as standard base64 of the 64 bytes, checked against
   * the address. Throws a `WalletError` when no wallet is connected, or the wallet refuses, fails,
   * or cannot sign messages (code `unsupported`; see `capabilities.signMessage`).
   */
  signMessage: (message: string) => Promise<string>;
}

export const WalletContext = createContext<WalletState | null>(null);

/** A wallet's product name, for sentences such as "Open LOBSTR"; `fallback` when unknown. */
export function walletName(kind: WalletState["kind"], fallback = "your wallet"): string {
  return catalogName(kind, fallback);
}

/** The wallet. Must be used under `WalletProvider`. */
export function useWallet(): WalletState {
  const w = useContext(WalletContext);
  if (!w) throw new Error("useWallet must be used inside <WalletProvider>");
  return w;
}
