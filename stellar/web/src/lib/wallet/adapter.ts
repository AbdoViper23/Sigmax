/**
 * The one interface every wallet sits behind. Pages never see a wallet SDK: they use `useWallet()`
 * (context.ts), and the provider talks to a `WalletAdapter`. Today the adapters are the Stellar
 * Wallets Kit modules (kit.ts, modules.ts), WalletConnect (walletconnect.ts) and, in development
 * builds only, the e2e test bridge (test-bridge.ts). A future wallet, for example an embedded
 * wallet made at sign-in, is one more adapter: implement this interface, add its entry to the
 * catalog (catalog.ts) and its loader to modules.ts; no page changes.
 */

/** Every wallet the app can connect. `test` is the dev-only e2e bridge; `demo` the demo build's (`lib/demo/wallet.tsx`). */
export type WalletId = "varial" | "lobstr" | "xbull" | "albedo" | "hana" | "walletconnect" | "test" | "demo";

/**
 * What a wallet can do beyond signing transactions, so pages can say so before asking.
 *
 * `signMessage`: `yes` signs SEP-53 messages and Sigmax has checked it; `unverified` offers message
 * signing but Sigmax has not confirmed it is SEP-53 (every signature is checked against the
 * address, so a wrong one is refused with a plain message); `no` cannot sign messages at all.
 *
 * `network`: `reported` when the wallet tells which network it is on (wrong-network warning);
 * `unknown` when it does not (the app shows a Testnet note instead).
 */
export interface WalletCapabilities {
  signMessage: "yes" | "unverified" | "no";
  network: "reported" | "unknown";
}

export interface WalletAdapter {
  readonly id: WalletId;
  readonly capabilities: WalletCapabilities;
  /**
   * The address this wallet already shares with this site, WITHOUT prompting; null when none.
   * `remembered` is the address saved when the user last connected this wallet: wallets that
   * cannot be asked silently (LOBSTR, xBull, Albedo, Hana) restore it if the wallet is still there.
   */
  restore(remembered: string | null): Promise<string | null>;
  /** Ask the user to connect. Resolves to the address, or throws a `WalletError` that says what to do. */
  connect(): Promise<string>;
  /** Passphrase of the network the wallet is on, or null when it cannot say. */
  networkPassphrase(): Promise<string | null>;
  /**
   * Sign a transaction envelope (base64 XDR) for `address`. Resolves to the signed envelope after
   * checking it carries `address`'s signature for `networkPassphrase`. Throws a `WalletError`.
   */
  signTransaction(txXdr: string, networkPassphrase: string, address: string): Promise<string>;
  /**
   * Sign `message` for `address` as SEP-53 (`ed25519(sha256("Stellar Signed Message:\n" + message))`).
   * Resolves to the 64-byte signature as standard base64. Throws a `WalletError` on rejection, with
   * code `unsupported` on a wallet that cannot sign messages, or on a signature of another account.
   */
  signMessage(message: string, networkPassphrase: string, address: string): Promise<string>;
  /** End the wallet's own connection where it keeps one (WalletConnect sessions). Optional. */
  disconnect?(): Promise<void>;
}

/** A wallet failure whose message is written for the user. */
export class WalletError extends Error {
  constructor(
    message: string,
    /**
     * `unavailable`: the wallet is not installed or not reachable in this browser.
     * `rejected`: the user declined. `unsupported`: the wallet cannot do this (for example sign
     * messages). `wrong-network`: it signed for another network. `failed`: anything else.
     */
    readonly code: "unavailable" | "rejected" | "unsupported" | "wrong-network" | "failed" = "failed",
  ) {
    super(message);
    this.name = "WalletError";
  }
}
