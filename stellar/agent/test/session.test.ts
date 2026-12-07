import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Keypair } from "@stellar/stellar-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createApi, RateLimiter, type ApiRequest } from "../src/http.js";
import { MAX_NOTEBOOK_BYTES, Notebooks } from "../src/notebook.js";
import { CHALLENGE_HEADER, NOTEBOOK_HEADER, notebookKeyMessage, Sessions, signatureBytes, verifySep53 } from "../src/session.js";
import { signIn } from "./session-fakes.js";

const WEB = "http://localhost:5174";
const RELAY = "http://localhost:8804";

function sessions(now = () => 1_800_000_000_000) {
  return new Sessions({ webOrigin: WEB, relayOrigin: RELAY, network: "testnet", now });
}

/** SEP-53 by hand, apart from the SDK: ed25519 over sha256("Stellar Signed Message:\n" + message). */
const sep53 = (kp: Keypair, message: string): Buffer =>
  Buffer.from(
    kp.sign(createHash("sha256").update(Buffer.concat([Buffer.from("Stellar Signed Message:\n", "utf-8"), Buffer.from(message, "utf-8")])).digest()),
  );

describe("SEP-53 verification", () => {
  it("accepts the hand-made SEP-53 signature and the SDK's, and nothing signed another way", () => {
    const kp = Keypair.random();
    const message = "hello\nworld";
    expect(verifySep53(kp.publicKey(), message, sep53(kp, message))).toBe(true);
    expect(Buffer.from(kp.signMessage(message))).toEqual(sep53(kp, message));
    // Without the prefix, over the raw bytes, by another key, or of another message: refused.
    expect(verifySep53(kp.publicKey(), message, kp.sign(createHash("sha256").update(message).digest()))).toBe(false);
    expect(verifySep53(kp.publicKey(), message, kp.sign(Buffer.from(message)))).toBe(false);
    expect(verifySep53(kp.publicKey(), message, sep53(Keypair.random(), message))).toBe(false);
    expect(verifySep53(kp.publicKey(), "hello", sep53(kp, message))).toBe(false);
  });

  it("reads a 64-byte signature as base64 or hex, and nothing else", () => {
    const sig = Buffer.alloc(64, 7);
    expect(signatureBytes(sig.toString("base64"))).toEqual(sig);
    expect(signatureBytes(sig.toString("base64url"))).toEqual(sig);
    expect(signatureBytes(sig.toString("hex"))).toEqual(sig);
    expect(signatureBytes(Buffer.alloc(63).toString("base64"))).toBeNull();
    expect(signatureBytes("not a signature")).toBeNull();
  });
});

describe("sessions", () => {
  it("issues an address-bound challenge and a token for its signature", () => {
    const s = sessions();
    const kp = Keypair.random();
    const c = s.challenge(kp.publicKey());
    if (!c.ok) throw new Error(c.error);
    const lines = c.value.message.split("\n");
    // One generic first line for every account, leader or vault owner.
    expect(CHALLENGE_HEADER).toBe("Sigmax session");
    expect(lines[0]).toBe(CHALLENGE_HEADER);
    expect(lines.slice(1, 5)).toEqual([`Address: ${kp.publicKey()}`, `Web: ${WEB}`, `Relay: ${RELAY}`, "Network: testnet"]);
    expect(lines[5]).toMatch(/^Nonce: [0-9a-f]{64}$/);
    expect(lines[6]).toBe(`Expires: ${c.value.expiresAt}`);
    expect(Date.parse(c.value.expiresAt) - 1_800_000_000_000).toBe(5 * 60_000);
    expect(c.value.message).toMatch(/^[\x20-\x7e\n]+$/);

    const out = s.open(kp.publicKey(), c.value.message, sep53(kp, c.value.message).toString("base64"));
    if (!out.ok) throw new Error(out.error);
    expect(Date.parse(out.value.expiresAt) - 1_800_000_000_000).toBe(12 * 60 * 60_000);
    expect(s.verify(`Bearer ${out.value.token}`)).toBe(kp.publicKey());
    // Hex works the same.
    const c2 = s.challenge(kp.publicKey());
    if (!c2.ok) throw new Error();
    expect(s.open(kp.publicKey(), c2.value.message, sep53(kp, c2.value.message).toString("hex")).ok).toBe(true);
  });

  it("refuses a challenge used twice, for another address, expired, unknown or signed by another key", () => {
    let now = 1_800_000_000_000;
    const s = sessions(() => now);
    const kp = Keypair.random();
    const other = Keypair.random();
    const take = () => {
      const c = s.challenge(kp.publicKey());
      if (!c.ok) throw new Error();
      return c.value.message;
    };

    const m = take();
    expect(s.open(kp.publicKey(), m, sep53(kp, m).toString("base64")).ok).toBe(true);
    expect(s.open(kp.publicKey(), m, sep53(kp, m).toString("base64"))).toMatchObject({ ok: false, status: 401 });

    const m2 = take();
    expect(s.open(other.publicKey(), m2, sep53(other, m2).toString("base64"))).toMatchObject({ ok: false, status: 401 });
    // A failed attempt uses the challenge up.
    expect(s.open(kp.publicKey(), m2, sep53(kp, m2).toString("base64"))).toMatchObject({ ok: false, status: 401 });

    const m3 = take();
    expect(s.open(kp.publicKey(), m3, sep53(other, m3).toString("base64"))).toMatchObject({ ok: false, error: expect.stringMatching(/signature/) });

    const m4 = take();
    now += 5 * 60_000;
    expect(s.open(kp.publicKey(), m4, sep53(kp, m4).toString("base64"))).toMatchObject({ ok: false, error: expect.stringMatching(/expired/) });

    // A message the relay did not issue, however well signed: the notebook key message above all.
    const nb = notebookKeyMessage(kp.publicKey(), "testnet");
    expect(s.open(kp.publicKey(), nb, sep53(kp, nb).toString("base64"))).toMatchObject({ ok: false, status: 401 });
    expect(s.challenge("GBAD")).toMatchObject({ ok: false, status: 400 });
    expect(s.open(kp.publicKey(), 7, "x")).toMatchObject({ ok: false, status: 400 });
  });

  it("rejects forged, tampered, foreign and expired tokens", async () => {
    let now = 1_800_000_000_000;
    const s = sessions(() => now);
    const kp = Keypair.random();
    const token = await signIn(s, kp);
    expect(s.verify(`Bearer ${token}`)).toBe(kp.publicKey());
    expect(s.verify(token)).toBeNull();
    expect(s.verify(undefined)).toBeNull();

    // Payload swapped for another address, MAC kept.
    const [v, , mac] = token.split(".");
    const forged = Buffer.from(JSON.stringify({ a: Keypair.random().publicKey(), e: now + 1e9, n: "x" })).toString("base64url");
    expect(s.verify(`Bearer ${v}.${forged}.${mac}`)).toBeNull();
    // Another relay's token (another key).
    expect(sessions(() => now).verify(`Bearer ${token}`)).toBeNull();
    now += 12 * 60 * 60_000;
    expect(s.verify(`Bearer ${token}`)).toBeNull();
  });

  it("keeps a bounded number of challenges waiting", () => {
    const s = new Sessions({ webOrigin: WEB, relayOrigin: RELAY, network: "testnet", maxChallenges: 2 });
    const a = Keypair.random().publicKey();
    expect(s.challenge(a).ok).toBe(true);
    expect(s.challenge(a).ok).toBe(true);
    expect(s.challenge(a)).toMatchObject({ ok: false, status: 429 });
  });

  it("fixes the notebook key message per address and network, never a challenge's first line", () => {
    const a = Keypair.random().publicKey();
    const m = notebookKeyMessage(a, "testnet");
    expect(m).toBe(
      `${NOTEBOOK_HEADER}\nAddress: ${a}\nNetwork: testnet\n` +
        "Signing this unlocks your private signal notes on Sigmax. It moves no funds. Sign it only in the Sigmax web app.",
    );
    expect(notebookKeyMessage(a, "testnet")).toBe(m);
    expect(m.startsWith(CHALLENGE_HEADER)).toBe(false);
    const c = sessions().challenge(a);
    expect(c.ok && c.value.message.startsWith(NOTEBOOK_HEADER)).toBe(false);
    // Ed25519 is deterministic: the same wallet signs the key message the same way on every device.
    const kp = Keypair.random();
    const k = notebookKeyMessage(kp.publicKey(), "testnet");
    expect(Buffer.from(kp.signMessage(k))).toEqual(Buffer.from(kp.signMessage(k)));
  });
});

describe("session and notebook routes", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "sigmax-notebook-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  function setup(o: { isLeader?: (a: string) => boolean; maxNotebooks?: number; sessionPerMinute?: number } = {}) {
    const s = sessions(Date.now);
    const notebooks = new Notebooks(dir, { maxNotebooks: o.maxNotebooks });
    const api = createApi({
      relay: { accept: vi.fn(), get: vi.fn(), list: vi.fn(() => []) },
      health: async () => ({ ok: true }),
      corsOrigins: [WEB],
      rateLimit: new RateLimiter(30),
      sessions: s,
      sessionRateLimit: new RateLimiter(o.sessionPerMinute ?? 100),
      notebooks,
      notebookRateLimit: new RateLimiter(100),
      isLeader: o.isLeader,
    });
    const call = (req: Partial<ApiRequest> & { json?: unknown; token?: string }) =>
      api({
        method: "GET",
        url: "/",
        ip: "203.0.113.7",
        contentType: "application/json",
        authorization: req.token === undefined ? undefined : `Bearer ${req.token}`,
        body: async (max = 32 * 1024) => {
          const text = JSON.stringify(req.json);
          if (text.length > max) throw new Error("body too large");
          return text;
        },
        ...req,
      });
    return { s, call };
  }

  it("signs a leader in over HTTP, without caching, and rate-limits sign-ins", async () => {
    const { call } = setup({ sessionPerMinute: 2 });
    const kp = Keypair.random();
    const c = await call({ method: "POST", url: `/leaders/${kp.publicKey()}/session/challenge`, origin: WEB });
    expect(c.status).toBe(200);
    expect(c.headers).toMatchObject({ "cache-control": "no-store", "access-control-allow-origin": WEB, "access-control-allow-headers": "content-type, authorization" });
    const { message } = c.body as { message: string };
    const res = await call({ method: "POST", url: `/leaders/${kp.publicKey()}/session`, json: { message, signature: sep53(kp, message).toString("base64") } });
    expect(res).toMatchObject({ status: 200, body: { token: expect.stringMatching(/^v1\./), expiresAt: expect.any(String) } });
    expect((await call({ method: "POST", url: `/leaders/${kp.publicKey()}/session/challenge` })).status).toBe(429);
    expect((await call({ method: "GET", url: `/leaders/${kp.publicKey()}/session/challenge` })).status).toBe(405);
  });

  it("serves the generic session routes, and the leader routes as aliases issuing the same challenge", async () => {
    const { s, call } = setup();
    const kp = Keypair.random();
    const a = kp.publicKey();
    for (const [challenge, session] of [
      [`/sessions/${a}/challenge`, `/sessions/${a}`],
      [`/leaders/${a}/session/challenge`, `/leaders/${a}/session`],
      // A challenge from one name is good at the other.
      [`/leaders/${a}/session/challenge`, `/sessions/${a}`],
    ] as const) {
      const c = await call({ method: "POST", url: challenge });
      expect(c.status).toBe(200);
      expect(c.headers["cache-control"]).toBe("no-store");
      const { message } = c.body as { message: string };
      expect(message.split("\n")[0]).toBe("Sigmax session");
      const res = await call({ method: "POST", url: session, json: { message, signature: sep53(kp, message).toString("base64") } });
      expect(res.status).toBe(200);
      expect(s.verify(`Bearer ${(res.body as { token: string }).token}`)).toBe(a);
    }
    expect((await call({ method: "GET", url: `/sessions/${a}/challenge` })).status).toBe(405);
    expect((await call({ method: "POST", url: `/sessions/not-an-address/challenge` })).status).toBe(400);
    // A contract address cannot sign in.
    expect((await call({ method: "POST", url: `/sessions/CA4V3EHSYANKQZ5X54WSHZVCTAATUHQPA2OIHLU4U3GGZG6ZJM7OYI64/challenge` })).status).toBe(400);
  });

  it("requires JSON on the session routes", async () => {
    const { call } = setup();
    const a = Keypair.random().publicKey();
    expect((await call({ method: "POST", url: `/leaders/${a}/session/challenge`, contentType: "text/plain" })).status).toBe(415);
    expect((await call({ method: "POST", url: `/sessions/${a}/challenge`, contentType: "text/plain" })).status).toBe(415);
  });

  it("serves and stores the notebook only for its leader's session, as opaque bytes, atomically", async () => {
    const { s, call } = setup();
    const kp = Keypair.random();
    const a = kp.publicKey();
    const url = `/leaders/${a}/notebook`;
    expect((await call({ url })).status).toBe(401);
    const otherToken = await signIn(s, Keypair.random());
    expect((await call({ url, token: otherToken })).status).toBe(401);
    expect((await call({ url, method: "PUT", token: otherToken, json: { ciphertext: "AAAA" } })).status).toBe(401);

    const token = await signIn(s, kp);
    const empty = await call({ url, token });
    expect(empty).toMatchObject({ status: 200, body: { ciphertext: null, etag: null, updatedAt: null } });
    expect(empty.headers["cache-control"]).toBe("no-store");

    const blob = Buffer.from("sealed bytes the relay cannot read").toString("base64");
    const put = await call({ url, method: "PUT", token, json: { ciphertext: blob, expect: null } });
    const etag = createHash("sha256").update(Buffer.from(blob, "base64")).digest("hex");
    expect(put).toMatchObject({ status: 200, body: { etag, updatedAt: expect.any(String) } });
    expect(await call({ url, token })).toMatchObject({ status: 200, body: { ciphertext: blob, etag } });

    // One file per leader, 0600, no temporary file left behind.
    expect(await readdir(dir)).toEqual([`${a}.json`]);
    expect((await stat(join(dir, `${a}.json`))).mode & 0o777).toBe(0o600);
    expect(JSON.parse(await readFile(join(dir, `${a}.json`), "utf-8"))).toMatchObject({ ciphertext: blob, etag });

    // A write against a stale etag is refused with the current one.
    const stale = await call({ url, method: "PUT", token, json: { ciphertext: "AAAA", expect: null } });
    expect(stale).toMatchObject({ status: 409, body: { etag } });
    expect((await call({ url, method: "PUT", token, json: { ciphertext: "AAAA", expect: etag } })).status).toBe(200);
    // Without `expect`, a write simply replaces.
    expect((await call({ url, method: "PUT", token, json: { ciphertext: "BBBB" } })).status).toBe(200);
  });

  it("bounds the notebook: 256 KiB, base64 only, known leaders, a global cap", async () => {
    const leaders = new Set<string>();
    const { s, call } = setup({ isLeader: (a) => leaders.has(a), maxNotebooks: 1 });
    const kp = Keypair.random();
    const url = `/leaders/${kp.publicKey()}/notebook`;
    const token = await signIn(s, kp);
    expect((await call({ url, method: "PUT", token, json: { ciphertext: "AAAA" } })).status).toBe(403);
    leaders.add(kp.publicKey());

    const max = Buffer.alloc(MAX_NOTEBOOK_BYTES, 1).toString("base64");
    expect((await call({ url, method: "PUT", token, json: { ciphertext: max } })).status).toBe(200);
    const over = Buffer.alloc(MAX_NOTEBOOK_BYTES + 3, 1).toString("base64");
    expect((await call({ url, method: "PUT", token, json: { ciphertext: over } })).status).toBe(413);
    expect((await call({ url, method: "PUT", token, json: { ciphertext: "not base64!" } })).status).toBe(400);
    expect((await call({ url, method: "PUT", token, json: { ciphertext: "" } })).status).toBe(400);
    expect((await call({ url, method: "PUT", token, contentType: "text/plain", json: { ciphertext: "AAAA" } })).status).toBe(415);

    // The relay keeps one notebook at most here: a second leader is refused, the first still writes.
    const kp2 = Keypair.random();
    leaders.add(kp2.publicKey());
    const token2 = await signIn(s, kp2);
    expect((await call({ url: `/leaders/${kp2.publicKey()}/notebook`, method: "PUT", token: token2, json: { ciphertext: "AAAA" } })).status).toBe(507);
    expect((await call({ url, method: "PUT", token, json: { ciphertext: "AAAA" } })).status).toBe(200);
  });

  it("reads notebooks written before a restart", async () => {
    const kp = Keypair.random();
    const first = new Notebooks(dir);
    expect(await first.put(kp.publicKey(), "AAAA")).toMatchObject({ ok: true });
    const again = new Notebooks(dir, { maxNotebooks: 1 });
    expect(await again.get(kp.publicKey())).toMatchObject({ ciphertext: "AAAA" });
    // It counts toward the cap after the restart.
    expect(await again.put(Keypair.random().publicKey(), "AAAA")).toMatchObject({ ok: false, status: 507 });
  });
});
