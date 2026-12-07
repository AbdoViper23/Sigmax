/**
 * The wallets the picker offers, what each can do in Sigmax, and the picker's ordering. Pure data
 * and logic: no wallet SDK is imported here (modules.ts loads them), so this file is cheap and
 * unit-tested (test/wallet.test.ts).
 *
 * Capabilities were checked against each Stellar Wallets Kit module (2.8.0) and the wallets' own
 * APIs (December 2026); see `stellar/README.md` ("Wallets") for the sources.
 */

import type { WalletCapabilities, WalletId } from "./adapter";

/**
 * `extension`: a browser extension that must be installed (detected or not).
 * `web`: works without installing anything; opens the wallet's own window (Albedo; xBull without
 * its extension). `phone`: a phone wallet over WalletConnect (QR code).
 */
export type WalletSurface = "extension" | "web" | "phone";

export interface WalletInfo {
  id: Exclude<WalletId, "test" | "demo">;
  /** Short product name for sentences ("Open LOBSTR"). */
  name: string;
  /** Name in the picker, with a former name where people may know it by that. */
  label: string;
  surface: WalletSurface;
  /** Self-hosted icon (public/wallets), so the CSP needs no image origin. */
  icon: string;
  /** Where to get the wallet. */
  installUrl: string;
  capabilities: WalletCapabilities;
  /** One plain line shown under the name in the picker. */
  note: string;
}

export const WALLETS: readonly WalletInfo[] = [
  {
    id: "varial",
    name: "Varial",
    label: "Varial (formerly Freighter)",
    surface: "extension",
    icon: "/wallets/varial.png",
    installUrl: "https://varialwallet.com/",
    capabilities: { signMessage: "yes", network: "reported" },
    note: "Browser extension. Signs everything Sigmax needs, private views included.",
  },
  {
    id: "lobstr",
    name: "LOBSTR",
    label: "LOBSTR",
    surface: "extension",
    icon: "/wallets/lobstr.png",
    installUrl: "https://chromewebstore.google.com/detail/lobstr/ldiagbjmlmjiieclmdkagofdjcgodjle",
    capabilities: { signMessage: "unverified", network: "unknown" },
    note: "Extension; you approve in the LOBSTR phone app. LOBSTR does not say it supports Testnet, so Testnet transactions may be refused.",
  },
  {
    id: "xbull",
    name: "xBull",
    label: "xBull",
    surface: "web",
    icon: "/wallets/xbull.png",
    installUrl: "https://xbull.app/",
    capabilities: { signMessage: "unverified", network: "unknown" },
    note: "Browser extension, or the xBull web wallet in a new window.",
  },
  {
    id: "albedo",
    name: "Albedo",
    label: "Albedo",
    surface: "web",
    icon: "/wallets/albedo.png",
    installUrl: "https://albedo.link/",
    capabilities: { signMessage: "no", network: "unknown" },
    note: "Web wallet in a new window. Cannot open private views (no message signing).",
  },
  {
    id: "hana",
    name: "Hana",
    label: "Hana Wallet",
    surface: "extension",
    icon: "/wallets/hana.png",
    installUrl: "https://hanawallet.io/",
    capabilities: { signMessage: "unverified", network: "unknown" },
    note: "Browser extension.",
  },
  {
    id: "walletconnect",
    name: "WalletConnect",
    label: "WalletConnect",
    surface: "phone",
    icon: "/wallets/walletconnect.png",
    installUrl: "https://walletconnect.network/",
    capabilities: { signMessage: "unverified", network: "unknown" },
    note: "Scan a QR code with a phone wallet that supports Stellar Testnet over WalletConnect.",
  },
];

/** The wallets that confirmedly sign messages (SEP-53), for "use X instead" sentences. */
export const MESSAGE_SIGNERS: readonly WalletInfo[] = WALLETS.filter((w) => w.capabilities.signMessage === "yes");

export function walletInfo(id: WalletId | null | undefined): WalletInfo | null {
  return WALLETS.find((w) => w.id === id) ?? null;
}

/** The product name of a wallet for sentences such as "Open LOBSTR"; `fallback` when unknown. */
export function walletName(id: WalletId | null | undefined, fallback = "your wallet"): string {
  if (id === "test") return "the test wallet";
  if (id === "demo") return "the demo wallet";
  return walletInfo(id)?.name ?? fallback;
}

/** "Varial (formerly Freighter)" or "Varial (formerly Freighter) or X": the wallets that sign messages. */
export function messageSignerNames(): string {
  const names = MESSAGE_SIGNERS.map((w) => w.label);
  return names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}`;
}

// -- the picker -----------------------------------------------------------------------------------

/**
 * Per wallet, what the browser shows: `detected` (extension found), `missing` (extension not
 * found), `ready` (a web or phone wallet: nothing to install), `checking` (not answered yet).
 */
export type Availability = "detected" | "missing" | "ready" | "checking";

export interface PickerEntry {
  info: WalletInfo;
  availability: Availability;
  /** The wallet the user connected last time. */
  lastUsed: boolean;
}

/** Order: last used, then found extensions, then wallets that need nothing installed, then the rest. */
const RANK: Record<Availability, number> = { detected: 0, ready: 1, checking: 2, missing: 3 };

/**
 * The picker's list. `detected[id]`: true when the wallet answered (extension found, or xBull's
 * extension present), false when it did not, undefined while checking. WalletConnect is listed
 * only when `walletConnect` (a project ID is configured). Stable within a rank (catalog order).
 */
export function pickerEntries(
  detected: Partial<Record<WalletInfo["id"], boolean>>,
  opts: { walletConnect: boolean; lastUsed?: string | null },
): PickerEntry[] {
  const entries = WALLETS.filter((w) => w.id !== "walletconnect" || opts.walletConnect).map((info): PickerEntry => {
    const found = detected[info.id];
    let availability: Availability;
    if (info.surface === "extension") availability = found === undefined ? "checking" : found ? "detected" : "missing";
    // xBull and Albedo work without an install; xBull's extension, when found, ranks with the others.
    else availability = info.id === "xbull" && found ? "detected" : "ready";
    return { info, availability, lastUsed: info.id === opts.lastUsed };
  });
  return entries
    .map((e, i) => ({ e, i }))
    .sort((a, b) => Number(b.e.lastUsed) - Number(a.e.lastUsed) || RANK[a.e.availability] - RANK[b.e.availability] || a.i - b.i)
    .map(({ e }) => e);
}

/** True when choosing this entry can connect right now (an extension not found cannot). */
export function canConnect(entry: PickerEntry): boolean {
  return entry.availability !== "missing";
}
