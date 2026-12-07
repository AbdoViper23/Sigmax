import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { Keypair } from "@stellar/stellar-sdk";
import { describe, expect, it, vi } from "vitest";

import { corsHeaders, createApi, nodeListener, parseCorsOrigins, RateLimiter, type ApiRequest } from "../src/http.js";
import { MAX_NOTEBOOK_BYTES, Notebooks } from "../src/notebook.js";
import { RelayBusyError, type SignalJob } from "../src/relay.js";
import { Sessions } from "../src/session.js";
import { signIn } from "./session-fakes.js";
import { CIPHERTEXT, COMMITMENT } from "./fakes.js";

const WEB = "http://localhost:5174";
const FOREIGN = "https://evil.example";
const JOB: SignalJob = { commitment: COMMITMENT, receivedAt: 1, status: "waiting-for-commit", results: [] };

function setup(opts: { origins?: string; perMinute?: number } = {}) {
  const relay = {
    accept: vi.fn((_commitment: string, _ciphertext: string): SignalJob => JOB),
    get: vi.fn((commitment: string): SignalJob | undefined => (commitment === COMMITMENT ? JOB : undefined)),
    list: vi.fn((): SignalJob[] => [JOB]),
  };
  const api = createApi({
    relay,
    health: async () => ({ ok: true }),
    corsOrigins: parseCorsOrigins(opts.origins),
    rateLimit: new RateLimiter(opts.perMinute ?? 30),
  });
  const call = (req: Partial<ApiRequest> & { json?: unknown }) =>
    api({
      method: "GET",
      url: "/",
      ip: "203.0.113.7",
      body: async () => JSON.stringify(req.json),
      ...req,
    });
  const post = (req: Partial<ApiRequest> & { json?: unknown } = {}) =>
    call({
      method: "POST",
      url: "/signals",
      contentType: "application/json",
      json: { commitment: COMMITMENT, ciphertext: CIPHERTEXT },
      ...req,
    });
  return { relay, api, call, post };
}

const corsKeys = (headers: Record<string, string>) => Object.keys(headers).filter((h) => h.startsWith("access-control-"));

describe("CORS", () => {
  it("defaults to the web dev server's origins", () => {
    expect(parseCorsOrigins(undefined)).toEqual(["http://localhost:5174", "http://127.0.0.1:5174"]);
    expect(parseCorsOrigins(" https://app.example/ , https://b.example ")).toEqual(["https://app.example", "https://b.example"]);
    expect(parseCorsOrigins("")).toEqual([]);
  });

  it("echoes an allowed origin and tells caches the answer varies by origin", async () => {
    const { call } = setup();
    const res = await call({ url: "/signals", origin: WEB });
    expect(res.status).toBe(200);
    expect(res.headers).toMatchObject({ "access-control-allow-origin": WEB, vary: "Origin" });

    const other = await call({ url: "/signals", origin: "http://127.0.0.1:5174" });
    expect(other.headers["access-control-allow-origin"]).toBe("http://127.0.0.1:5174");
  });

  it("sends no CORS header to a foreign origin or to a request without one", async () => {
    const { call, post } = setup();
    for (const res of [await call({ url: "/signals", origin: FOREIGN }), await post({ origin: FOREIGN }), await call({ url: "/health" })]) {
      expect(corsKeys(res.headers)).toEqual([]);
      expect(res.headers.vary).toBe("Origin");
    }
  });

  it("answers a preflight only for an allowed origin", async () => {
    const { call } = setup();
    const allowed = await call({ method: "OPTIONS", url: "/signals", origin: WEB });
    expect(allowed).toMatchObject({
      status: 204,
      headers: {
        "access-control-allow-origin": WEB,
        "access-control-allow-headers": "content-type, authorization",
        "access-control-allow-methods": "GET, POST, PUT, OPTIONS",
      },
    });
    expect(allowed.body).toBeUndefined();

    const refused = await call({ method: "OPTIONS", url: "/signals", origin: FOREIGN });
    expect(refused.status).toBe(204);
    expect(corsKeys(refused.headers)).toEqual([]);
  });

  it("allows any origin only when * is configured", async () => {
    expect(corsHeaders(parseCorsOrigins("*"), FOREIGN)).toMatchObject({ "access-control-allow-origin": "*" });
    const { call } = setup({ origins: "*" });
    expect((await call({ url: "/signals", origin: FOREIGN })).headers["access-control-allow-origin"]).toBe("*");
  });
});

describe("POST /signals", () => {
  it("accepts a JSON post and returns the job", async () => {
    const { relay, post } = setup();
    const res = await post({ contentType: "application/json; charset=utf-8" });
    expect(res).toMatchObject({ status: 202, body: JOB, headers: { "content-type": "application/json" } });
    expect(relay.accept).toHaveBeenCalledWith(COMMITMENT, CIPHERTEXT);
  });

  it("answers 415 without a JSON content type", async () => {
    const { relay, post } = setup();
    for (const contentType of [undefined, "text/plain", "application/x-www-form-urlencoded"]) {
      expect(await post({ contentType })).toMatchObject({ status: 415, body: { error: expect.stringMatching(/application\/json/) } });
    }
    expect(relay.accept).not.toHaveBeenCalled();
  });

  it("answers 429 once an address has used up its posts for the minute", async () => {
    const { relay, call, post } = setup({ perMinute: 2 });
    expect((await post()).status).toBe(202);
    expect((await post()).status).toBe(202);
    expect(await post()).toMatchObject({ status: 429, body: { error: expect.stringMatching(/too many requests/) } });
    expect(relay.accept).toHaveBeenCalledTimes(2);

    // Another address has its own bucket, and reads are not limited.
    expect((await post({ ip: "198.51.100.9" })).status).toBe(202);
    expect((await call({ url: `/signals/${COMMITMENT}` })).status).toBe(200);
  });

  it("answers 429 when the relay has too many signals waiting for their commit", async () => {
    const { relay, post } = setup();
    relay.accept.mockImplementation(() => {
      throw new RelayBusyError("too many signals are waiting for their commit; try again shortly");
    });
    expect(await post()).toMatchObject({ status: 429, body: { error: expect.stringMatching(/waiting for their commit/) } });
  });

  it("answers 400 for a body that is not a signal", async () => {
    const { relay, post } = setup();
    expect((await post({ json: { commitment: COMMITMENT } })).status).toBe(400);
    expect((await post({ json: { commitment: 7, ciphertext: CIPHERTEXT } })).status).toBe(400);
    expect((await post({ json: null })).status).toBe(400);
    expect((await post({ body: async () => "{not json" })).status).toBe(400);
    expect(relay.accept).not.toHaveBeenCalled();

    relay.accept.mockImplementation(() => {
      throw new Error("commitment must be 32 bytes of hex");
    });
    expect(await post()).toMatchObject({ status: 400, body: { error: "commitment must be 32 bytes of hex" } });

    const tooLarge = await post({
      body: async () => {
        throw new Error("body too large");
      },
    });
    expect(tooLarge).toMatchObject({ status: 413, body: { error: "the request body is too large" } });
  });
});

describe("reads", () => {
  it("serves health, the job list and single jobs", async () => {
    const { call } = setup();
    expect(await call({ url: "/health" })).toMatchObject({ status: 200, body: { ok: true } });
    expect(await call({ url: "/signals?limit=1" })).toMatchObject({ status: 200, body: [JOB] });
    expect(await call({ url: `/signals/${COMMITMENT}` })).toMatchObject({ status: 200, body: JOB });
    expect(await call({ url: `/signals/${"cd".repeat(32)}` })).toMatchObject({ status: 404, body: { error: "unknown signal" } });
    expect(await call({ url: "/nope" })).toMatchObject({ status: 404, body: { error: "not found" } });
    expect((await call({ method: "DELETE", url: "/signals" })).status).toBe(404);
  });
});

describe("rate limiter", () => {
  it("refills evenly over a minute", () => {
    const limiter = new RateLimiter(30);
    const t0 = 1_000_000;
    for (let i = 0; i < 30; i++) expect(limiter.take("a", t0)).toBe(true);
    expect(limiter.take("a", t0)).toBe(false);
    expect(limiter.take("a", t0 + 1_999)).toBe(false);
    // One token every two seconds at 30 per minute.
    expect(limiter.take("a", t0 + 2_000)).toBe(true);
    expect(limiter.take("a", t0 + 2_000)).toBe(false);
    // A full minute of silence fills the bucket again, and no more than that.
    for (let i = 0; i < 30; i++) expect(limiter.take("a", t0 + 10 * 60_000)).toBe(true);
    expect(limiter.take("a", t0 + 10 * 60_000)).toBe(false);
  });
});

describe("node:http adapter", () => {
  it("carries method, path, origin, content type, remote address and body to the API", async () => {
    const { relay, api } = setup({ perMinute: 1 });
    const server = createServer(nodeListener(api));
    await new Promise<void>((listening) => server.listen(0, "127.0.0.1", listening));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/signals`;
    const post = () =>
      fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", origin: WEB },
        body: JSON.stringify({ commitment: COMMITMENT, ciphertext: CIPHERTEXT }),
      });
    try {
      const accepted = await post();
      expect(accepted.status).toBe(202);
      expect(accepted.headers.get("access-control-allow-origin")).toBe(WEB);
      expect(await accepted.json()).toEqual(JOB);
      expect(relay.accept).toHaveBeenCalledWith(COMMITMENT, CIPHERTEXT);

      // The second post comes from the same address, so the one-per-minute bucket refuses it.
      expect((await post()).status).toBe(429);

      const preflight = await fetch(url, { method: "OPTIONS", headers: { origin: FOREIGN } });
      expect(preflight.status).toBe(204);
      expect(preflight.headers.get("access-control-allow-origin")).toBeNull();
    } finally {
      await new Promise((closed) => server.close(closed));
    }
  });

  it("takes a 256 KiB notebook over a socket and answers 413 past it", async () => {
    const leader = Keypair.random();
    const sessions = new Sessions({ webOrigin: WEB, relayOrigin: "http://relay", network: "testnet" });
    const api = createApi({
      relay: { accept: vi.fn(), get: vi.fn(), list: vi.fn(() => []) },
      health: async () => ({ ok: true }),
      corsOrigins: [WEB],
      rateLimit: new RateLimiter(30),
      sessions,
      notebooks: new Notebooks(),
    });
    const token = await signIn(sessions, leader);
    const server = createServer(nodeListener(api));
    await new Promise<void>((listening) => server.listen(0, "127.0.0.1", listening));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/leaders/${leader.publicKey()}/notebook`;
    const put = (bytes: number) =>
      fetch(url, {
        method: "PUT",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({ ciphertext: Buffer.alloc(bytes, 1).toString("base64") }),
      });
    try {
      expect((await put(MAX_NOTEBOOK_BYTES)).status).toBe(200);
      const over = await put(MAX_NOTEBOOK_BYTES + 4096);
      expect(over.status).toBe(413);
      expect(await over.json()).toEqual({ error: "the request body is too large" });
      expect((await fetch(url, { headers: { authorization: `Bearer ${token}` } })).status).toBe(200);
    } finally {
      await new Promise((closed) => server.close(closed));
    }
  });
});

describe("jobs as served: reason codes only, masked until a vault copied", () => {
  const V = (n: number) => `C${String(n).padStart(55, "A")}`;
  const skips = [
    { vault: V(1), status: "skipped" as const, attempts: 1, reason: "vault holds none of the asset to sell", order: 0 },
    { vault: V(2), status: "skipped" as const, attempts: 1, reason: "asset XLM is not in the vault policy" },
    { vault: V(3), status: "skipped" as const, attempts: 1, reason: "vault is paused" },
    { vault: V(4), status: "failed" as const, attempts: 3, reason: "simulation failed: trapped at 0.1234" },
  ];
  const fanOut = {
    planned: true,
    budgets: [{ [V(9)]: "1234567" }],
    planSkips: { "vault holds none of the asset to sell": 1, "vault is paused": 1, "asset XLM is not in the vault policy": 1 },
    maxInFlight: 1,
  };
  function serve(job: SignalJob, sessions?: Sessions) {
    const api = createApi({
      relay: { accept: vi.fn(() => job), get: vi.fn(() => job), list: vi.fn(() => [job]) },
      health: async () => ({ ok: true }),
      corsOrigins: [],
      rateLimit: new RateLimiter(30),
      sessions,
    });
    const call = (url: string, method = "GET", token?: string) =>
      api({
        method,
        url,
        ip: "203.0.113.7",
        contentType: "application/json",
        authorization: token === undefined ? undefined : `Bearer ${token}`,
        body: async () => JSON.stringify({ commitment: COMMITMENT, ciphertext: CIPHERTEXT }),
      });
    return call;
  }

  it("serves other for no_balance and unsupported while no vault copied, on every job route, and never a reason text", async () => {
    const job: SignalJob = { commitment: COMMITMENT, receivedAt: 1, status: "partial", results: skips, fanOut };
    const call = serve(job);
    for (const res of [await call(`/signals/${COMMITMENT}`), { body: ((await call("/signals")).body as unknown[])[0] }, await call("/signals", "POST")]) {
      const body = res.body as { results: { status: string; reason: string | null }[]; fanOut: Record<string, unknown> };
      // Status and code only, sorted by status then code: no vault, and no order that leads to one.
      expect(body.results).toEqual([
        { status: "skipped", reason: "other" },
        { status: "skipped", reason: "other" },
        { status: "skipped", reason: "paused" },
        { status: "failed", reason: "other" },
      ]);
      expect(body.fanOut).toEqual({ planned: true, budgets: [], planSkips: { other: 2, paused: 1 }, maxInFlight: 1 });
      expect(JSON.stringify(body)).not.toMatch(/asset|policy|XLM|trapped|0\.1234|1234567/);
      expect(JSON.stringify(body)).not.toMatch(new RegExp([1, 2, 3, 4].map(V).join("|")));
    }
    // The relay's own job keeps the texts, for its log.
    expect(job.results[0]!.reason).toBe("vault holds none of the asset to sell");
  });

  it("serves the true codes once a vault copied, but the trade itself only to the job's leader", async () => {
    const leader = Keypair.random();
    const copied = { vault: V(5), status: "submitted" as const, attempts: 1, tx: "tx", ledger: 9, tokenIn: V(7), tokenOut: V(8), amountIn: "5", minOut: "4", amountOut: "4" };
    const job: SignalJob = { commitment: COMMITMENT, receivedAt: 1, status: "partial", leader: leader.publicKey(), results: [...skips, copied], fanOut };
    const sessions = new Sessions({ webOrigin: "http://web", relayOrigin: "http://relay", network: "testnet" });
    const call = serve(job, sessions);

    // Anyone: codes unmasked, but no token, amount, transaction or pool budget.
    for (const res of [await call(`/signals/${COMMITMENT}`), { body: ((await call("/signals")).body as unknown[])[0] }]) {
      const body = res.body as { results: { status: string; reason: string | null }[]; fanOut: Record<string, unknown> };
      expect(body.results).toEqual([
        { status: "submitted", reason: null },
        { status: "skipped", reason: "no_balance" },
        { status: "skipped", reason: "paused" },
        { status: "skipped", reason: "unsupported" },
        { status: "failed", reason: "other" },
      ]);
      expect(body.fanOut).toMatchObject({ budgets: [], planSkips: { no_balance: 1, paused: 1, unsupported: 1 } });
      expect(JSON.stringify(body)).not.toMatch(new RegExp(`${V(7)}|${V(8)}|"tx"|1234567|${[1, 2, 3, 4, 5].map(V).join("|")}`));
    }

    // Another address's session is anyone.
    const other = await signIn(sessions, Keypair.random());
    expect(((await call(`/signals/${COMMITMENT}`, "GET", other)).body as { results: object[] }).results[0]).toEqual({ status: "submitted", reason: null });

    // The leader's own session: everything.
    const own = await signIn(sessions, leader);
    const res = await call(`/signals/${COMMITMENT}`, "GET", own);
    expect(res.headers["cache-control"]).toBe("no-store");
    const body = res.body as { results: object[]; fanOut: Record<string, unknown> };
    expect(body.results[4]).toMatchObject({ vault: V(5), status: "submitted", tx: "tx", amountIn: "5", tokenIn: V(7), reason: null });
    expect(body.results[0]).toEqual({ vault: V(1), status: "skipped", attempts: 1, reason: "no_balance", order: 0 });
    expect(body.fanOut).toMatchObject({ budgets: fanOut.budgets });
  });

  it("serves a run's error text only when it names nothing of the signal", async () => {
    const call = serve({ commitment: COMMITMENT, receivedAt: 1, status: "failed", results: [], error: "enclave: asset XLM is not supported" });
    expect((await call(`/signals/${COMMITMENT}`)).body).toMatchObject({ error: "the run stopped on an error" });
    const planFailed = serve({
      commitment: COMMITMENT,
      receivedAt: 1,
      status: "done",
      results: [],
      fanOut: { planned: false, planError: "enclave: asset XLM is not supported", budgets: [], planSkips: {}, maxInFlight: 1 },
    });
    expect((await planFailed(`/signals/${COMMITMENT}`)).body).toMatchObject({ fanOut: { planError: "the plan could not be made" } });
    const safe = serve({ commitment: COMMITMENT, receivedAt: 1, status: "failed", results: [], error: "commitment never appeared in the Signal Registry" });
    expect((await safe(`/signals/${COMMITMENT}`)).body).toMatchObject({ error: "commitment never appeared in the Signal Registry" });
  });
});
