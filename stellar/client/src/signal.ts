/**
 * Sealed signal format, version 1 (must match `stellar/enclave/src/signal.rs`).
 *
 * The leader serializes the signal to JSON and seals the bytes to the enclave's registered
 * encryption key. On-chain the leader commits `inner = sha256(bytes)` and `sha256(ciphertext)`; the
 * Signal Registry stores the record under `signalCommitment(leader, inner)`, which binds the
 * commitment to the leader. The salt makes it hiding. The plaintext never leaves the leader's
 * browser except as ciphertext.
 */

import { sha256 } from "@noble/hashes/sha256";
import { concatBytes } from "@noble/hashes/utils";
import { Address, StrKey } from "@stellar/stellar-sdk";

import { bytesToHex, eciesEncrypt } from "./ecies.js";

export type SignalKind = "entry" | "close";

export interface SignalInput {
  kind: SignalKind;
  /** Leader account (G...). Must be the account that commits on-chain. */
  leader: string;
  /** Oracle ticker of the traded asset, e.g. `XLM`. */
  base: string;
  /** Oracle ticker of the funding asset, e.g. `USDC`. */
  quote: string;
  /** Entry: share of each vault's quote balance to spend. Close: share of base to sell. 1..=10000. */
  sizeBps: number;
  /** Private take-profit price (acted on from Tranche 2). */
  takeProfit?: string;
  /** Private stop-loss price (acted on from Tranche 2). */
  stopLoss?: string;
  /** Close only: hex commitment of the entry being closed. */
  entryRef?: string;
  /** Unix seconds; defaults to now. */
  ts?: number;
  /** 32 bytes hex; defaults to fresh random bytes. Tests pin it. */
  salt?: string;
}

const TICKER = /^[A-Z0-9]{1,12}$/;
const HEX32 = /^[0-9a-f]{64}$/;
const PRICE = /^\d+(\.\d+)?$/;

function randomHex32(): string {
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

/** Throw a readable error if `input` would be rejected by the enclave. */
export function validateSignal(input: SignalInput): void {
  if (input.kind !== "entry" && input.kind !== "close") throw new Error("kind must be entry or close");
  if (!StrKey.isValidEd25519PublicKey(input.leader)) throw new Error("leader must be a G... account");
  if (!TICKER.test(input.base) || !TICKER.test(input.quote) || input.base === input.quote) {
    throw new Error("base and quote must be two different uppercase tickers");
  }
  if (!Number.isInteger(input.sizeBps) || input.sizeBps < 1 || input.sizeBps > 10_000) {
    throw new Error("sizeBps must be an integer from 1 to 10000");
  }
  for (const [name, v] of [
    ["takeProfit", input.takeProfit],
    ["stopLoss", input.stopLoss],
  ] as const) {
    if (v !== undefined && (!PRICE.test(v) || !/[1-9]/.test(v) || v.length > 32)) {
      throw new Error(`${name} must be a positive decimal price`);
    }
  }
  if (input.kind === "close" && !(input.entryRef && HEX32.test(input.entryRef))) {
    throw new Error("a close signal needs entryRef: the entry's 32-byte hex commitment");
  }
  if (input.kind === "entry" && input.entryRef !== undefined) throw new Error("entryRef is for close signals only");
  if (input.salt !== undefined && !HEX32.test(input.salt)) throw new Error("salt must be 32 bytes of lowercase hex");
}

/** The exact JSON the enclave parses. Field order is fixed so the bytes are reproducible. */
export function encodeSignal(input: SignalInput): string {
  validateSignal(input);
  const o: Record<string, string | number> = {
    v: 1,
    kind: input.kind,
    leader: input.leader,
    base: input.base,
    quote: input.quote,
    size_bps: input.sizeBps,
  };
  if (input.takeProfit !== undefined) o.take_profit = input.takeProfit;
  if (input.stopLoss !== undefined) o.stop_loss = input.stopLoss;
  if (input.entryRef !== undefined) o.entry_ref = input.entryRef;
  o.salt = input.salt ?? randomHex32();
  o.ts = input.ts ?? Math.floor(Date.now() / 1000);
  return JSON.stringify(o);
}

/** Domain tag of a leader-bound signal commitment (`COMMIT_DOMAIN` in `sigmax-types`). */
export const COMMIT_DOMAIN = "SIGMAX/commit/v1";

/**
 * `sha256("SIGMAX/commit/v1" ‖ XDR(ScVal::Address(leader)) ‖ inner)`: the id the Signal Registry
 * stores a leader's commit under, and the id the relay, the enclave and the vault know the signal
 * by. `inner` is sha256 of the signal plaintext. Two leaders committing the same `inner` get two
 * different commitments.
 */
export function signalCommitment(leader: string, inner: Uint8Array): Uint8Array {
  if (inner.length !== 32) throw new Error("inner must be 32 bytes");
  return sha256(concatBytes(new TextEncoder().encode(COMMIT_DOMAIN), new Address(leader).toScVal().toXDR(), inner));
}

export interface PreparedSignal {
  /** sha256 of the plaintext: the `inner` argument of `SignalRegistry.commit`. */
  inner: Uint8Array;
  innerHex: string;
  /** sha256 of the ciphertext bytes: the `ciphertext_hash` argument of `SignalRegistry.commit`. */
  ciphertextHash: Uint8Array;
  ciphertextHashHex: string;
  /** `signalCommitment(leader, inner)`: the signal's id everywhere off-chain, and what `commit` returns. */
  commitment: Uint8Array;
  commitmentHex: string;
  /** ECIES ciphertext for the relay. */
  ciphertextHex: string;
}

const hex = (b: Uint8Array) => bytesToHex(b).slice(2);

/**
 * Serialize, commit and seal a signal in one step. The plaintext is not returned on purpose:
 * callers only ever handle the hashes, the commitment and the ciphertext.
 */
export function prepareSignal(input: SignalInput, enclaveEncryptionKey: Uint8Array | string): PreparedSignal {
  const plaintext = new TextEncoder().encode(encodeSignal(input));
  const inner = sha256(plaintext);
  const ciphertext = eciesEncrypt(enclaveEncryptionKey, plaintext);
  plaintext.fill(0);
  const ciphertextHash = sha256(ciphertext);
  const commitment = signalCommitment(input.leader, inner);
  return {
    inner,
    innerHex: hex(inner),
    ciphertextHash,
    ciphertextHashHex: hex(ciphertextHash),
    commitment,
    commitmentHex: hex(commitment),
    ciphertextHex: hex(ciphertext),
  };
}
