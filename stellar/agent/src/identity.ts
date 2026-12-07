/**
 * Leader identity by domain (SEP-1): a leader is shown as "example.com, verified by stellar.toml"
 * only when the link goes both ways:
 *   1. the account's on-chain `home_domain` is `example.com` (only its signers can set it), and
 *   2. `https://example.com/.well-known/stellar.toml` lists the address in `ACCOUNTS`.
 * One direction alone proves nothing. This is the rule stellar.expert applies. It proves control of
 * a domain, not who a person is. The TOML's `NETWORK_PASSPHRASE` is not consulted: leaders are
 * Testnet accounts while most TOMLs declare the public network, so only `ACCOUNTS` is matched.
 *
 *   GET /leaders/:address/identity  -> { address, homeDomain, verified, checkedAt, reason? }
 *
 * `home_domain` is read with Stellar RPC `getLedgerEntries` (the account's ledger entry), not from
 * Horizon: the relay already talks to the deployment's RPC for everything else, so this needs no
 * second endpoint or network setting, and it reads the ledger state itself. (`getAccountEntry` is
 * not used: it reports every failure, an RPC outage included, as "account not found".)
 *
 * The TOML is fetched from the relay, never the browser, behind SSRF guards:
 * - the domain must be a DNS name (letters, digits, hyphens, dots): no IP literal, port or path;
 * - HTTPS on port 443 only, to the fixed SEP-1 path;
 * - every address the name resolves to must be public (no private, loopback, link-local, CGNAT,
 *   multicast, documentation or other reserved range, IPv4 or IPv6); the connection then goes to
 *   that checked address, with the domain as TLS server name, so a second DNS answer cannot
 *   redirect it (DNS rebinding);
 * - no redirects: any status but 200 is a failure (SEP-1 fixes the path);
 * - at most 100 KB (SEP-1's cap), counted while reading, and 5 s for the whole exchange.
 *
 * The TOML is parsed with `smol-toml` (BSD-3-Clause, no dependencies, TOML 1.0): it is already in
 * the tree as a dependency of `@stellar/stellar-sdk`, so it adds no package, and a full parser does
 * not misread `ACCOUNTS` inside a string or a table the way a hand-written scan could.
 *
 * Results, failures included, are cached 10 minutes (a failed RPC read: 1 minute), at most
 * `maxEntries` addresses; concurrent checks of one address share one run, and at most
 * `concurrency` checks run at once.
 */

import { lookup as dnsLookup } from "node:dns/promises";
import { request } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";

import { Keypair, StrKey, xdr, type rpc } from "@stellar/stellar-sdk";
import { parse as parseToml } from "smol-toml";

export interface Identity {
  address: string;
  /** The account's `home_domain`, lowercased; null when it has none or cannot be read. */
  homeDomain: string | null;
  verified: boolean;
  /** ISO-8601 time of the check. */
  checkedAt: string;
  /** Why `verified` is false. Absent when verified. */
  reason?: string;
}

/** An account's ledger entry as far as identity needs it. */
export type AccountRead = { found: false } | { found: true; homeDomain: string };

export interface TomlResponse {
  status: number;
  body: AsyncIterable<Uint8Array>;
  /** Stop reading and drop the connection. */
  close(): void;
}

export interface TomlRequest {
  /** The domain: TLS server name and `Host` header. */
  host: string;
  /** The checked address to connect to. */
  ip: string;
  family: 4 | 6;
  path: string;
  signal: AbortSignal;
}

export interface IdentityDeps {
  readAccount(address: string): Promise<AccountRead>;
  /** Every address `host` resolves to (default: `dns.lookup` with `all: true`). */
  lookup?(host: string): Promise<{ address: string; family: number }[]>;
  /** One HTTPS GET to a pinned address (default: `httpsGet`). */
  get?(req: TomlRequest): Promise<TomlResponse>;
}

export interface IdentityOptions {
  ttlMs?: number;
  /** Cache time of a result whose account read failed (default 60 s). */
  errorTtlMs?: number;
  timeoutMs?: number;
  maxBytes?: number;
  maxEntries?: number;
  concurrency?: number;
  now?: () => number;
}

export const TOML_PATH = "/.well-known/stellar.toml";
const MINUTE = 60_000;

/** Address ranges a stellar.toml fetch must never reach. */
const BLOCKED = (() => {
  const b = new BlockList();
  const v4: [string, number][] = [
    ["0.0.0.0", 8], // "this network"
    ["10.0.0.0", 8], // private
    ["100.64.0.0", 10], // carrier-grade NAT
    ["127.0.0.0", 8], // loopback
    ["169.254.0.0", 16], // link-local, cloud metadata
    ["172.16.0.0", 12], // private
    ["192.0.0.0", 24], // IETF protocol assignments
    ["192.0.2.0", 24], // documentation
    ["192.88.99.0", 24], // 6to4 relay anycast
    ["192.168.0.0", 16], // private
    ["198.18.0.0", 15], // benchmarking
    ["198.51.100.0", 24], // documentation
    ["203.0.113.0", 24], // documentation
    ["224.0.0.0", 4], // multicast
    ["240.0.0.0", 4], // reserved, broadcast
  ];
  const v6: [string, number][] = [
    ["::", 128], // unspecified
    ["::1", 128], // loopback
    ["64:ff9b::", 96], // NAT64
    ["64:ff9b:1::", 48], // local-use NAT64
    ["100::", 64], // discard
    ["2001::", 23], // IETF protocol assignments (Teredo included)
    ["2001:db8::", 32], // documentation
    ["2002::", 16], // 6to4: embeds an IPv4 address
    ["fc00::", 7], // unique local
    ["fe80::", 10], // link-local
    ["fec0::", 10], // site-local (deprecated)
    ["ff00::", 8], // multicast
  ];
  for (const [net, prefix] of v4) b.addSubnet(net, prefix, "ipv4");
  for (const [net, prefix] of v6) b.addSubnet(net, prefix, "ipv6");
  return b;
})();

/**
 * IPv4-mapped IPv6 (`::ffff:0:0/96`), refused outright for IPv6 input. It has a list of its own
 * because `BlockList` matches IPv4 and IPv4-mapped addresses against each other's rules: in
 * `BLOCKED` it would block every IPv4 address.
 */
const MAPPED = (() => {
  const b = new BlockList();
  b.addSubnet("::ffff:0:0", 96, "ipv6");
  return b;
})();

/** True when `ip` is a public unicast address a TOML fetch may connect to. */
export function isPublicAddress(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return !BLOCKED.check(ip, "ipv4");
  if (family === 6) return !BLOCKED.check(ip, "ipv6") && !MAPPED.check(ip, "ipv6");
  return false;
}

/** A DNS name of at least two labels whose last label is not numeric (so never an IPv4 literal). */
export function isDomainName(value: string): boolean {
  if (value.length > 253) return false;
  const labels = value.split(".");
  if (labels.length < 2 || /^[0-9]+$/.test(labels[labels.length - 1]!)) return false;
  return labels.every((l) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(l));
}

/** `home_domain` from the account's ledger entry, read with Stellar RPC `getLedgerEntries`. */
export function rpcAccountReader(server: Pick<rpc.Server, "getLedgerEntries">): (address: string) => Promise<AccountRead> {
  return async (address) => {
    const key = xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId: Keypair.fromPublicKey(address).xdrPublicKey() }));
    const res = await server.getLedgerEntries(key);
    const entry = res.entries[0];
    if (!entry) return { found: false };
    const data = entry.val as unknown as { type?: string; value?: { homeDomain?: unknown } };
    if (data.type !== "account" || !data.value) throw new Error(`unexpected ledger entry type ${String(data.type)}`);
    const raw = data.value.homeDomain;
    const homeDomain = typeof raw === "string" ? raw : raw instanceof Uint8Array ? Buffer.from(raw).toString("latin1") : "";
    return { found: true, homeDomain };
  };
}

/** One HTTPS GET on port 443 to the pinned `ip`, with `host` as TLS server name. Never follows redirects. */
export function httpsGet(req: TomlRequest): Promise<TomlResponse> {
  const pinned: LookupFunction = (_hostname, options, callback) => {
    if (options.all) callback(null, [{ address: req.ip, family: req.family }]);
    else callback(null, req.ip, req.family);
  };
  return new Promise((resolve, reject) => {
    const r = request(
      {
        host: req.host,
        servername: req.host,
        port: 443,
        path: req.path,
        method: "GET",
        headers: { host: req.host, accept: "text/plain, application/toml, */*", "user-agent": "sigmax-relay stellar.toml check" },
        lookup: pinned,
        agent: false,
        signal: req.signal,
      },
      (res) => resolve({ status: res.statusCode ?? 0, body: res, close: () => res.destroy() }),
    );
    r.on("error", reject);
    r.end();
  });
}

interface Entry {
  result: Identity;
  expiresAt: number;
}

export class IdentityVerifier {
  private readonly cache = new Map<string, Entry>();
  private readonly inFlight = new Map<string, Promise<Identity>>();
  private running = 0;
  private readonly waiting: (() => void)[] = [];
  private readonly lookup: NonNullable<IdentityDeps["lookup"]>;
  private readonly get: NonNullable<IdentityDeps["get"]>;
  private readonly ttl: number;
  private readonly errorTtl: number;
  private readonly timeout: number;
  private readonly maxBytes: number;
  private readonly maxEntries: number;
  private readonly concurrency: number;
  private readonly now: () => number;

  constructor(
    private readonly deps: IdentityDeps,
    opts: IdentityOptions = {},
  ) {
    this.lookup = deps.lookup ?? ((host) => dnsLookup(host, { all: true }));
    this.get = deps.get ?? httpsGet;
    this.ttl = opts.ttlMs ?? 10 * MINUTE;
    this.errorTtl = opts.errorTtlMs ?? MINUTE;
    this.timeout = opts.timeoutMs ?? 5_000;
    this.maxBytes = opts.maxBytes ?? 100 * 1024;
    this.maxEntries = opts.maxEntries ?? 2_000;
    this.concurrency = opts.concurrency ?? 4;
    this.now = opts.now ?? Date.now;
  }

  /**
   * The cached result for `address`, possibly stale, or undefined before the first check. Starts a
   * check in the background when there is none or it is stale; that check never rejects.
   */
  peek(address: string): Identity | undefined {
    const entry = this.cache.get(address);
    if (!entry || entry.expiresAt <= this.now()) void this.check(address);
    return entry?.result;
  }

  /** The result for `address`: from the cache while fresh, else checked now. Never rejects. */
  check(address: string): Promise<Identity> {
    const entry = this.cache.get(address);
    if (entry && entry.expiresAt > this.now()) return Promise.resolve(entry.result);
    let run = this.inFlight.get(address);
    if (!run) {
      run = this.limited(() => this.verify(address))
        .catch((e: unknown): [Identity, number] => [this.result(address, null, `check failed: ${message(e)}`), this.errorTtl])
        .then(([result, ttl]) => {
          this.store(address, result, ttl);
          return result;
        })
        .finally(() => this.inFlight.delete(address));
      this.inFlight.set(address, run);
    }
    return run;
  }

  /**
   * The handler for `GET /leaders/:address/identity`, or undefined for any other path. Returning a
   * thunk lets the HTTP layer apply the rate limit before any work is done.
   */
  route(path: string): (() => Promise<{ status: number; body: unknown }>) | undefined {
    const m = /^\/leaders\/([^/]+)\/identity$/.exec(path);
    if (!m) return undefined;
    let address: string;
    try {
      address = decodeURIComponent(m[1]!);
    } catch {
      address = "";
    }
    return async () =>
      StrKey.isValidEd25519PublicKey(address) ? { status: 200, body: await this.check(address) } : { status: 400, body: { error: "not a G... account address" } };
  }

  // -- internals ---------------------------------------------------------------------------

  /** The check itself, with how long to cache its result. */
  private async verify(address: string): Promise<[Identity, number]> {
    let account: AccountRead;
    try {
      account = await this.deps.readAccount(address);
    } catch (e) {
      return [this.result(address, null, `could not read the account: ${message(e)}`), this.errorTtl];
    }
    if (!account.found) return [this.result(address, null, "account not found"), this.ttl];
    const domain = account.homeDomain.trim().toLowerCase();
    if (domain === "") return [this.result(address, null, "no home_domain set"), this.ttl];
    const fail = (reason: string): [Identity, number] => [this.result(address, domain, reason), this.ttl];
    if (!isDomainName(domain)) return fail("home_domain is not a domain name");

    // One deadline for the whole exchange: DNS, connection, response and body.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeout);
    const timedOut = () => fail(`stellar.toml check timed out after ${this.timeout / 1000} s`);
    let text: string;
    try {
      let ips: { address: string; family: number }[];
      try {
        ips = await abortable(this.lookup(domain), controller.signal);
      } catch {
        return controller.signal.aborted ? timedOut() : fail("home_domain does not resolve");
      }
      if (ips.length === 0) return fail("home_domain does not resolve");
      if (ips.some((ip) => !isPublicAddress(ip.address))) return fail("home_domain resolves to a private or reserved address; not fetched");

      try {
        const target = ips[0]!;
        const res = await this.get({ host: domain, ip: target.address, family: target.family === 6 ? 6 : 4, path: TOML_PATH, signal: controller.signal });
        try {
          if (res.status >= 300 && res.status < 400) return fail(`stellar.toml answered with a redirect (HTTP ${res.status}); redirects are refused`);
          if (res.status !== 200) return fail(`stellar.toml not served (HTTP ${res.status})`);
          const chunks: Uint8Array[] = [];
          let size = 0;
          for await (const chunk of res.body) {
            size += chunk.length;
            if (size > this.maxBytes) return fail(`stellar.toml is larger than ${Math.round(this.maxBytes / 1024)} KB`);
            chunks.push(chunk);
          }
          text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
        } finally {
          res.close();
        }
      } catch (e) {
        return controller.signal.aborted ? timedOut() : fail(`stellar.toml fetch failed: ${message(e)}`);
      }
    } finally {
      clearTimeout(timer);
    }

    let accounts: unknown;
    try {
      accounts = parseToml(text).ACCOUNTS;
    } catch {
      return fail("malformed stellar.toml");
    }
    if (accounts === undefined) return fail("stellar.toml has no ACCOUNTS list");
    if (!Array.isArray(accounts) || !accounts.every((a) => typeof a === "string")) return fail("malformed stellar.toml: ACCOUNTS is not a list of strings");
    if (!accounts.some((a) => a.trim() === address)) return fail("stellar.toml does not list this account in ACCOUNTS");
    return [this.result(address, domain), this.ttl];
  }

  private result(address: string, homeDomain: string | null, reason?: string): Identity {
    const out: Identity = { address, homeDomain, verified: reason === undefined, checkedAt: new Date(this.now()).toISOString() };
    if (reason !== undefined) out.reason = reason;
    return out;
  }

  private store(address: string, result: Identity, ttl: number): void {
    this.cache.delete(address);
    this.cache.set(address, { result, expiresAt: this.now() + ttl });
    while (this.cache.size > this.maxEntries) this.cache.delete(this.cache.keys().next().value!);
  }

  /** Run `f` once fewer than `concurrency` checks are running. */
  private async limited<T>(f: () => Promise<T>): Promise<T> {
    // A finishing check hands its slot straight to the next waiter, so `running` never overshoots.
    if (this.running >= this.concurrency) await new Promise<void>((ok) => this.waiting.push(ok));
    else this.running++;
    try {
      return await f();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.running--;
    }
  }
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** `p`, or a rejection as soon as `signal` aborts (the work behind `p` is left to finish on its own). */
function abortable<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((ok, fail) => {
    const onAbort = () => fail(new Error("aborted"));
    if (signal.aborted) return onAbort();
    signal.addEventListener("abort", onAbort, { once: true });
    p.then(ok, fail).finally(() => signal.removeEventListener("abort", onAbort));
  });
}
