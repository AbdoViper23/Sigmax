/**
 * Loads a wallet's adapter on demand, so the main bundle carries no wallet SDK: each module is its
 * own chunk, fetched when the picker opens (to detect it) or when the user connects it.
 *
 * Kit modules are imported one by one from their own entry points
 * (`@creit.tech/stellar-wallets-kit/modules/<wallet>`), never from `/sdk` or `modules/utils`:
 * those pull in the kit's modal (Twind styles) and every wallet's SDK.
 *
 * A new wallet (for example an embedded wallet made at sign-in) is one more case here and one more
 * catalog entry; pages do not change.
 */

import type { WalletAdapter } from "./adapter";
import { walletInfo, type WalletInfo } from "./catalog";
import { kitAdapter, type KitModule } from "./kit";

type KitWalletId = Exclude<WalletInfo["id"], "walletconnect">;

async function kitModule(id: KitWalletId): Promise<KitModule> {
  switch (id) {
    case "varial":
      return new (await import("@creit.tech/stellar-wallets-kit/modules/varial")).VarialModule();
    case "lobstr":
      return (await import("./lobstr")).lobstrModule;
    case "xbull":
      return new (await import("@creit.tech/stellar-wallets-kit/modules/xbull")).xBullModule();
    case "albedo":
      return new (await import("@creit.tech/stellar-wallets-kit/modules/albedo")).AlbedoModule();
    case "hana":
      return new (await import("@creit.tech/stellar-wallets-kit/modules/hana")).HanaModule();
  }
}

const cache = new Map<WalletInfo["id"], Promise<WalletAdapter>>();

/**
 * The adapter for a catalog wallet, loaded once. The picker preloads every adapter when it opens
 * (`preloadAdapters`), so a tap reaches the wallet without waiting for a chunk: Albedo and the
 * xBull web wallet open a window, which browsers allow only close to the tap.
 */
export function loadAdapter(id: WalletInfo["id"]): Promise<WalletAdapter> {
  let p = cache.get(id);
  if (!p) {
    p = createAdapter(id);
    cache.set(id, p);
    p.catch(() => cache.delete(id));
  }
  return p;
}

/** Load every listed wallet's adapter in the background (WalletConnect only when `walletConnect`). */
export function preloadAdapters(walletConnect: boolean): void {
  for (const id of ["varial", "lobstr", "xbull", "albedo", "hana"] as const) void loadAdapter(id).catch(() => undefined);
  if (walletConnect) void loadAdapter("walletconnect").catch(() => undefined);
}

async function createAdapter(id: WalletInfo["id"]): Promise<WalletAdapter> {
  const info = walletInfo(id)!;
  if (id === "walletconnect") return (await import("./walletconnect")).walletConnectAdapter(info);
  const module = await kitModule(id);
  if (id === "varial") return kitAdapter(info, module, { silentAddress: true });
  if (id === "lobstr") return kitAdapter(info, module, { reconnectOn: (await import("./lobstr")).lobstrNeedsReconnect });
  return kitAdapter(info, module);
}

declare global {
  interface Window {
    xBullSDK?: unknown;
  }
}

/**
 * Whether a wallet is there, without prompting, for the picker. Extensions are asked (Varial,
 * LOBSTR: up to 2 s) or looked up (Hana); xBull counts as found when its extension is; Albedo and
 * WalletConnect need nothing installed.
 */
export async function detectWallet(id: WalletInfo["id"], timeoutMs = 2_500): Promise<boolean> {
  if (id === "albedo" || id === "walletconnect") return true;
  if (id === "xbull") return typeof window !== "undefined" && !!window.xBullSDK;
  try {
    const module = await kitModule(id);
    return await Promise.race([module.isAvailable().catch(() => false), new Promise<boolean>((r) => setTimeout(() => r(false), timeoutMs))]);
  } catch {
    return false;
  }
}
