import type { Signer } from "@sigmax/stellar-client";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { DEMO } from "@/lib/demo/flag";
import { DemoWalletProvider } from "@/lib/demo/wallet";
import { deployment } from "@/lib/deployment";
import { errorMessage } from "@/lib/format";
import { readFlag, readText, storageKeys, writeFlag, writeText } from "@/lib/storage";

import { WalletError, type WalletAdapter, type WalletCapabilities } from "./adapter";
import { walletInfo, type WalletInfo } from "./catalog";
import { WalletContext, type WalletState, type WalletStatus } from "./context";
import { loadAdapter } from "./modules";

/**
 * In a development build, the e2e test bridge when the harness installed one; else null. The
 * whole branch is compiled out of production builds (`import.meta.env.DEV` is `false` there).
 */
async function testBridge(): Promise<WalletAdapter | null> {
  if (import.meta.env.DEV) {
    const { testBridgeAdapter } = await import("./test-bridge");
    return testBridgeAdapter();
  }
  return null;
}

/** The remembered wallet id, if it is still in the catalog. */
function rememberedWallet(): WalletInfo["id"] | null {
  return walletInfo(readText(storageKeys.walletId) as WalletInfo["id"])?.id ?? null;
}

/** The wallet provider: the demo build's "View as" wallet (`VITE_DEMO=1`), else the real wallets. */
export const WalletProvider = DEMO ? DemoWalletProvider : LiveWalletProvider;

function LiveWalletProvider({ children }: { children: ReactNode }) {
  const adapterRef = useRef<WalletAdapter | null>(null);
  /** The test bridge, once looked up (dev builds only). `undefined`: not looked up yet. */
  const bridgeRef = useRef<WalletAdapter | null | undefined>(undefined);
  const [kind, setKind] = useState<WalletState["kind"]>(null);
  const [capabilities, setCapabilities] = useState<WalletCapabilities | null>(null);
  const [address, setAddress] = useState<string | null>(null);
  const [status, setStatus] = useState<WalletStatus>("restoring");
  const [networkOk, setNetworkOk] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [pickerOpen, setPickerOpenState] = useState(false);
  const [lastUsed, setLastUsed] = useState<WalletInfo["id"] | null>(() => rememberedWallet());
  /** Bumped by every connect and disconnect: a restore that answers later must not undo them. */
  const epoch = useRef(0);

  const getBridge = useCallback(async () => {
    if (bridgeRef.current === undefined) bridgeRef.current = await testBridge();
    return bridgeRef.current;
  }, []);

  const checkNetwork = useCallback(async () => {
    const adapter = adapterRef.current;
    if (!adapter) return;
    const passphrase = await adapter.networkPassphrase().catch(() => null);
    setNetworkOk(passphrase === null || passphrase === deployment.networkPassphrase);
  }, []);

  const adopt = useCallback((adapter: WalletAdapter, a: string) => {
    adapterRef.current = adapter;
    setKind(adapter.id);
    setCapabilities(adapter.capabilities);
    setAddress(a);
    setStatus("connected");
  }, []);

  // On load: reconnect silently, unless the user chose "Disconnect". The test bridge (dev) wins;
  // else the wallet connected last time; else Varial, which the earlier app used and which can be
  // asked silently. Never prompts: a wallet that cannot answer silently restores its remembered address.
  useEffect(() => {
    let live = true;
    void (async () => {
      const started = epoch.current;
      const bridge = await getBridge();
      let restored: string | null = null;
      let adapter: WalletAdapter | null = null;
      if (!readFlag(storageKeys.walletDisconnected)) {
        try {
          adapter = bridge ?? (await loadAdapter(rememberedWallet() ?? "varial"));
          restored = await adapter.restore(readText(storageKeys.walletAddress));
        } catch {
          restored = null;
        }
      }
      // Connect is offered during the restore: if the user connected or disconnected meanwhile, keep that.
      if (!live || epoch.current !== started) return;
      if (adapter && restored) {
        adopt(adapter, restored);
        await checkNetwork();
      } else {
        setStatus("disconnected");
      }
    })();
    return () => {
      live = false;
    };
  }, [getBridge, adopt, checkNetwork]);

  // When the user comes back to this tab (from the wallet, typically), re-read the network and the
  // account: they may have switched either in the wallet. Cheaper than polling.
  useEffect(() => {
    if (!address) return;
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      void checkNetwork();
      void adapterRef.current
        ?.restore(address)
        .then((current) => {
          if (current && current !== address) {
            setAddress(current);
            if (adapterRef.current?.id !== "test") writeText(storageKeys.walletAddress, current);
          }
        })
        .catch(() => undefined);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [address, checkNetwork]);

  const run = useCallback(
    async (load: () => Promise<WalletAdapter>, tried: WalletState["kind"]) => {
      const mine = ++epoch.current;
      setKind(tried);
      setError(null);
      setUnavailable(false);
      setStatus("connecting");
      try {
        const adapter = await load();
        const a = await adapter.connect();
        if (epoch.current !== mine) return;
        writeFlag(storageKeys.walletDisconnected, false);
        if (adapter.id !== "test" && adapter.id !== "demo") {
          writeText(storageKeys.walletId, adapter.id);
          writeText(storageKeys.walletAddress, a);
          setLastUsed(adapter.id);
        }
        adopt(adapter, a);
        setPickerOpenState(false);
        await checkNetwork();
      } catch (e) {
        if (epoch.current !== mine) return;
        adapterRef.current = null;
        setAddress(null);
        setCapabilities(null);
        setStatus("disconnected");
        setError(errorMessage(e));
        // "Not installed" (with an install link) is for extensions; WalletConnect's message says what went wrong.
        setUnavailable(e instanceof WalletError && e.code === "unavailable" && walletInfo(tried)?.surface === "extension");
      }
    },
    [adopt, checkNetwork],
  );

  const connectWith = useCallback((id: WalletInfo["id"]) => run(() => loadAdapter(id), id), [run]);

  const connect = useCallback(async () => {
    const bridge = await getBridge();
    if (bridge) return run(async () => bridge, "test");
    setError(null);
    setUnavailable(false);
    setPickerOpenState(true);
  }, [getBridge, run]);

  const pairingRef = useRef(false);
  pairingRef.current = status === "connecting" && kind === "walletconnect";

  const setPickerOpen = useCallback((open: boolean) => {
    setPickerOpenState(open);
    // Closing the picker on WalletConnect's QR code stops waiting for a scan. An extension or
    // web wallet that is still asking keeps its prompt: approving it there still connects.
    if (!open && pairingRef.current) {
      epoch.current++;
      setStatus("disconnected");
      void import("./walletconnect").then((m) => m.cancelPairing()).catch(() => undefined);
    }
  }, []);

  const disconnect = useCallback(() => {
    epoch.current++;
    // The leader's private session and notebook key end with the connection (`lib/session.ts`).
    if (address) window.dispatchEvent(new CustomEvent("sigmax:wallet-disconnect", { detail: address }));
    void adapterRef.current?.disconnect?.().catch(() => undefined);
    writeFlag(storageKeys.walletDisconnected, true);
    writeText(storageKeys.walletAddress, null);
    setAddress(null);
    setCapabilities(null);
    setStatus("disconnected");
    setError(null);
    setNetworkOk(true);
  }, [address]);

  const signer = useMemo<Signer>(
    () => async (txXdr, networkPassphrase) => {
      const adapter = adapterRef.current;
      if (!adapter || !address) throw new WalletError("Connect your wallet first.", "failed");
      return adapter.signTransaction(txXdr, networkPassphrase, address);
    },
    [address],
  );

  const signMessage = useCallback(
    async (message: string) => {
      const adapter = adapterRef.current;
      if (!adapter || !address) throw new WalletError("Connect your wallet first.", "failed");
      try {
        return await adapter.signMessage(message, deployment.networkPassphrase, address);
      } finally {
        // WalletConnect learns what the phone wallet offers from the session: keep pages in step.
        setCapabilities(adapter.capabilities);
      }
    },
    [address],
  );

  const value = useMemo<WalletState>(
    () => ({
      address,
      status,
      networkOk,
      error,
      unavailable,
      kind,
      capabilities,
      connect,
      connectWith,
      pickerOpen,
      setPickerOpen,
      lastUsed,
      disconnect,
      signer,
      signMessage,
    }),
    [address, status, networkOk, error, unavailable, kind, capabilities, connect, connectWith, pickerOpen, setPickerOpen, lastUsed, disconnect, signer, signMessage],
  );

  return <WalletContext.Provider value={value}>{children}</WalletContext.Provider>;
}
