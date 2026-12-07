import type { Signer } from "@sigmax/stellar-client";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { deployment } from "@/lib/deployment";
import { errorMessage } from "@/lib/format";
import { readFlag, storageKeys, writeFlag } from "@/lib/storage";

import { WalletError, type WalletAdapter } from "./adapter";
import { WalletContext, type WalletState, type WalletStatus } from "./context";
import { freighterAdapter } from "./freighter";

/**
 * The wallet to use. In a development build a test bridge installed by the e2e harness wins; the
 * whole branch is compiled out of production builds (`import.meta.env.DEV` is `false` there).
 */
async function pickAdapter(): Promise<WalletAdapter> {
  if (import.meta.env.DEV) {
    const { testBridgeAdapter } = await import("./test-bridge");
    const bridge = testBridgeAdapter();
    if (bridge) return bridge;
  }
  return freighterAdapter;
}

export function WalletProvider({ children }: { children: ReactNode }) {
  const adapterRef = useRef<WalletAdapter | null>(null);
  const [kind, setKind] = useState<WalletState["kind"]>(null);
  const [address, setAddress] = useState<string | null>(null);
  const [status, setStatus] = useState<WalletStatus>("restoring");
  const [networkOk, setNetworkOk] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  /** Bumped by every connect and disconnect: a restore that answers later must not undo them. */
  const epoch = useRef(0);

  const checkNetwork = useCallback(async () => {
    const adapter = adapterRef.current;
    if (!adapter) return;
    const passphrase = await adapter.networkPassphrase().catch(() => null);
    setNetworkOk(passphrase === null || passphrase === deployment.networkPassphrase);
  }, []);

  // On load: pick the wallet, then reconnect silently unless the user chose "Disconnect".
  useEffect(() => {
    let live = true;
    void (async () => {
      const started = epoch.current;
      const adapter = await pickAdapter();
      if (!live) return;
      adapterRef.current ??= adapter;
      setKind(adapter.kind);
      const restored = readFlag(storageKeys.walletDisconnected) ? null : await adapter.restore().catch(() => null);
      // Connect is offered during the restore: if the user connected or disconnected meanwhile, keep that.
      if (!live || epoch.current !== started) return;
      setAddress(restored);
      setStatus(restored ? "connected" : "disconnected");
      if (restored) await checkNetwork();
    })();
    return () => {
      live = false;
    };
  }, [checkNetwork]);

  // When the user comes back to this tab (from the wallet, typically), re-read the network and the
  // account: they may have switched either in Varial. Cheaper than polling with WatchWalletChanges.
  useEffect(() => {
    if (!address) return;
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      void checkNetwork();
      void adapterRef.current
        ?.restore()
        .then((current) => {
          if (current && current !== address) setAddress(current);
        })
        .catch(() => undefined);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [address, checkNetwork]);

  const connect = useCallback(async () => {
    const mine = ++epoch.current;
    const adapter = adapterRef.current ?? (adapterRef.current = await pickAdapter());
    setKind(adapter.kind);
    setError(null);
    setUnavailable(false);
    setStatus("connecting");
    try {
      const a = await adapter.connect();
      if (epoch.current !== mine) return;
      writeFlag(storageKeys.walletDisconnected, false);
      setAddress(a);
      setStatus("connected");
      await checkNetwork();
    } catch (e) {
      if (epoch.current !== mine) return;
      setAddress(null);
      setStatus("disconnected");
      setError(errorMessage(e));
      setUnavailable(e instanceof WalletError && e.code === "unavailable");
    }
  }, [checkNetwork]);

  const disconnect = useCallback(() => {
    epoch.current++;
    // The leader's private session and notebook key end with the connection (`lib/session.ts`).
    if (address) window.dispatchEvent(new CustomEvent("sigmax:wallet-disconnect", { detail: address }));
    writeFlag(storageKeys.walletDisconnected, true);
    setAddress(null);
    setStatus("disconnected");
    setError(null);
    setNetworkOk(true);
  }, [address]);

  const signer = useMemo<Signer>(
    () => async (txXdr, networkPassphrase) => {
      const adapter = adapterRef.current;
      if (!adapter || !address) throw new WalletError("Connect your wallet first.", "failed");
      return adapter.sign(txXdr, networkPassphrase, address);
    },
    [address],
  );

  const signMessage = useCallback(
    async (message: string) => {
      const adapter = adapterRef.current;
      if (!adapter || !address) throw new WalletError("Connect your wallet first.", "failed");
      return adapter.signMessage(message, deployment.networkPassphrase, address);
    },
    [address],
  );

  const value = useMemo<WalletState>(
    () => ({ address, status, networkOk, error, unavailable, kind, connect, disconnect, signer, signMessage }),
    [address, status, networkOk, error, unavailable, kind, connect, disconnect, signer, signMessage],
  );

  return <WalletContext.Provider value={value}>{children}</WalletContext.Provider>;
}
