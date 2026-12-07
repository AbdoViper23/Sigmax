/** What the wallet provider needs from a wallet: Varial (Freighter) in every build, the test bridge in dev. */
export interface WalletAdapter {
  readonly kind: "freighter" | "test";
  /** The address the wallet already shares with this site, without prompting; null when none. */
  restore(): Promise<string | null>;
  /** Ask the user to connect. Resolves to the address, or throws a `WalletError` that says what to do. */
  connect(): Promise<string>;
  /** Passphrase of the network the wallet is on, or null when it cannot say. */
  networkPassphrase(): Promise<string | null>;
  /** Sign a transaction envelope (base64 XDR) for `address`. Throws a `WalletError` on rejection. */
  sign(txXdr: string, networkPassphrase: string, address: string): Promise<string>;
  /**
   * Sign `message` for `address` as SEP-53 (`ed25519(sha256("Stellar Signed Message:\n" + message))`).
   * Resolves to the 64-byte signature as standard base64 (`signatureBase64`). Throws a `WalletError`
   * on rejection, on a wallet that cannot sign messages, or on a signature of another account.
   */
  signMessage(message: string, networkPassphrase: string, address: string): Promise<string>;
}

/** A wallet failure whose message is written for the user. */
export class WalletError extends Error {
  constructor(
    message: string,
    /** `unavailable`: no wallet extension in this browser. */
    readonly code: "unavailable" | "rejected" | "failed" = "failed",
  ) {
    super(message);
    this.name = "WalletError";
  }
}
