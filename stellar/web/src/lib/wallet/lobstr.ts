/**
 * LOBSTR as a kit-shaped module, on `@lobstrco/signer-extension-api` 3.x.
 *
 * Stellar Wallets Kit 2.8.0 has a LOBSTR module, but it pins the extension API at 2.0.0. LOBSTR's
 * 3.0.0 release notes say current extensions mint an opaque, origin-scoped connection reference
 * and refuse older pages' connections with "Reconnect the wallet to continue"
 * (https://github.com/Lobstrco/signer-extension-api, CHANGELOG 3.0.0), so the older bundle may not
 * work with today's extension. This module is the kit's LOBSTR module, call for call, on 3.0.0.
 *
 * What LOBSTR does not do: it takes no network passphrase and does not report a network (its API
 * knows only "stellar"); signing happens in the LOBSTR phone app. `checkedTransaction` therefore
 * checks every signed envelope against the Testnet hash before Sigmax submits it.
 */

import { getPublicKey, isConnected, signMessage, signTransaction } from "@lobstrco/signer-extension-api";

import type { KitModule } from "./kit";

export const lobstrModule: KitModule = {
  isAvailable: () => isConnected(),
  getAddress: async () => ({ address: await getPublicKey() }),
  signTransaction: async (xdr) => ({ signedTxXdr: await signTransaction(xdr) }),
  signMessage: async (message) => {
    const r = await signMessage(message);
    if (!r) throw new Error("Sign failed");
    return r;
  },
  getNetwork: () => Promise.reject({ code: -3, message: "LOBSTR does not report its network" }),
};

/**
 * The extension lost this tab's connection (a new tab: LOBSTR keeps it in sessionStorage; or the
 * reference was revoked). Connecting again recovers it.
 */
export function lobstrNeedsReconnect(e: unknown): boolean {
  const m = e instanceof Error ? e.message : typeof e === "string" ? e : "";
  return m === "The connection key is missing" || m === "Reconnect the wallet to continue";
}
