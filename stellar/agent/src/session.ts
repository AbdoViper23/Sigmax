/**
 * Sessions: any account proves control of its address by signing a relay-issued challenge with its
 * wallet (SEP-53, `signMessage`), and gets a short-lived bearer token. The token names the address
 * and nothing else: each route checks the role it needs against that address, as a leader (its
 * open positions, its notebook, the full record of its own signal runs) or as a vault's owner now
 * (the vault's open trades and outcomes, recording an exit; see `read-api.ts`, `exits.ts`).
 *
 *   POST /sessions/:address/challenge  -> { message, expiresAt }
 *   POST /sessions/:address             { message, signature } -> { token, expiresAt }
 *   then `Authorization: Bearer <token>` on the routes that need it.
 *
 * `POST /leaders/:address/session/challenge` and `POST /leaders/:address/session` are the same
 * routes under their first names, kept for web apps that still call them; they issue the same
 * challenge (first line `Sigmax session`).
 *
 * SEP-53 (Sign and Verify Messages): the wallet signs `sha256("Stellar Signed Message:\n" + message)`
 * with the account's ed25519 key, the message taken as its UTF-8 bytes. The relay checks it with
 * `Keypair.verifyMessage` of `@stellar/stellar-sdk`, the SDK's SEP-53 implementation.
 * `signature` is the 64-byte signature as base64 (what Freighter's `signMessage` returns as
 * `signedMessage` from API version 4, the one `@stellar/freighter-api` 6.x speaks), or as hex; a
 * wallet that hands back bytes (Freighter's API version 3 gave a Buffer) must be base64-encoded first.
 *
 * The challenge is plain ASCII lines: a fixed first line (`CHALLENGE_HEADER`), the address, the web
 * app's origin and the relay's own (both from configuration, never from the request), the network,
 * a 32-byte random nonce and the expiry, five minutes ahead. The relay accepts only a message it
 * issued, unexpired, for the same address, and only once (any attempt uses it up); it keeps at most
 * `maxChallenges` pending.
 *
 * The token is `v1.<payload>.<mac>`, base64url: the payload is JSON `{ a: address, e: expiry ms,
 * n: random }` and the mac its HMAC-SHA256 under a key drawn at start and held only in memory, so a
 * restart signs everyone out (they sign a new challenge). Tokens last 12 hours and cannot be
 * revoked before; they carry no permission but reading the address's own data and recording its
 * own vaults' exits. Only G... accounts can sign in: a vault owned by a contract (C...) has no
 * session, so its open trades are served to no one.
 *
 * Notebook key. The leader's signal notes are encrypted in the browser under a key derived from the
 * wallet's signature of `notebookKeyMessage(address, network)`: ed25519 signatures are
 * deterministic, so every device with the wallet derives the same key, and the relay never sees it.
 * That message has a different first line from every challenge, so a session signature can never
 * stand in for the key; and the web app must refuse to sign, as a challenge, any message that does
 * not start with `CHALLENGE_HEADER` (a relay that sent the notebook message as a "challenge" would
 * otherwise get the key).
 */

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

import { Keypair, StrKey } from "@stellar/stellar-sdk";

/** First line of every session challenge. */
export const CHALLENGE_HEADER = "Sigmax session";
/** First line of the notebook key message: never a challenge's. */
export const NOTEBOOK_HEADER = "Sigmax notebook key v1";

const CHALLENGE_TTL_MS = 5 * 60_000;
const SESSION_TTL_MS = 12 * 60 * 60_000;

/**
 * The exact message the web app signs (SEP-53) to derive the notebook key: fixed per address and
 * network, no nonce or time, so the signature is the same on every device. Lines end in `\n`,
 * with none after the last.
 */
export function notebookKeyMessage(address: string, network: string): string {
  return [
    NOTEBOOK_HEADER,
    `Address: ${address}`,
    `Network: ${network}`,
    "Signing this unlocks your private signal notes on Sigmax. It moves no funds. Sign it only in the Sigmax web app.",
  ].join("\n");
}

export interface SessionOptions {
  /** The web app's origin, written into each challenge. */
  webOrigin: string;
  /** This relay's public origin, written into each challenge. */
  relayOrigin: string;
  network: string;
  /** Challenges waiting to be signed, at most (default 10,000). */
  maxChallenges?: number;
  /** HMAC key (default: 32 random bytes). */
  key?: Buffer;
  now?: () => number;
}

export type SessionResult<T> = { ok: true; value: T } | { ok: false; status: number; error: string };

export class Sessions {
  private readonly key: Buffer;
  private readonly pending = new Map<string, { address: string; expiresAt: number }>();
  private readonly maxChallenges: number;
  private readonly now: () => number;

  constructor(private readonly o: SessionOptions) {
    this.key = o.key ?? randomBytes(32);
    this.maxChallenges = o.maxChallenges ?? 10_000;
    this.now = o.now ?? Date.now;
  }

  /** A fresh challenge for `address`, valid five minutes. */
  challenge(address: string): SessionResult<{ message: string; expiresAt: string }> {
    if (!StrKey.isValidEd25519PublicKey(address)) return { ok: false, status: 400, error: "not a G... account address" };
    const now = this.now();
    if (this.pending.size >= this.maxChallenges) {
      for (const [m, c] of this.pending) if (c.expiresAt <= now) this.pending.delete(m);
      if (this.pending.size >= this.maxChallenges) return { ok: false, status: 429, error: "too many sign-ins waiting; try again in a few minutes" };
    }
    const expiresAt = now + CHALLENGE_TTL_MS;
    const message = [
      CHALLENGE_HEADER,
      `Address: ${address}`,
      `Web: ${this.o.webOrigin}`,
      `Relay: ${this.o.relayOrigin}`,
      `Network: ${this.o.network}`,
      `Nonce: ${randomBytes(32).toString("hex")}`,
      `Expires: ${new Date(expiresAt).toISOString()}`,
      "Signing this proves to the Sigmax relay that you control this address. It moves no funds.",
    ].join("\n");
    this.pending.set(message, { address, expiresAt });
    return { ok: true, value: { message, expiresAt: new Date(expiresAt).toISOString() } };
  }

  /** Check a signed challenge and issue a token. The challenge is used up whatever the outcome. */
  open(address: string, message: unknown, signature: unknown): SessionResult<{ token: string; expiresAt: string }> {
    if (!StrKey.isValidEd25519PublicKey(address)) return { ok: false, status: 400, error: "not a G... account address" };
    if (typeof message !== "string" || typeof signature !== "string") return { ok: false, status: 400, error: "message and signature are required" };
    const c = this.pending.get(message);
    if (!c) return { ok: false, status: 401, error: "unknown or used challenge; ask for a new one" };
    this.pending.delete(message);
    if (c.address !== address) return { ok: false, status: 401, error: "the challenge was issued for another address" };
    if (c.expiresAt <= this.now()) return { ok: false, status: 401, error: "the challenge expired; ask for a new one" };
    const sig = signatureBytes(signature);
    if (!sig || !verifySep53(address, message, sig)) return { ok: false, status: 401, error: "the signature does not match the address" };
    const expiresAt = this.now() + SESSION_TTL_MS;
    const payload = b64url(Buffer.from(JSON.stringify({ a: address, e: expiresAt, n: randomBytes(9).toString("hex") })));
    return { ok: true, value: { token: `v1.${payload}.${b64url(this.mac(payload))}`, expiresAt: new Date(expiresAt).toISOString() } };
  }

  /** The address an `Authorization` header's token belongs to, or null when there is none valid. */
  verify(authorization: string | undefined): string | null {
    const m = /^Bearer\s+(v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)\s*$/i.exec(authorization ?? "");
    if (!m) return null;
    const [, payload, mac] = m[1]!.split(".");
    const given = Buffer.from(mac!, "base64url");
    const want = this.mac(payload!);
    if (given.length !== want.length || !timingSafeEqual(given, want)) return null;
    try {
      const p = JSON.parse(Buffer.from(payload!, "base64url").toString("utf-8")) as { a?: unknown; e?: unknown };
      if (typeof p.a !== "string" || typeof p.e !== "number" || p.e <= this.now()) return null;
      return p.a;
    } catch {
      return null;
    }
  }

  private mac(payload: string): Buffer {
    return createHmac("sha256", this.key).update(`sigmax-session|${payload}`).digest();
  }
}

/** SEP-53: ed25519 over `sha256("Stellar Signed Message:\n" + message)` with the address's key. */
export function verifySep53(address: string, message: string, signature: Uint8Array): boolean {
  try {
    return Keypair.fromPublicKey(address).verifyMessage(message, signature);
  } catch {
    return false;
  }
}

/** A 64-byte signature from base64 (standard or url) or hex; null when it is neither. */
export function signatureBytes(s: string): Buffer | null {
  const t = s.trim();
  if (/^[0-9a-fA-F]{128}$/.test(t)) return Buffer.from(t, "hex");
  if (/^[A-Za-z0-9+/_-]{86}(==)?$/.test(t)) {
    const b = Buffer.from(t, "base64");
    return b.length === 64 ? b : null;
  }
  return null;
}

const b64url = (b: Buffer) => b.toString("base64url");
