/**
 * Message signatures (SEP-53) as wallets hand them back, normalised to one shape: the 64-byte
 * ed25519 signature as standard base64, and checked against the account before anything uses it.
 *
 * Freighter's `signMessage` (`@stellar/freighter-api` 6.x) answers `signedMessage` as a base64
 * string from wallet API version 4, and as a Node `Buffer` from version 3 (which arrives through
 * `postMessage` as a `Uint8Array` or as `{ type: "Buffer", data: number[] }`). Hex is accepted too.
 */

import { Keypair } from "@stellar/stellar-sdk";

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
