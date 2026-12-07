import { describe, expect, it, vi } from "vitest";

import { createApi, parseCorsOrigins, RateLimiter, type ApiRequest } from "../src/http.js";
import {
  IdentityVerifier,
  isDomainName,
  isPublicAddress,
  TOML_PATH,
  type AccountRead,
  type IdentityDeps,
  type TomlRequest,
  type TomlResponse,
} from "../src/identity.js";
import { LEADER, OTHER_LEADER } from "./fakes.js";

const PUBLIC_IP = "93.184.216.34";
const T0 = Date.parse("2026-12-07T10:00:00Z");

const toml = (accounts: string[]) => `# stellar.toml
NETWORK_PASSPHRASE = "Public Global Stellar Network ; September 2015"
ACCOUNTS = [
  ${accounts.map((a) => `"${a}"`).join(",\n  ")},
]

[DOCUMENTATION]
ORG_NAME = "Example"
`;

async function* chunks(...parts: (string | Uint8Array)[]): AsyncIterable<Uint8Array> {
  for (const p of parts) yield typeof p === "string" ? Buffer.from(p) : p;
}

interface Fake {
  account?: AccountRead | Error;
  ips?: { address: string; family: number }[] | Error;
  status?: number;
  body?: () => AsyncIterable<Uint8Array>;
}

function setup(fake: Fake = {}, opts: { timeoutMs?: number } = {}) {
  let now = T0;
  const closed = vi.fn();
  const deps = {
    readAccount: vi.fn(async (_address: string): Promise<AccountRead> => {
      const a = fake.account ?? { found: true, homeDomain: "Example.COM" };
      if (a instanceof Error) throw a;
      return a;
    }),
    lookup: vi.fn(async (_host: string) => {
      const ips = fake.ips ?? [{ address: PUBLIC_IP, family: 4 }];
      if (ips instanceof Error) throw ips;
      return ips;
    }),
    get: vi.fn(async (_req: TomlRequest): Promise<TomlResponse> => ({
      status: fake.status ?? 200,
      body: (fake.body ?? (() => chunks(toml([OTHER_LEADER, LEADER]))))(),
      close: closed,
    })),
  } satisfies IdentityDeps;
  const verifier = new IdentityVerifier(deps, { now: () => now, timeoutMs: opts.timeoutMs });
  return { deps, verifier, closed, advance: (ms: number) => (now += ms) };
}

describe("identity: address and domain guards", () => {
  it("accepts public unicast addresses only", () => {
    for (const ip of ["93.184.216.34", "8.8.8.8", "2606:4700:4700::1111"]) expect(isPublicAddress(ip), ip).toBe(true);
    for (const ip of [
      "10.1.2.3",
      "127.0.0.1",
      "169.254.169.254",
      "172.20.0.1",
      "192.168.1.1",
      "100.64.0.1",
      "0.0.0.0",
      "224.0.0.1",
      "255.255.255.255",
      "::1",
      "::",
      "fd00::1",
      "fe80::1",
      "::ffff:127.0.0.1",
      "::ffff:8.8.8.8",
      "64:ff9b::a00:1",
      "2002:a00:1::1",
      "ff02::1",
      "not-an-ip",
    ]) {
      expect(isPublicAddress(ip), ip).toBe(false);
    }
  });

  it("accepts DNS names only: no IP literal, port, path or single label", () => {
    for (const d of ["example.com", "sub.example-1.co.uk", "xn--bcher-kva.example"]) expect(isDomainName(d), d).toBe(true);
    for (const d of ["127.0.0.1", "localhost", "example.com:8443", "example.com/x", "-bad.com", "a..com", "exa mple.com", "[::1]", "Example.com", ""]) {
      expect(isDomainName(d), d).toBe(false);
    }
  });
});

describe("identity: verification", () => {
  it("verifies when the home domain's stellar.toml lists the address", async () => {
    const { deps, verifier, closed } = setup();
    const id = await verifier.check(LEADER);
    expect(id).toEqual({ address: LEADER, homeDomain: "example.com", verified: true, checkedAt: new Date(T0).toISOString() });
    expect(deps.lookup).toHaveBeenCalledWith("example.com");
    expect(deps.get).toHaveBeenCalledWith(expect.objectContaining({ host: "example.com", ip: PUBLIC_IP, family: 4, path: TOML_PATH }));
    expect(TOML_PATH).toBe("/.well-known/stellar.toml");
    expect(closed).toHaveBeenCalled();
  });

  it("does not verify when ACCOUNTS does not list the address", async () => {
    const { verifier } = setup({ body: () => chunks(toml([OTHER_LEADER])) });
    expect(await verifier.check(LEADER)).toMatchObject({ homeDomain: "example.com", verified: false, reason: "stellar.toml does not list this account in ACCOUNTS" });
  });

  it("does not verify an address that only appears outside the top-level ACCOUNTS", async () => {
    const body = `ACCOUNTS = ["${OTHER_LEADER}"]\n[[CURRENCIES]]\nissuer = "${LEADER}"\ndesc = """ACCOUNTS = ["${LEADER}"]"""\n`;
    const { verifier } = setup({ body: () => chunks(body) });
    expect(await verifier.check(LEADER)).toMatchObject({ verified: false, reason: "stellar.toml does not list this account in ACCOUNTS" });
  });

  it("reports an account without a home_domain without fetching anything", async () => {
    const { deps, verifier } = setup({ account: { found: true, homeDomain: "" } });
    expect(await verifier.check(LEADER)).toMatchObject({ homeDomain: null, verified: false, reason: "no home_domain set" });
    expect(deps.lookup).not.toHaveBeenCalled();
    expect(deps.get).not.toHaveBeenCalled();
  });

  it("reports an account that does not exist", async () => {
    const { verifier } = setup({ account: { found: false } });
    expect(await verifier.check(LEADER)).toMatchObject({ homeDomain: null, verified: false, reason: "account not found" });
  });

  it("refuses a home_domain that is not a DNS name", async () => {
    for (const homeDomain of ["127.0.0.1", "example.com:8443", "localhost"]) {
      const { deps, verifier } = setup({ account: { found: true, homeDomain } });
      expect(await verifier.check(LEADER), homeDomain).toMatchObject({ verified: false, reason: "home_domain is not a domain name" });
      expect(deps.lookup).not.toHaveBeenCalled();
    }
  });

  it("refuses a stellar.toml larger than 100 KB, and stops reading it", async () => {
    let served = 0;
    const big = async function* () {
      for (let i = 0; i < 1000; i++) {
        served++;
        yield new Uint8Array(10 * 1024).fill(0x23);
      }
    };
    const { verifier, closed } = setup({ body: big });
    expect(await verifier.check(LEADER)).toMatchObject({ homeDomain: "example.com", verified: false, reason: "stellar.toml is larger than 100 KB" });
    expect(served).toBe(11);
    expect(closed).toHaveBeenCalled();
  });

  it("accepts a stellar.toml of exactly 100 KB", async () => {
    const body = toml([LEADER]);
    const padded = body + "#".repeat(100 * 1024 - Buffer.byteLength(body));
    const { verifier } = setup({ body: () => chunks(padded) });
    expect(await verifier.check(LEADER)).toMatchObject({ verified: true });
  });

  it("refuses redirects", async () => {
    for (const status of [301, 302, 307, 308]) {
      const { verifier } = setup({ status });
      expect(await verifier.check(LEADER)).toMatchObject({
        verified: false,
        reason: `stellar.toml answered with a redirect (HTTP ${status}); redirects are refused`,
      });
    }
    const { verifier } = setup({ status: 404 });
    expect(await verifier.check(LEADER)).toMatchObject({ verified: false, reason: "stellar.toml not served (HTTP 404)" });
  });

  it("refuses a domain that resolves to a private, loopback or link-local address, without connecting", async () => {
    for (const ips of [
      [{ address: "10.0.0.5", family: 4 }],
      [{ address: "127.0.0.1", family: 4 }],
      [{ address: "169.254.169.254", family: 4 }],
      [{ address: "::1", family: 6 }],
      [{ address: "fe80::1", family: 6 }],
      // One bad answer among good ones is enough: the connection could land on either.
      [
        { address: PUBLIC_IP, family: 4 },
        { address: "192.168.0.10", family: 4 },
      ],
    ]) {
      const { deps, verifier } = setup({ ips });
      expect(await verifier.check(LEADER)).toMatchObject({
        homeDomain: "example.com",
        verified: false,
        reason: "home_domain resolves to a private or reserved address; not fetched",
      });
      expect(deps.get).not.toHaveBeenCalled();
    }
  });

  it("reports a domain that does not resolve", async () => {
    const { verifier } = setup({ ips: new Error("ENOTFOUND") });
    expect(await verifier.check(LEADER)).toMatchObject({ verified: false, reason: "home_domain does not resolve" });
  });

  it("reports malformed TOML", async () => {
    for (const body of [`ACCOUNTS = ["${LEADER}"`, "ACCOUNTS = = 1", `ACCOUNTS = ["${LEADER}"]\nACCOUNTS = []`]) {
      const { verifier } = setup({ body: () => chunks(body) });
      expect(await verifier.check(LEADER), body).toMatchObject({ verified: false, reason: "malformed stellar.toml" });
    }
    const notList = setup({ body: () => chunks(`ACCOUNTS = "${LEADER}"`) });
    expect(await notList.verifier.check(LEADER)).toMatchObject({ verified: false, reason: "malformed stellar.toml: ACCOUNTS is not a list of strings" });
    const invalidUtf8 = setup({ body: () => chunks(new Uint8Array([0x41, 0xff, 0xfe])) });
    expect(await invalidUtf8.verifier.check(LEADER)).toMatchObject({ verified: false });
    const none = setup({ body: () => chunks('NETWORK_PASSPHRASE = "x"\n') });
    expect(await none.verifier.check(LEADER)).toMatchObject({ verified: false, reason: "stellar.toml has no ACCOUNTS list" });
  });

  it("times out a slow server", async () => {
    const { deps, verifier } = setup({}, { timeoutMs: 30 });
    deps.get.mockImplementation(async (req: TomlRequest) => ({
      status: 200,
      body: (async function* () {
        await new Promise((_, fail) => req.signal.addEventListener("abort", () => fail(new Error("aborted"))));
        yield new Uint8Array();
      })(),
      close: () => {},
    }));
    expect(await verifier.check(LEADER)).toMatchObject({ verified: false, reason: "stellar.toml check timed out after 0.03 s" });
  });

  it("times out a DNS lookup that never answers, under the same deadline", async () => {
    const { deps, verifier } = setup({}, { timeoutMs: 30 });
    deps.lookup.mockImplementation(() => new Promise(() => {}));
    expect(await verifier.check(LEADER)).toMatchObject({ verified: false, reason: "stellar.toml check timed out after 0.03 s" });
    expect(deps.get).not.toHaveBeenCalled();
  });

  it("reports an RPC failure and retries it sooner than other results", async () => {
    const { deps, verifier, advance } = setup({ account: new Error("rpc down") });
    expect(await verifier.check(LEADER)).toMatchObject({ homeDomain: null, verified: false, reason: "could not read the account: rpc down" });
    advance(59_000);
    await verifier.check(LEADER);
    expect(deps.readAccount).toHaveBeenCalledTimes(1);
    advance(2_000);
    await verifier.check(LEADER);
    expect(deps.readAccount).toHaveBeenCalledTimes(2);
  });
});

describe("identity: cache", () => {
  it("caches a result for 10 minutes and shares one run between concurrent checks", async () => {
    const { deps, verifier, advance } = setup();
    const [a, b] = await Promise.all([verifier.check(LEADER), verifier.check(LEADER)]);
    expect(a).toBe(b);
    expect(deps.readAccount).toHaveBeenCalledTimes(1);
    advance(9 * 60_000);
    await verifier.check(LEADER);
    expect(deps.readAccount).toHaveBeenCalledTimes(1);
    advance(60_000);
    await verifier.check(LEADER);
    expect(deps.readAccount).toHaveBeenCalledTimes(2);
  });

  it("peek returns nothing at first, starts a background check, then returns its result", async () => {
    const { deps, verifier } = setup();
    expect(verifier.peek(LEADER)).toBeUndefined();
    expect(verifier.peek(LEADER)).toBeUndefined();
    await vi.waitFor(() => expect(verifier.peek(LEADER)).toMatchObject({ verified: true }));
    expect(deps.readAccount).toHaveBeenCalledTimes(1);
  });

  it("a background check that fails never rejects", async () => {
    const { verifier, deps } = setup();
    deps.lookup.mockImplementation(() => {
      throw new Error("synchronous throw");
    });
    verifier.peek(LEADER);
    await vi.waitFor(() => expect(verifier.peek(LEADER)).toMatchObject({ verified: false }));
  });
});

describe("identity: HTTP route", () => {
  function api(verifier: IdentityVerifier, readPerMinute = 300) {
    const handler = createApi({
      relay: { accept: vi.fn(), get: vi.fn(), list: vi.fn(() => []) },
      health: async () => ({ ok: true }),
      corsOrigins: parseCorsOrigins(undefined),
      rateLimit: new RateLimiter(30),
      identity: verifier,
      readRateLimit: new RateLimiter(readPerMinute),
    });
    return (url: string, req: Partial<ApiRequest> = {}) => handler({ method: "GET", url, ip: "203.0.113.7", body: async () => "", ...req });
  }

  it("serves GET /leaders/:address/identity as JSON, counted as a read", async () => {
    const { verifier } = setup();
    const get = api(verifier, 2);
    const res = await get(`/leaders/${LEADER}/identity`);
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toBe("application/json");
    expect(res.body).toEqual({ address: LEADER, homeDomain: "example.com", verified: true, checkedAt: new Date(T0).toISOString() });
    expect((await get("/leaders/not-an-address/identity")).status).toBe(400);
    expect((await get(`/leaders/${LEADER}/identity`)).status).toBe(429);
  });
});
