import { Keypair } from "@stellar/stellar-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";

import { notebookKeyMessage } from "@/lib/notebook";
import { RelayError } from "@/lib/relay";
import {
  CHALLENGE_HEADER,
  ForeignMessageError,
  isSessionChallenge,
  resetSessionsForTests,
  sessionToken,
  SessionLockedError,
  signIn,
  withSession,
  type SessionDeps,
} from "@/lib/session";
import { WalletError } from "@/lib/wallet/adapter";
import { bytesToBase64, checkedSignature, signatureBytes } from "@/lib/wallet/signature";

const wallet = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 3));
const address = wallet.publicKey();
const other = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 4)).publicKey();

/** A challenge as the relay writes it (`stellar/agent/src/session.ts`). */
const challenge = (addr = address) =>
  [
    CHALLENGE_HEADER,
    `Address: ${addr}`,
    "Web: http://localhost:5194",
    "Relay: http://localhost:8806",
    "Network: testnet",
    `Nonce: ${"ab".repeat(32)}`,
    "Expires: 2026-12-07T12:00:00.000Z",
    "Signing this proves to the Sigmax relay that you control this address. It moves no funds.",
  ].join("\n");

const sep53 = (message: string) => bytesToBase64(wallet.signMessage(message));

function deps(over: Partial<SessionDeps> = {}) {
  let n = 0;
  const d = {
    challenge: vi.fn(async (a: string) => ({ message: challenge(a), expiresAt: new Date(Date.now() + 300_000).toISOString() })),
    open: vi.fn(async () => ({ token: `v1.token${++n}.mac`, expiresAt: new Date(Date.now() + 12 * 3_600_000).toISOString() })),
    sign: vi.fn(async (m: string) => sep53(m)),
    ...over,
  };
  return d;
}

afterEach(() => resetSessionsForTests());

describe("session challenges", () => {
  it("accepts only a challenge whose first line is exactly the header and that names this address", () => {
    expect(isSessionChallenge(challenge(), address)).toBe(true);
    // The notebook key message must never pass as a challenge: signing it would hand out the key.
    expect(isSessionChallenge(notebookKeyMessage(address, "testnet"), address)).toBe(false);
    expect(isSessionChallenge(challenge(other), address)).toBe(false);
    expect(isSessionChallenge(` ${challenge()}`, address)).toBe(false);
    expect(isSessionChallenge(challenge().replace(CHALLENGE_HEADER, `${CHALLENGE_HEADER}X`), address)).toBe(false);
    expect(isSessionChallenge(challenge().replace(/\n/g, "\r\n"), address)).toBe(false);
    expect(isSessionChallenge("Sigmax leader session", address)).toBe(false);
    expect(isSessionChallenge("Pay 100 XLM to G...", address)).toBe(false);
    expect(isSessionChallenge(null, address)).toBe(false);
    expect(isSessionChallenge({ message: challenge() }, address)).toBe(false);
  });

  it("refuses to sign a foreign message the relay sends as a challenge", async () => {
    const d = deps({ challenge: vi.fn(async () => ({ message: notebookKeyMessage(address, "testnet"), expiresAt: "" })) });
    await expect(signIn(address, d)).rejects.toBeInstanceOf(ForeignMessageError);
    expect(d.sign).not.toHaveBeenCalled();
    expect(d.open).not.toHaveBeenCalled();
    expect(sessionToken(address)).toBeNull();
  });

  it("signs in once, with a signature the relay's SEP-53 check accepts", async () => {
    const d = deps();
    const [a, b] = await Promise.all([signIn(address, d), signIn(address, d)]);
    expect(a).toBe(b);
    expect(d.sign).toHaveBeenCalledTimes(1);
    const [, message, signature] = vi.mocked(d.open).mock.calls[0]!;
    expect(Keypair.fromPublicKey(address).verifyMessage(message, signatureBytes(signature)!)).toBe(true);
    expect(sessionToken(address)).toBe(a);
  });

  it("keeps no token when the leader declines in the wallet", async () => {
    const d = deps({ sign: vi.fn(async () => Promise.reject(new WalletError("declined", "rejected"))) });
    await expect(signIn(address, d)).rejects.toBeInstanceOf(WalletError);
    expect(sessionToken(address)).toBeNull();
  });
});

describe("withSession", () => {
  it("does not ask the wallet when locked and not allowed to prompt", async () => {
    const d = deps();
    await expect(withSession(address, d, async () => "x")).rejects.toBeInstanceOf(SessionLockedError);
    expect(d.sign).not.toHaveBeenCalled();
  });

  it("signs in again once on a 401 (a relay restart), then runs again", async () => {
    const d = deps();
    const first = await signIn(address, d);
    const seen: string[] = [];
    const out = await withSession(address, d, async (token) => {
      seen.push(token);
      if (token === first) throw new RelayError("unknown token", 401);
      return "trades";
    });
    expect(out).toBe("trades");
    expect(seen).toHaveLength(2);
    expect(seen[1]).not.toBe(first);
    expect(d.sign).toHaveBeenCalledTimes(2);
  });

  it("gives up after a second 401 and asks the leader", async () => {
    const d = deps();
    await signIn(address, d);
    const fn = vi.fn(async () => Promise.reject(new RelayError("unknown token", 401)));
    await expect(withSession(address, d, fn)).rejects.toBeInstanceOf(SessionLockedError);
    expect(fn).toHaveBeenCalledTimes(2);
    expect(d.sign).toHaveBeenCalledTimes(2);
    expect(sessionToken(address)).toBeNull();
  });

  it("passes other errors through without signing in again", async () => {
    const d = deps();
    await signIn(address, d);
    await expect(withSession(address, d, async () => Promise.reject(new RelayError("busy", 429)))).rejects.toMatchObject({ status: 429 });
    expect(d.sign).toHaveBeenCalledTimes(1);
  });
});

describe("wallet message signatures", () => {
  const message = "Sigmax leader session\nAddress: x";
  const raw = wallet.signMessage(message);

  it("reads every shape a wallet hands back as the same 64 bytes", () => {
    const b64 = Buffer.from(raw).toString("base64");
    const want = Array.from(raw);
    expect(Array.from(signatureBytes(b64)!)).toEqual(want);
    expect(Array.from(signatureBytes(Buffer.from(raw).toString("base64url"))!)).toEqual(want);
    expect(Array.from(signatureBytes(Buffer.from(raw).toString("hex"))!)).toEqual(want);
    expect(Array.from(signatureBytes(new Uint8Array(raw))!)).toEqual(want);
    // Freighter's API version 3 answered a Node Buffer, which arrives serialised.
    expect(Array.from(signatureBytes(JSON.parse(JSON.stringify(Buffer.from(raw))))!)).toEqual(want);
    expect(signatureBytes(b64.slice(4))).toBeNull();
    expect(signatureBytes("not a signature")).toBeNull();
    expect(signatureBytes(null)).toBeNull();
  });

  it("hands back standard base64 only for the address's own SEP-53 signature", () => {
    expect(checkedSignature(Buffer.from(raw).toString("hex"), message, address)).toBe(Buffer.from(raw).toString("base64"));
    expect(() => checkedSignature(raw, message, other)).toThrow(WalletError);
    expect(() => checkedSignature(raw, `${message}!`, address)).toThrow(WalletError);
    expect(() => checkedSignature("abc", message, address)).toThrow(WalletError);
  });
});
