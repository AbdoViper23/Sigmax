import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { describe, expect, it, vi } from "vitest";

import { corsHeaders, createApi, nodeListener, parseCorsOrigins, RateLimiter, type ApiRequest } from "../src/http.js";
import { RelayBusyError, type SignalJob } from "../src/relay.js";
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
        "access-control-allow-headers": "content-type",
        "access-control-allow-methods": "GET, POST, OPTIONS",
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
    expect(tooLarge).toMatchObject({ status: 400, body: { error: "body too large" } });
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
  function serve(job: SignalJob) {
    const api = createApi({
      relay: { accept: vi.fn(() => job), get: vi.fn(() => job), list: vi.fn(() => [job]) },
      health: async () => ({ ok: true }),
      corsOrigins: [],
      rateLimit: new RateLimiter(30),
    });
    const call = (url: string, method = "GET") =>
      api({ method, url, ip: "203.0.113.7", contentType: "application/json", body: async () => JSON.stringify({ commitment: COMMITMENT, ciphertext: CIPHERTEXT }) });
    return call;
  }

  it("serves other for no_balance and unsupported while no vault copied, on every job route, and never a reason text", async () => {
    const job: SignalJob = { commitment: COMMITMENT, receivedAt: 1, status: "partial", results: skips, fanOut };
    const call = serve(job);
    for (const res of [await call(`/signals/${COMMITMENT}`), { body: ((await call("/signals")).body as unknown[])[0] }, await call("/signals", "POST")]) {
      const body = res.body as { results: { vault: string; reason: string | null; order?: number }[]; fanOut: Record<string, unknown> };
      expect(body.results.map((r) => [r.vault, r.reason])).toEqual([
        [V(1), "other"],
        [V(2), "other"],
        [V(3), "paused"],
        [V(4), "other"],
      ]);
      // Nothing else is renamed or dropped from a result.
      expect(body.results[0]).toEqual({ vault: V(1), status: "skipped", attempts: 1, reason: "other", order: 0 });
      expect(body.fanOut).toEqual({ planned: true, budgets: [], planSkips: { other: 2, paused: 1 }, maxInFlight: 1 });
      expect(JSON.stringify(body)).not.toMatch(/asset|policy|XLM|trapped|0\.1234|1234567/);
    }
    // The relay's own job keeps the texts, for its log.
    expect(job.results[0]!.reason).toBe("vault holds none of the asset to sell");
  });

  it("serves the true codes and the budgets once a vault copied", async () => {
    const copied = { vault: V(5), status: "submitted" as const, attempts: 1, tx: "tx", tokenIn: V(7), tokenOut: V(8), amountIn: "5", minOut: "4" };
    const call = serve({ commitment: COMMITMENT, receivedAt: 1, status: "partial", results: [...skips, copied], fanOut });
    const body = (await call(`/signals/${COMMITMENT}`)).body as { results: { reason: string | null }[]; fanOut: Record<string, unknown> };
    expect(body.results.map((r) => r.reason)).toEqual(["no_balance", "unsupported", "paused", "other", null]);
    expect(body.results[4]).toMatchObject({ status: "submitted", tx: "tx", amountIn: "5", reason: null });
    expect(body.fanOut).toMatchObject({ budgets: fanOut.budgets, planSkips: { no_balance: 1, paused: 1, unsupported: 1 } });
  });
});
