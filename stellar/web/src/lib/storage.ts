/**
 * Small per-browser lists: vault addresses a follower opened, signal commitments a leader sent.
 * A convenience only; the chain and the relay stay the source of truth. These lists never hold a
 * signal's size, prices or pair (see `SentSignal` in lib/studio.ts). A leader's full signal details
 * live in the encrypted notebook (lib/notebook.ts); only while it cannot be saved do they wait in this
 * browser under `sigmax.notes.<address>`, on the leader's own device.
 *
 * Keys keep the Tranche 1 names so lists saved by the earlier app still load.
 */

export const storageKeys = {
  /** Vault addresses (C...) this browser knows for an owner. */
  vaults: (owner: string) => `sigmax.vaults.${owner}`,
  /** `SentSignal` records of a leader: commitment, kind, close link and outcome; never size, prices or pair. */
  signals: (leader: string) => `sigmax.signals.${leader}`,
  /** Set when the user chose "Disconnect": the app then does not reconnect the wallet on load. */
  walletDisconnected: "sigmax.wallet.disconnected",
  /** The wallet the user connected last (a catalog id, `lib/wallet/catalog.ts`), for silent reconnect. */
  walletId: "sigmax.wallet.id",
  /** The address that wallet shared, for wallets that cannot be asked again without a prompt. */
  walletAddress: "sigmax.wallet.address",
  /** The theme the user chose ("light" or "dark"); absent means follow the system. */
  theme: "sigmax.theme",
} as const;

export function loadList<T>(key: string): T[] {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? "[]") as unknown;
    return Array.isArray(v) ? (v as T[]) : [];
  } catch {
    return [];
  }
}

export function saveList<T>(key: string, list: T[]): void {
  try {
    localStorage.setItem(key, JSON.stringify(list));
  } catch {
    // Storage unavailable (private mode, quota): lists are a convenience only.
  }
}

export function readFlag(key: string): boolean {
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

export function writeFlag(key: string, on: boolean): void {
  try {
    if (on) localStorage.setItem(key, "1");
    else localStorage.removeItem(key);
  } catch {
    // ignore
  }
}

export function readText(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeText(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // ignore
  }
}
