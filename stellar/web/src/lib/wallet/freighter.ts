/**
 * Varial (formerly Freighter) through `@stellar/freighter-api`, the wallet Tranche 1 ships with.
 * Same calls as the Tranche 1 app: `isConnected`, `getAddress`, `requestAccess`,
 * `getNetworkDetails`, `signTransaction`. Stellar Wallets Kit (xBull, LOBSTR, Albedo) arrives later.
 */

import { getAddress, getNetworkDetails, isConnected, requestAccess, signTransaction } from "@stellar/freighter-api";

import { WalletError, type WalletAdapter } from "./adapter";

export const INSTALL_URL = "https://www.freighter.app/";

export const freighterAdapter: WalletAdapter = {
  kind: "freighter",

  async restore() {
    const c = await isConnected();
    if (!c.isConnected) return null;
    const a = await getAddress();
    return a.address || null;
  },

  async connect() {
    const c = await isConnected();
    if (!c.isConnected) throw new WalletError("No wallet found. Install Varial (formerly Freighter), then reload this page.", "unavailable");
    const r = await requestAccess();
    if (r.error || !r.address) throw new WalletError(r.error?.message ?? "The wallet did not share an address. Try again and approve the request.", "rejected");
    return r.address;
  },

  async networkPassphrase() {
    const net = await getNetworkDetails();
    return net.error ? null : net.networkPassphrase;
  },

  async sign(txXdr, networkPassphrase, address) {
    const r = await signTransaction(txXdr, { networkPassphrase, address });
    if (r.error) throw new WalletError(r.error.message ?? "The wallet rejected the transaction.", "rejected");
    return r.signedTxXdr;
  },
};
