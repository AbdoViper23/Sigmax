/**
 * The relay's HTTP API as a function from request to response, so it can be tested without a
 * socket, plus the small adapter that serves it with `node:http`.
 *
 *   GET  /health               relayer and channel accounts, swaps in flight at most, enclave mode
 *                              and keys, contract addresses
 *   POST /signals              { commitment, ciphertext } -> 202 job
 *   GET  /signals              recent jobs
 *   GET  /signals/:commitment  one job with per-vault results
 *                              (jobs are served by `publicJob`: each vault's reason is a code from
 *                              `outcomes.ts`, masked while no vault copied; never the reason text)
 *   GET  /leaders, /leaders/:address, /vaults?owner=, /vaults/:vault/activity,
 *        /vaults/:vault/summary, /vaults/:vault/outcomes, /index/status
 *                              read-only chain data (see `read-api.ts`), when a read API is given
 *   GET  /leaders/:address/identity
 *                              the leader's domain verified by stellar.toml (see `identity.ts`)
 *   GET  /l/:address, /l/:address/og.png  (and HEAD)
 *                              link-preview page and image for a leader (see `share.ts`): HTML and
 *                              PNG, not JSON, with no CORS headers
 *
 * `POST /signals` needs no credentials, so it is limited three ways: a token bucket per remote
 * address (429), the relay's cap on signals waiting for a commit (429), and a required
 * `content-type: application/json` (415). The last one makes every browser send a CORS preflight
 * first, and the preflight succeeds only for origins on the allowlist.
 *
 * The read routes have a token bucket per remote address of their own (`readRateLimit`), so page
 * loads never use up a leader's allowance for `POST /signals`. The `/l/` routes have a third one
 * (`shareRateLimit`): link-preview crawlers fetch in bursts and must not use up readers' reads.
 */

import type { IncomingMessage, ServerResponse } from "node:http";

import type { IdentityVerifier } from "./identity.js";
import { publicJob } from "./outcomes.js";
import type { ReadApi } from "./read-api.js";
import { RelayBusyError, type Relay } from "./relay.js";
import type { SharePages } from "./share.js";

/** Origins allowed when `CORS_ORIGIN` is not set: the web app's dev server. */
export const DEFAULT_CORS_ORIGINS = "http://localhost:5174,http://127.0.0.1:5174";

const MAX_BODY = 32 * 1024;
const MINUTE_MS = 60_000;

export interface ApiRequest {
  method: string;
  /** Request target as received, for example `/signals/ab…?x=1`. */
  url: string;
  origin?: string;
  contentType?: string;
  /** Remote address: the key of the rate limit. Proxy headers are not trusted. */
  ip: string;
  /** The `If-None-Match` header, for the share image's ETag. */
  ifNoneMatch?: string;
  /** Reads the request body. Rejects when it is larger than the limit. */
  body: () => Promise<string>;
}

export interface ApiResponse {
  status: number;
  headers: Record<string, string>;
  /** Sent as JSON; absent for an empty response. */
  body?: unknown;
  /** Sent as is, in place of `body` (HTML and PNG of the share routes). */
  raw?: string | Uint8Array;
}

export interface ApiOptions {
  relay: Pick<Relay, "accept" | "get" | "list">;
  /** Body of `GET /health`. */
  health: () => Promise<unknown>;
  /** Origins a browser may call from (see `parseCorsOrigins`). */
  corsOrigins: readonly string[];
  /** Limits `POST /signals` per remote address. */
  rateLimit: RateLimiter;
  /** Read-only data routes; absent, those paths answer 404. */
  read?: Pick<ReadApi, "route">;
  /** Limits the read routes per remote address (default: unlimited). */
  readRateLimit?: RateLimiter;
  /** `GET /leaders/:address/identity`; absent, that path answers 404. Counted as a read. */
  identity?: Pick<IdentityVerifier, "route">;
  /** Link-preview routes under `/l/`; absent, those paths answer 404. */
  share?: Pick<SharePages, "route">;
  /** Limits the `/l/` routes per remote address (default: unlimited). */
  shareRateLimit?: RateLimiter;
}

/**
 * A token bucket per key: `perMinute` requests at once, refilled evenly over a minute.
 *
 * A bucket counts credit in units of 1/60000 of a request, the amount one millisecond refills at
 * one request per minute, so the arithmetic stays in whole numbers.
 */
export class RateLimiter {
  private readonly buckets = new Map<string, { credit: number; at: number }>();
  private readonly capacity: number;
  private sweptAt = 0;

  constructor(private readonly perMinute: number) {
    this.capacity = perMinute * MINUTE_MS;
  }

  /** Spend one request of `key`. False when it has less than one left. */
  take(key: string, now = Date.now()): boolean {
    this.sweep(now);
    const bucket = this.buckets.get(key) ?? { credit: this.capacity, at: now };
    const credit = Math.min(this.capacity, bucket.credit + (now - bucket.at) * this.perMinute);
    const allowed = credit >= MINUTE_MS;
    this.buckets.set(key, { credit: allowed ? credit - MINUTE_MS : credit, at: now });
    return allowed;
  }

  /** Once a minute, drop the buckets idle for a minute: they are full again, the same as absent. */
  private sweep(now: number): void {
    if (now - this.sweptAt < MINUTE_MS) return;
    this.sweptAt = now;
    for (const [key, bucket] of this.buckets) {
      if (now - bucket.at >= MINUTE_MS) this.buckets.delete(key);
    }
  }
}

/**
 * Parse `CORS_ORIGIN`: a comma-separated allowlist of origins. An entry `*` allows any origin, and
 * an empty value allows none.
 */
export function parseCorsOrigins(value: string = DEFAULT_CORS_ORIGINS): string[] {
  return value
    .split(",")
    .map((origin) => origin.trim().replace(/\/$/, ""))
    .filter((origin) => origin !== "");
}

const CORS_GRANT = {
  "access-control-allow-headers": "content-type",
  "access-control-allow-methods": "GET, POST, OPTIONS",
};

/**
 * CORS headers for a request from `origin`. The origin is echoed only when it is on the
 * allowlist; any other request gets no CORS header, so a browser on a foreign page refuses the
 * exchange. `Vary: Origin` tells caches the answer depends on who asks.
 */
export function corsHeaders(allowed: readonly string[], origin: string | undefined): Record<string, string> {
  if (allowed.includes("*")) return { "access-control-allow-origin": "*", ...CORS_GRANT };
  if (origin === undefined || !allowed.includes(origin)) return { vary: "Origin" };
  return { vary: "Origin", "access-control-allow-origin": origin, ...CORS_GRANT };
}

const isJson = (contentType: string | undefined) => contentType?.split(";")[0]?.trim().toLowerCase() === "application/json";

/** Build the request handler. It never rejects: every failure becomes a response. */
export function createApi(opts: ApiOptions): (req: ApiRequest) => Promise<ApiResponse> {
  return async (req) => {
    const cors = corsHeaders(opts.corsOrigins, req.origin);
    const reply = (status: number, body?: unknown): ApiResponse =>
      body === undefined ? { status, headers: cors } : { status, headers: { "content-type": "application/json", ...cors }, body };
    try {
      const url = new URL(req.url, "http://localhost");
      const path = url.pathname;
      if (req.method === "OPTIONS") return reply(204);
      const share = req.method === "GET" || req.method === "HEAD" ? opts.share?.route(path, req.ifNoneMatch) : undefined;
      if (share) return await serveShare(share, req.method === "HEAD", opts.shareRateLimit?.take(req.ip) ?? true);
      if (req.method === "GET" && path === "/health") return reply(200, await opts.health());
      if (req.method === "POST" && path === "/signals") {
        if (!opts.rateLimit.take(req.ip)) return reply(429, { error: "too many requests from this address; try again in a minute" });
        if (!isJson(req.contentType)) return reply(415, { error: "content-type must be application/json" });
        const body = JSON.parse(await req.body()) as { commitment?: unknown; ciphertext?: unknown } | null;
        if (typeof body?.commitment !== "string" || typeof body.ciphertext !== "string" || !body.commitment || !body.ciphertext) {
          return reply(400, { error: "commitment and ciphertext are required" });
        }
        return reply(202, publicJob(opts.relay.accept(body.commitment, body.ciphertext)));
      }
      if (req.method === "GET" && path === "/signals") return reply(200, opts.relay.list().map(publicJob));
      const m = /^\/signals\/([0-9a-fA-F]{64})$/.exec(path);
      if (req.method === "GET" && m) {
        const job = opts.relay.get(m[1]!);
        return job ? reply(200, publicJob(job)) : reply(404, { error: "unknown signal" });
      }
      const identity = req.method === "GET" ? opts.identity?.route(path) : undefined;
      if (identity) {
        if (opts.readRateLimit && !opts.readRateLimit.take(req.ip)) return reply(429, { error: "too many requests from this address; try again in a minute" });
        const out = await identity();
        return reply(out.status, out.body);
      }
      const read = req.method === "GET" ? opts.read?.route(path, url.searchParams) : undefined;
      if (read) {
        if (opts.readRateLimit && !opts.readRateLimit.take(req.ip)) return reply(429, { error: "too many requests from this address; try again in a minute" });
        const out = read();
        return reply(out.status, out.body);
      }
      return reply(404, { error: "not found" });
    } catch (e) {
      if (e instanceof RelayBusyError) return reply(429, { error: e.message });
      return reply(400, { error: e instanceof Error ? e.message : String(e) });
    }
  };
}

type ShareOut = { status: number; headers: Record<string, string>; body: string | Buffer };

/** A share route's answer: its own headers (no CORS), the body raw, none for HEAD. */
async function serveShare(
  handler: () => ShareOut | Promise<ShareOut>,
  head: boolean,
  allowed: boolean,
): Promise<ApiResponse> {
  let out;
  if (!allowed) {
    const text = "Too many requests from this address; try again in a minute.\n";
    out = { status: 429, headers: { "content-type": "text/plain; charset=utf-8", "content-length": String(text.length), "retry-after": "60" }, body: text };
  } else {
    try {
      out = await handler();
    } catch {
      const text = "The preview could not be made.\n";
      out = { status: 500, headers: { "content-type": "text/plain; charset=utf-8", "content-length": String(text.length), "cache-control": "no-store" }, body: text };
    }
  }
  return head || out.status === 304 ? { status: out.status, headers: out.headers } : { status: out.status, headers: out.headers, raw: out.body };
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((ok, fail) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        fail(new Error("body too large"));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => ok(Buffer.concat(chunks).toString("utf-8")));
    req.on("error", fail);
  });
}

/** Serve `api` as a `node:http` request listener. */
export function nodeListener(api: (req: ApiRequest) => Promise<ApiResponse>): (req: IncomingMessage, res: ServerResponse) => void {
  return (req, res) => {
    api({
      method: req.method ?? "GET",
      url: req.url ?? "/",
      origin: req.headers.origin,
      contentType: req.headers["content-type"],
      ip: req.socket.remoteAddress ?? "unknown",
      ifNoneMatch: req.headers["if-none-match"],
      body: () => readBody(req),
    })
      .then((out) => {
        res.writeHead(out.status, out.headers);
        if (out.raw !== undefined) res.end(out.raw);
        else res.end(out.body === undefined ? undefined : JSON.stringify(out.body));
      })
      .catch(() => res.destroy());
  };
}
