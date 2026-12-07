/**
 * The demo build's wallet. "View as" in the demo banner picks who is connected: nobody (a visitor),
 * the demo follower, the featured leader or the admin. Message signing (the private sessions and
 * the notebook key) really signs, with the demo account's own key, so the app's checks pass with
 * no prompt. Transactions are never signed: the signer says "Disabled in the demo.".
 *
 * The choice lives in this tab's sessionStorage. Connect picks the follower; Disconnect goes back
 * to the visitor, so the banner and the header always agree.
 */

import type { Signer } from "@sigmax/stellar-client";
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore, type ReactNode } from "react";

import { WalletError } from "../wallet/adapter";
import { WalletContext, type WalletState } from "../wallet/context";
import { DEMO_DISABLED, demoBlocked } from "./blocked";
import { DEMO_ROLES, demoAddressFor, type DemoRole } from "./data";
import { demoSignMessage } from "./relay";

const ROLE_KEY = "sigmax.demo.role";
const listeners = /* @__PURE__ */ new Set<() => void>();

/** The "View as" choice of this tab; a visitor until one is made. */
function demoRole(): DemoRole {
  try {
    const v = sessionStorage.getItem(ROLE_KEY);
    return DEMO_ROLES.includes(v as DemoRole) ? (v as DemoRole) : "visitor";
  } catch {
    return "visitor";
  }
}

export function setDemoRole(role: DemoRole): void {
  try {
    sessionStorage.setItem(ROLE_KEY, role);
  } catch {
    // No sessionStorage: the choice lasts until the page reloads.
  }
  for (const l of listeners) l();
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export const useDemoRole = (): DemoRole => useSyncExternalStore(subscribe, demoRole, () => "visitor");

/** Fired as the wallet provider does on Disconnect, so the previous address's private session ends. */
const WALLET_DISCONNECT_EVENT = "sigmax:wallet-disconnect";

export function DemoWalletProvider({ children }: { children: ReactNode }) {
  const role = useDemoRole();
  const address = demoAddressFor(role);
  const previous = useRef(address);

  // Another role is another wallet: the last one's private views close, as on Disconnect.
  useEffect(() => {
    const last = previous.current;
    previous.current = address;
    if (last && last !== address) window.dispatchEvent(new CustomEvent(WALLET_DISCONNECT_EVENT, { detail: last }));
  }, [address]);

  const connect = useCallback(async () => setDemoRole("follower"), []);
  const disconnect = useCallback(() => setDemoRole("visitor"), []);
  const signer = useMemo<Signer>(
    () => async () => {
      demoBlocked();
      throw new WalletError(DEMO_DISABLED, "unsupported");
    },
    [],
  );
  const signMessage = useCallback(
    async (message: string) => {
      if (!address) throw new WalletError("Connect your wallet first.", "failed");
      return demoSignMessage(address, message);
    },
    [address],
  );

  const value = useMemo<WalletState>(
    () => ({
      address,
      status: address ? "connected" : "disconnected",
      networkOk: true,
      error: null,
      unavailable: false,
      kind: address ? "demo" : null,
      capabilities: address ? { signMessage: "yes", network: "reported" } : null,
      connect,
      connectWith: connect,
      pickerOpen: false,
      setPickerOpen: () => undefined,
      lastUsed: null,
      disconnect,
      signer,
      signMessage,
    }),
    [address, connect, disconnect, signer, signMessage],
  );

  return <WalletContext.Provider value={value}>{children}</WalletContext.Provider>;
}
