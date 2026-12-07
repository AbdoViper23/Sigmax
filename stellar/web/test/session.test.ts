import { Keypair } from "@stellar/stellar-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";

import { notebookKeyMessage } from "@/lib/notebook";
import { RelayError } from "@/lib/relay";
import {
  CHALLENGE_HEADER,
  CHALLENGE_HEADERS,
  ForeignMessageError,
  LEGACY_CHALLENGE_HEADER,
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
const challenge = (addr = address, header = CHALLENGE_HEADER) =>
  [
    header,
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
    expect(isSessionChallenge("Sigmax session", address)).toBe(false);
    expect(isSessionChallenge(challenge(address, "Sigmax  session"), address)).toBe(false);
    expect(isSessionChallenge(challenge(address, "sigmax session"), address)).toBe(false);
    expect(isSessionChallenge(challenge().replace(`Address: ${address}`, `Address: ${address} `), address)).toBe(false);
    expect(isSessionChallenge(challenge(), "")).toBe(false);
    expect(isSessionChallenge("Pay 100 XLM to G...", address)).toBe(false);
    expect(isSessionChallenge(null, address)).toBe(false);
    expect(isSessionChallenge({ message: challenge() }, address)).toBe(false);
  });

  it("accepts the older leader header during the switch, and only the two headers", () => {
    expect(CHALLENGE_HEADERS).toEqual(["Sigmax session", "Sigmax leader session"]);
    expect(isSessionChallenge(challenge(address, LEGACY_CHALLENGE_HEADER), address)).toBe(true);
    expect(isSessionChallenge(challenge(other, LEGACY_CHALLENGE_HEADER), address)).toBe(false);
  });

  it("opens the token on the route family that issued the challenge", async () => {
    const d = deps({ challenge: vi.fn(async (a: string) => ({ message: challenge(a, LEGACY_CHALLENGE_HEADER), expiresAt: "", route: "leaders" as const })) });
    await signIn(address, d);
    expect(vi.mocked(d.open).mock.calls[0]![3]).toMatchObject({ route: "leaders" });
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

describe("relay session routes", () => {
  const fetchMock = vi.fn();
  afterEach(() => {
    fetchMock.mockReset();
    vi.unstubAllGlobals();
  });
  const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  it("asks the generic routes first and falls back to the leader routes on a 404", async () => {
    const { relay } = await import("@/lib/relay");
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockResolvedValueOnce(answer(200, { message: challenge(), expiresAt: "x" }));
    expect(await relay.sessionChallenge(address)).toMatchObject({ route: "sessions" });
    expect(String(fetchMock.mock.calls[0]![0])).toMatch(new RegExp(`/sessions/${address}/challenge$`));

    fetchMock.mockResolvedValueOnce(answer(404, { error: "not found" })).mockResolvedValueOnce(answer(200, { message: challenge(address, LEGACY_CHALLENGE_HEADER), expiresAt: "x" }));
    const legacy = await relay.sessionChallenge(address);
    expect(legacy.route).toBe("leaders");
    expect(String(fetchMock.mock.calls[2]![0])).toMatch(new RegExp(`/leaders/${address}/session/challenge$`));

    fetchMock.mockResolvedValueOnce(answer(200, { token: "t", expiresAt: "x" }));
    await relay.openSession(address, "m", "s", { route: "leaders" });
    expect(String(fetchMock.mock.calls[3]![0])).toMatch(new RegExp(`/leaders/${address}/session$`));
    fetchMock.mockResolvedValueOnce(answer(200, { token: "t", expiresAt: "x" }));
    await relay.openSession(address, "m", "s");
    expect(String(fetchMock.mock.calls[4]![0])).toMatch(new RegExp(`/sessions/${address}$`));
  });

  it("does not fall back on other errors", async () => {
    const { relay, RelayError: E } = await import("@/lib/relay");
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockResolvedValueOnce(answer(429, { error: "slow down" }));
    await expect(relay.sessionChallenge(address)).rejects.toBeInstanceOf(E);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("sends the owner's token on the vault routes", async () => {
    const { relay } = await import("@/lib/relay");
    vi.stubGlobal("fetch", fetchMock);
    const vault = "CA" + "A".repeat(54);
    fetchMock.mockImplementation(async () => answer(200, []));
    await relay.vaultOutcomes(vault, "tok");
    await relay.vaultActivity(vault, "tok");
    await relay.vaultActivity(vault);
    fetchMock.mockImplementationOnce(async () => answer(200, { vault, state: "open", positions: [] }));
    await relay.vaultOpenPositions(vault, "tok");
    fetchMock.mockImplementationOnce(async () => answer(200, {}));
    await relay.postVaultExit(vault, { withdrawTx: "a".repeat(64), saleTx: "b".repeat(64) }, "tok");
    const calls = fetchMock.mock.calls.map(([url, init]) => [String(url).replace(/^.*?(\/vaults)/, "$1"), (init as RequestInit).method, (init as RequestInit).headers]);
    expect(calls[0]).toEqual([`/vaults/${vault}/outcomes`, "GET", { authorization: "Bearer tok" }]);
    expect(calls[1]).toEqual([`/vaults/${vault}/activity`, "GET", { authorization: "Bearer tok" }]);
    expect(calls[2]).toEqual([`/vaults/${vault}/activity`, "GET", undefined]);
    expect(calls[3]).toEqual([`/vaults/${vault}/positions?state=open`, "GET", { authorization: "Bearer tok" }]);
    expect(calls[4]![0]).toBe(`/vaults/${vault}/exits`);
    expect(calls[4]![1]).toBe("POST");
    expect(JSON.parse(String((fetchMock.mock.calls[4]![1] as RequestInit).body))).toEqual({ withdrawTx: "a".repeat(64), saleTx: "b".repeat(64) });
  });
});
