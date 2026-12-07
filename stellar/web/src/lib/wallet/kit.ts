/**
 * A Stellar Wallets Kit module as a `WalletAdapter`.
 *
 * The kit (`@creit.tech/stellar-wallets-kit`) ships one module per wallet, each implementing the
 * kit's `ModuleInterface` (SEP-43 shaped: `isAvailable`, `getAddress`, `signTransaction`,
 * `signMessage`, `getNetwork`). Sigmax drives the modules directly and never imports the kit's
 * `StellarWalletsKit` class or its modal: those load the kit's Twind styles, which insert a
 * `<style>` element that the production CSP (`style-src 'self'`) refuses. The picker is ours
 * (components/sigmax/WalletPicker.tsx).
 *
 * `KitModule` is the part of `ModuleInterface` used here, so tests pass plain objects.
 */

import { WalletError, type WalletAdapter } from "./adapter";
import { messageSignerNames, type WalletInfo } from "./catalog";
import { checkedSignature, checkedTransaction } from "./signature";

export interface KitModule {
  isAvailable(): Promise<boolean>;
  getAddress(params?: { skipRequestAccess?: boolean }): Promise<{ address: string }>;
  signTransaction(xdr: string, opts?: { networkPassphrase?: string; address?: string }): Promise<{ signedTxXdr: string; signerAddress?: string }>;
  signMessage(message: string, opts?: { networkPassphrase?: string; address?: string }): Promise<{ signedMessage: unknown; signerAddress?: string }>;
  getNetwork(): Promise<{ network: string; networkPassphrase: string }>;
  disconnect?(): Promise<void>;
}

export interface KitAdapterOptions {
  /** The module answers `getAddress({ skipRequestAccess: true })` without a prompt (Varial). */
  silentAddress?: boolean;
  /**
   * The wallet lost this tab's connection and connecting again recovers it (LOBSTR keeps its
   * connection in sessionStorage, so a new tab must connect before it signs). On such an error the
   * adapter connects once more, checks the address, and retries.
   */
  reconnectOn?: (e: unknown) => boolean;
  /** How long `isAvailable` may take before the wallet counts as absent. Default 2.5 s. */
  availabilityTimeoutMs?: number;
}

/** The message of a kit error (`{ code, message }`), an `Error`, or a string. */
export function kitErrorMessage(e: unknown): string {
  if (typeof e === "string") return e;
  if (e && typeof e === "object") {
    const inner = (e as { error?: unknown }).error;
    if (inner && typeof inner === "object" && typeof (inner as { message?: unknown }).message === "string") return (inner as { message: string }).message;
    if (typeof (e as { message?: unknown }).message === "string") return (e as { message: string }).message;
  }
  return "";
}

const REJECTED = /reject|declin|denied|cancel|closed by the user|user closed/i;

/** A kit error as a `WalletError` written for the user. */
export function toWalletError(e: unknown, wallet: string, action: string): WalletError {
  if (e instanceof WalletError) return e;
  const message = kitErrorMessage(e);
  const code = e && typeof e === "object" ? (e as { code?: unknown }).code : undefined;
  if (code === -4 || REJECTED.test(message)) return new WalletError(`You declined in ${wallet}. Nothing was signed.`, "rejected");
  if (/timed out/i.test(message)) return new WalletError(`${wallet} did not answer in time. Open ${wallet}, then try again.`, "failed");
  return new WalletError(message ? `${wallet} could not ${action}: ${message}` : `${wallet} could not ${action}. Try again.`, "failed");
}

function withTimeout<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(fallback), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      () => {
        clearTimeout(t);
        resolve(fallback);
      },
    );
  });
}

export function kitAdapter(info: WalletInfo, module: KitModule, opts: KitAdapterOptions = {}): WalletAdapter {
  const name = info.name;
  const available = () => withTimeout(Promise.resolve().then(() => module.isAvailable()), opts.availabilityTimeoutMs ?? 2_500, false);

  const connect = async (): Promise<string> => {
    if (!(await available())) {
      throw new WalletError(
        info.surface === "extension" ? `${info.label} was not found in this browser. Install it, then reload this page.` : `${name} is not reachable right now. Try again.`,
        "unavailable",
      );
    }
    let address: string;
    try {
      ({ address } = await module.getAddress());
    } catch (e) {
      throw toWalletError(e, name, "share an address");
    }
    if (!address) throw new WalletError(`${name} did not share an address. Try again and approve the request.`, "rejected");
    return address;
  };

  /** Run `fn`; on a lost connection (`reconnectOn`), connect again, check the account, retry once. */
  const recovering = async <T>(address: string, fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (e) {
      if (!opts.reconnectOn?.(e)) throw e;
      const again = await connect();
      if (again !== address) throw new WalletError(`${name} is now on another account. Switch it back to the connected account, or disconnect and connect again.`, "failed");
      return fn();
    }
  };

  return {
    id: info.id,
    capabilities: info.capabilities,

    async restore(remembered) {
      if (!(await available())) return null;
      if (opts.silentAddress) {
        try {
          const { address } = await module.getAddress({ skipRequestAccess: true });
          return address || null;
        } catch {
          return null;
        }
      }
      // No silent read: trust the address the user connected last time, while the wallet is there.
      return remembered;
    },

    connect,

    async networkPassphrase() {
      if (info.capabilities.network !== "reported") return null;
      try {
        return (await module.getNetwork()).networkPassphrase || null;
      } catch {
        return null;
      }
    },

    async signTransaction(txXdr, networkPassphrase, address) {
      let signed: string;
      try {
        signed = await recovering(address, async () => (await module.signTransaction(txXdr, { networkPassphrase, address })).signedTxXdr);
      } catch (e) {
        throw toWalletError(e, name, "sign the transaction");
      }
      return checkedTransaction(signed, networkPassphrase, address, name);
    },

    async signMessage(message, networkPassphrase, address) {
      if (info.capabilities.signMessage === "no") {
        throw new WalletError(
          `${name} cannot sign messages, so it cannot open private views. Your funds and trades are not affected. To open them, connect the same account with ${messageSignerNames()}.`,
          "unsupported",
        );
      }
      let r: { signedMessage: unknown; signerAddress?: string };
      try {
        r = await recovering(address, () => module.signMessage(message, { networkPassphrase, address }));
      } catch (e) {
        throw toWalletError(e, name, "sign the message");
      }
      if (r.signerAddress && r.signerAddress !== address) {
        throw new WalletError(`${name} signed with another account. Switch it to the connected account, then try again.`, "failed");
      }
      try {
        return checkedSignature(r.signedMessage, message, address);
      } catch (e) {
        if (info.capabilities.signMessage !== "unverified") throw e;
        // A wallet whose message format Sigmax has not confirmed: say it is the format, not the user.
        throw new WalletError(
          `${name} signed, but not as a Stellar signed message (SEP-53) that Sigmax can check, so private views cannot open with ${name}. Your funds and trades are not affected. To open them, connect the same account with ${messageSignerNames()}.`,
          "unsupported",
        );
      }
    },

    disconnect: module.disconnect ? () => module.disconnect!() : undefined,
  };
}
