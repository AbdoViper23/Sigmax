/**
 * Message signatures (SEP-53) as wallets hand them back, normalised to one shape: the 64-byte
 * ed25519 signature as standard base64, and checked against the account before anything uses it.
 *
 * Freighter's `signMessage` (`@stellar/freighter-api` 6.x) answers `signedMessage` as a base64
 * string from wallet API version 4, and as a Node `Buffer` from version 3 (which arrives through
 * `postMessage` as a `Uint8Array` or as `{ type: "Buffer", data: number[] }`). Hex is accepted too.
 */

import { Keypair, Networks, TransactionBuilder } from "@stellar/stellar-sdk";

import { WalletError } from "./adapter";

const SIGNATURE_BYTES = 64;

/** Bytes as standard, padded base64. */
export function bytesToBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** Standard or url-safe base64 (padding optional) to bytes; throws on anything else. */
export function base64ToBytes(text: string): Uint8Array {
  const t = text.trim().replace(/-/g, "+").replace(/_/g, "/");
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(t)) throw new Error("not base64");
  const padded = t.padEnd(t.length + ((4 - (t.length % 4)) % 4), "=");
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** The bytes of a signature in any shape a wallet returns, or null when it is none of them. */
export function signatureBytes(raw: unknown): Uint8Array | null {
  let bytes: Uint8Array | null = null;
  if (raw instanceof Uint8Array) bytes = raw;
  else if (Array.isArray(raw) && raw.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) bytes = Uint8Array.from(raw as number[]);
  else if (raw && typeof raw === "object" && (raw as { type?: unknown }).type === "Buffer" && Array.isArray((raw as { data?: unknown }).data)) {
    return signatureBytes((raw as { data: unknown[] }).data);
  } else if (typeof raw === "string") {
    const t = raw.trim();
    if (/^[0-9a-fA-F]{128}$/.test(t)) bytes = Uint8Array.from(t.match(/../g)!.map((h) => parseInt(h, 16)));
    else {
      try {
        bytes = base64ToBytes(t);
      } catch {
        return null;
      }
    }
  }
  return bytes && bytes.length === SIGNATURE_BYTES ? Uint8Array.from(bytes) : null;
}

/** True when `signature` is `address`'s SEP-53 signature of `message`. */
export function verifySep53(address: string, message: string, signature: Uint8Array): boolean {
  try {
    return Keypair.fromPublicKey(address).verifyMessage(message, signature as Parameters<Keypair["verifyMessage"]>[1]);
  } catch {
    return false;
  }
}

/**
 * A wallet's answer as the 64-byte signature in standard base64, after checking it is `address`'s
 * SEP-53 signature of `message`. Throws a `WalletError` written for the user otherwise: a wrong
 * signature must never reach the relay or become a notebook key.
 */
export function checkedSignature(raw: unknown, message: string, address: string): string {
  const bytes = signatureBytes(raw);
  if (!bytes) throw new WalletError("The wallet returned a signature in a form Sigmax cannot read. Update the wallet, then try again.", "failed");
  if (!verifySep53(address, message, bytes)) {
    throw new WalletError("The wallet's signature does not match your address. Check that the wallet uses the connected account, then try again.", "failed");
  }
  return bytesToBase64(bytes);
}

/** Networks a wallet may have signed for instead, with the name the user knows. */
const OTHER_NETWORKS: readonly [string, string][] = [
  [Networks.PUBLIC, "Mainnet"],
  [Networks.TESTNET, "Testnet"],
  [Networks.FUTURENET, "Futurenet"],
];

/**
 * A `DecoratedSignature` field as bytes. Its shape differs across stellar-sdk versions: an XDR
 * accessor method (older), a wrapper `{ value: Uint8Array }` (17.x), or the bytes themselves.
 */
type Field = (() => Uint8Array) | { value: Uint8Array } | Uint8Array;
interface Accessors {
  hint: Field;
  signature: Field;
}
function field(s: Accessors, name: keyof Accessors): Uint8Array {
  const v = s[name];
  if (typeof v === "function") return Uint8Array.from(v.call(s));
  if (v instanceof Uint8Array) return Uint8Array.from(v);
  return Uint8Array.from(v.value);
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/** True when `tx` (parsed for some network) carries a valid signature of `address` over its hash. */
function signedBy(signedXdr: string, passphrase: string, address: string): boolean {
  const tx = TransactionBuilder.fromXDR(signedXdr, passphrase);
  const kp = Keypair.fromPublicKey(address);
  const hint = Uint8Array.from(kp.signatureHint());
  const hash = tx.hash();
  return tx.signatures.some((s) => {
    const sig = s as unknown as Accessors;
    return sameBytes(field(sig, "hint"), hint) && kp.verify(hash, Buffer.from(field(sig, "signature")));
  });
}

/**
 * A wallet's signed envelope, after checking it carries `address`'s signature for `passphrase`.
 * Wallets that do not take a network (LOBSTR, for one) may sign for Mainnet: that is caught here
 * and said plainly, instead of an opaque `tx_bad_auth` from the network after submitting.
 */
export function checkedTransaction(signedXdr: unknown, passphrase: string, address: string, wallet: string): string {
  if (typeof signedXdr !== "string" || !signedXdr) throw new WalletError(`${wallet} returned no signed transaction. Try again.`, "failed");
  let ok: boolean;
  try {
    ok = signedBy(signedXdr, passphrase, address);
  } catch {
    throw new WalletError(`${wallet} returned a transaction Sigmax cannot read. Update the wallet, then try again.`, "failed");
  }
  if (ok) return signedXdr;
  const target = OTHER_NETWORKS.find(([p]) => p === passphrase)?.[1] ?? "this network";
  for (const [other, label] of OTHER_NETWORKS) {
    if (other === passphrase) continue;
    try {
      if (signedBy(signedXdr, other, address)) {
        throw new WalletError(
          `${wallet} signed this transaction for Stellar ${label}, but Sigmax runs on ${target}, so the network would refuse it. Nothing was sent. Switch ${wallet} to ${target}, or connect a wallet that supports ${target}.`,
          "wrong-network",
        );
      }
    } catch (e) {
      if (e instanceof WalletError) throw e;
    }
  }
  throw new WalletError(`${wallet} did not sign with the connected account. Check that it uses the account shown in Sigmax, then try again.`, "failed");
}
