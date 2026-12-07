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
 *                              `outcomes.ts`, masked while no vault copied; never the reason text.
 *                              Vault addresses, tokens, amounts, transactions and pool budgets only
 *                              to the job's leader, with its session token; anyone else gets each
 *                              result's status and reason code only)
 *   GET  /leaders, /leaders/:address, /leaders/:address/positions, /vaults?owner=,
 *        /vaults/:vault/activity, /vaults/:vault/summary, /vaults/:vault/outcomes,
 *        /vaults/:vault/positions, /index/status
 *                              read-only chain data (see `read-api.ts`), when a read API is given;
 *                              a leader's open positions and holdings need its session token, a
 *                              vault's open positions and outcomes its owner's
 *   POST /sessions/:address/challenge, POST /sessions/:address
 *                              sign-in of any account by a SEP-53 signed challenge (see
 *                              `session.ts`); `/leaders/:address/session/challenge` and
 *                              `/leaders/:address/session` are the same routes under their old names
 *   POST /vaults/:vault/exits  { withdrawTx, saleTx } with the vault owner's session token: record
 *                              the owner's exit from a trade, checked on-chain (see `exits.ts`)
 *   GET, PUT /leaders/:address/notebook
 *                              the leader's encrypted notebook (see `notebook.ts`), with its session token
 *   GET  /leaders/:address/identity
 *                              the leader's domain verified by stellar.toml (see `identity.ts`)
 *   GET  /roles/:address       { address, leader, admin }: whether Sigmax approved the address as a
 *                              leader, and whether it is the admin (see `leaders.ts`); public
 *   POST /applications         { name, contact, style } with the applicant's session token: apply
 *                              to lead -> 201 application (400 on a field, 409 when one is pending
 *                              or the address is approved)
 *   GET  /applications/:address
 *                              that address's application or null, with its session token
 *   GET  /admin/applications   { pending, decided, approved }, with the admin's session token
 *   POST /admin/leaders/:address
 *                              { action: approve | reject | remove } with the admin's session
 *                              token -> { approved }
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
 * The session routes have a fourth (`sessionRateLimit`), notebook writes a bucket per leader
 * address (`notebookRateLimit`) besides the read bucket of the remote address, and exit records a
 * bucket per remote address (`exitRateLimit`): each one costs the relay RPC reads. Applications and
 * the admin's decisions use the session bucket, the role and application reads the read bucket,
 * and each new application also a slow bucket per remote address (`applyRateLimit`, per hour).
 *
 * Sessions. `Authorization: Bearer <token>` (from `POST /sessions/:address`) names the caller's
 * address; a missing, expired or forged token is the same as none. A token gives no role by
 * itself: each route checks the address against the one it serves (the leader, the vault's owner,
 * the applicant or the admin). Every answer that depends on it, and every session, notebook, exit,
 * application and admin answer, is sent `cache-control: no-store`. The session, notebook, exit,
 * application and admin routes require `content-type: application/json` on POST and PUT, as
 * `POST /signals` does.
 */

import type { IncomingMessage, ServerResponse } from "node:http";

import { StrKey } from "@stellar/stellar-sdk";

import type { ExitRecorder } from "./exits.js";
import type { IdentityVerifier } from "./identity.js";
import type { Decision, LeaderBook } from "./leaders.js";
import { MAX_NOTEBOOK_BYTES, type Notebooks } from "./notebook.js";
import { publicJob } from "./outcomes.js";
import type { ReadApi } from "./read-api.js";
import { RelayBusyError, type Relay } from "./relay.js";
import type { Sessions } from "./session.js";
import type { SharePages } from "./share.js";

/** Origins allowed when `CORS_ORIGIN` is not set: the web app's dev server. */
export const DEFAULT_CORS_ORIGINS = "http://localhost:5174,http://127.0.0.1:5174";

const MAX_BODY = 32 * 1024;
/** A notebook PUT: 256 KiB of ciphertext in base64, plus the JSON around it. */
const MAX_NOTEBOOK_BODY = Math.ceil(MAX_NOTEBOOK_BYTES / 3) * 4 + 1024;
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
  /** The `Authorization` header: a session token (`Bearer ...`, `session.ts`). */
  authorization?: string;
  /** Reads the request body. Rejects when it is larger than `max` bytes (default 32 KiB). */
  body: (max?: number) => Promise<string>;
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
  /** Sessions; absent, the session routes answer 404 and no token is honoured. */
  sessions?: Pick<Sessions, "challenge" | "open" | "verify">;
  /** Limits the session routes per remote address (default: unlimited). */
  sessionRateLimit?: RateLimiter;
  /** `POST /vaults/:vault/exits` (needs `sessions`); absent, that route answers 404. */
  exits?: Pick<ExitRecorder, "record">;
  /** Limits exit records per remote address (default: unlimited). */
  exitRateLimit?: RateLimiter;
  /** Leader notebooks (needs `sessions`); absent, those routes answer 404. */
  notebooks?: Pick<Notebooks, "get" | "put">;
  /** Limits notebook writes per leader address (default: unlimited). */
  notebookRateLimit?: RateLimiter;
  /**
   * True for an address that may keep a notebook: one the chain knows as a leader (default: any).
   * Keeps throwaway keys from filling the relay's disk.
   */
  isLeader?: (address: string) => boolean;
  /**
   * Approved leaders and applications (`leaders.ts`): `GET /roles/:address`, and with `sessions`
   * the application and admin routes. Absent, those paths answer 404.
   */
  leaderBook?: Pick<LeaderBook, "isApproved" | "isAdmin" | "apply" | "applicationOf" | "list" | "decide">;
  /**
   * Limits new applications per remote address (default: unlimited). Only a valid application
   * that would be stored spends from it, so a typo or a duplicate costs nothing.
   */
  applyRateLimit?: RateLimiter;
}

/**
 * A token bucket per key: `perWindow` requests at once, refilled evenly over `windowMs` (default a
 * minute, so `perWindow` is per minute).
 *
 * A bucket counts credit in units of 1/`windowMs` of a request, the amount one millisecond refills
 * at one request per window, so the arithmetic stays in whole numbers.
 */
export class RateLimiter {
  private readonly buckets = new Map<string, { credit: number; at: number }>();
  private readonly capacity: number;
  private sweptAt = 0;

  constructor(
    private readonly perWindow: number,
    private readonly windowMs: number = MINUTE_MS,
  ) {
    this.capacity = perWindow * windowMs;
  }

  /** Spend one request of `key`. False when it has less than one left. */
  take(key: string, now = Date.now()): boolean {
    this.sweep(now);
    const bucket = this.buckets.get(key) ?? { credit: this.capacity, at: now };
    const credit = Math.min(this.capacity, bucket.credit + (now - bucket.at) * this.perWindow);
    const allowed = credit >= this.windowMs;
    this.buckets.set(key, { credit: allowed ? credit - this.windowMs : credit, at: now });
    return allowed;
  }

  /** Once a window, drop the buckets idle for a window: they are full again, the same as absent. */
  private sweep(now: number): void {
    if (now - this.sweptAt < this.windowMs) return;
    this.sweptAt = now;
    for (const [key, bucket] of this.buckets) {
      if (now - bucket.at >= this.windowMs) this.buckets.delete(key);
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
  "access-control-allow-headers": "content-type, authorization",
  "access-control-allow-methods": "GET, POST, PUT, OPTIONS",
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

const TOO_MANY = { error: "too many requests from this address; try again in a minute" };

/** Build the request handler. It never rejects: every failure becomes a response. */
export function createApi(opts: ApiOptions): (req: ApiRequest) => Promise<ApiResponse> {
  return async (req) => {
    const cors = corsHeaders(opts.corsOrigins, req.origin);
    // Answers that depend on who asks are never cached, and say so.
    let personal = req.authorization !== undefined;
    const reply = (status: number, body?: unknown): ApiResponse => {
      const headers = personal ? { ...cors, "cache-control": "no-store", vary: cors.vary ? `${cors.vary}, Authorization` : "Authorization" } : cors;
      return body === undefined ? { status, headers } : { status, headers: { "content-type": "application/json", ...headers }, body };
    };
    try {
      const url = new URL(req.url, "http://localhost");
      const path = url.pathname;
      if (req.method === "OPTIONS") return reply(204);
      const share = req.method === "GET" || req.method === "HEAD" ? opts.share?.route(path, req.ifNoneMatch) : undefined;
      if (share) return await serveShare(share, req.method === "HEAD", opts.shareRateLimit?.take(req.ip) ?? true);
      if (req.method === "GET" && path === "/health") return reply(200, await opts.health());
      const viewer = opts.sessions?.verify(req.authorization) ?? null;
      if (req.method === "POST" && path === "/signals") {
        if (!opts.rateLimit.take(req.ip)) return reply(429, TOO_MANY);
        if (!isJson(req.contentType)) return reply(415, { error: "content-type must be application/json" });
        const body = JSON.parse(await req.body()) as { commitment?: unknown; ciphertext?: unknown } | null;
        if (typeof body?.commitment !== "string" || typeof body.ciphertext !== "string" || !body.commitment || !body.ciphertext) {
          return reply(400, { error: "commitment and ciphertext are required" });
        }
        const job = opts.relay.accept(body.commitment, body.ciphertext);
        return reply(202, publicJob(job, job.leader !== undefined && viewer === job.leader));
      }
      if (req.method === "GET" && path === "/signals") return reply(200, opts.relay.list().map((j) => publicJob(j, j.leader !== undefined && viewer === j.leader)));
      const m = /^\/signals\/([0-9a-fA-F]{64})$/.exec(path);
      if (req.method === "GET" && m) {
        const job = opts.relay.get(m[1]!);
        return job ? reply(200, publicJob(job, job.leader !== undefined && viewer === job.leader)) : reply(404, { error: "unknown signal" });
      }

      const session = opts.sessions ? (/^\/sessions\/([^/]+)(\/challenge)?$/.exec(path) ?? /^\/leaders\/([^/]+)\/session(\/challenge)?$/.exec(path)) : null;
      if (session && opts.sessions) {
        personal = true;
        if (req.method !== "POST") return reply(405, { error: "use POST" });
        if (opts.sessionRateLimit && !opts.sessionRateLimit.take(req.ip)) return reply(429, TOO_MANY);
        if (!isJson(req.contentType)) return reply(415, { error: "content-type must be application/json" });
        const address = decodeURIComponent(session[1]!);
        if (session[2]) {
          const out = opts.sessions.challenge(address);
          return out.ok ? reply(200, out.value) : reply(out.status, { error: out.error });
        }
        const body = JSON.parse(await req.body()) as { message?: unknown; signature?: unknown } | null;
        const out = opts.sessions.open(address, body?.message, body?.signature);
        return out.ok ? reply(200, out.value) : reply(out.status, { error: out.error });
      }

      const notebook = opts.sessions && opts.notebooks ? /^\/leaders\/([^/]+)\/notebook$/.exec(path) : null;
      if (notebook && opts.notebooks) {
        personal = true;
        if (req.method !== "GET" && req.method !== "PUT") return reply(405, { error: "use GET or PUT" });
        if (opts.readRateLimit && !opts.readRateLimit.take(req.ip)) return reply(429, TOO_MANY);
        const address = decodeURIComponent(notebook[1]!);
        if (viewer === null || viewer !== address) return reply(401, { error: "the notebook is served only to its leader: sign in with the leader's wallet" });
        if (req.method === "GET") return reply(200, await opts.notebooks.get(address));
        if (opts.notebookRateLimit && !opts.notebookRateLimit.take(address)) return reply(429, { error: "too many notebook writes; try again in a minute" });
        if (!isJson(req.contentType)) return reply(415, { error: "content-type must be application/json" });
        if (opts.isLeader && !opts.isLeader(address)) {
          return reply(403, { error: "only an address with a signal on-chain or a following vault keeps a notebook; try again once it is indexed" });
        }
        const body = JSON.parse(await req.body(MAX_NOTEBOOK_BODY)) as { ciphertext?: unknown; expect?: unknown } | null;
        const out = await opts.notebooks.put(address, body?.ciphertext, body && "expect" in body ? body.expect : undefined);
        return out.ok ? reply(200, { etag: out.etag, updatedAt: out.updatedAt }) : reply(out.status, { error: out.error, ...(out.etag !== undefined ? { etag: out.etag } : {}) });
      }

      const exit = opts.sessions && opts.exits ? /^\/vaults\/([^/]+)\/exits$/.exec(path) : null;
      if (exit && opts.exits) {
        personal = true;
        if (req.method !== "POST") return reply(405, { error: "use POST" });
        if (opts.exitRateLimit && !opts.exitRateLimit.take(req.ip)) return reply(429, TOO_MANY);
        if (!isJson(req.contentType)) return reply(415, { error: "content-type must be application/json" });
        const vault = decodeURIComponent(exit[1]!);
        if (viewer === null) return reply(401, { error: "recording an exit needs the vault owner's session: sign in with the owner's wallet", code: "no_session" });
        const body = JSON.parse(await req.body()) as unknown;
        const out = await opts.exits.record(vault, viewer, body);
        return reply(out.status, out.body);
      }

      const book = opts.leaderBook;
      const roles = book ? /^\/roles\/([^/]+)$/.exec(path) : null;
      if (roles && book) {
        if (req.method !== "GET") return reply(405, { error: "use GET" });
        if (opts.readRateLimit && !opts.readRateLimit.take(req.ip)) return reply(429, TOO_MANY);
        const address = decodeURIComponent(roles[1]!);
        if (!StrKey.isValidEd25519PublicKey(address)) return reply(400, { error: "not a G... account address" });
        return reply(200, { address, leader: book.isApproved(address), admin: book.isAdmin(address) });
      }
      if (book && opts.sessions && path === "/applications") {
        personal = true;
        if (req.method !== "POST") return reply(405, { error: "use POST" });
        if (opts.sessionRateLimit && !opts.sessionRateLimit.take(req.ip)) return reply(429, TOO_MANY);
        if (!isJson(req.contentType)) return reply(415, { error: "content-type must be application/json" });
        if (viewer === null) return reply(401, { error: "applying needs your session: sign in with your wallet" });
        const admit = opts.applyRateLimit ? () => opts.applyRateLimit!.take(req.ip) : undefined;
        const out = await book.apply(viewer, JSON.parse(await req.body()) as unknown, admit);
        return out.ok ? reply(201, out.value) : reply(out.status, { error: out.error });
      }
      const application = book && opts.sessions ? /^\/applications\/([^/]+)$/.exec(path) : null;
      if (application && book) {
        personal = true;
        if (req.method !== "GET") return reply(405, { error: "use GET" });
        if (opts.readRateLimit && !opts.readRateLimit.take(req.ip)) return reply(429, TOO_MANY);
        const address = decodeURIComponent(application[1]!);
        if (viewer === null || viewer !== address) return reply(401, { error: "an application is served only to its address: sign in with that wallet" });
        return reply(200, book.applicationOf(address));
      }
      if (book && opts.sessions && path === "/admin/applications") {
        personal = true;
        if (req.method !== "GET") return reply(405, { error: "use GET" });
        if (opts.readRateLimit && !opts.readRateLimit.take(req.ip)) return reply(429, TOO_MANY);
        if (viewer === null) return reply(401, { error: "sign in with the admin's wallet" });
        if (!book.isAdmin(viewer)) return reply(403, { error: "only the Sigmax admin reads applications" });
        return reply(200, book.list());
      }
      const decision = book && opts.sessions ? /^\/admin\/leaders\/([^/]+)$/.exec(path) : null;
      if (decision && book) {
        personal = true;
        if (req.method !== "POST") return reply(405, { error: "use POST" });
        if (opts.sessionRateLimit && !opts.sessionRateLimit.take(req.ip)) return reply(429, TOO_MANY);
        if (!isJson(req.contentType)) return reply(415, { error: "content-type must be application/json" });
        if (viewer === null) return reply(401, { error: "sign in with the admin's wallet" });
        if (!book.isAdmin(viewer)) return reply(403, { error: "only the Sigmax admin decides on leaders" });
        const body = JSON.parse(await req.body()) as { action?: unknown } | null;
        // `decide` checks the action itself.
        const out = await book.decide(decodeURIComponent(decision[1]!), body?.action as Decision);
        return out.ok ? reply(200, { approved: out.value }) : reply(out.status, { error: out.error });
      }

      const identity = req.method === "GET" ? opts.identity?.route(path) : undefined;
      if (identity) {
        if (opts.readRateLimit && !opts.readRateLimit.take(req.ip)) return reply(429, TOO_MANY);
        const out = await identity();
        return reply(out.status, out.body);
      }
      const read = req.method === "GET" ? opts.read?.route(path, url.searchParams, viewer) : undefined;
      if (read) {
        if (opts.readRateLimit && !opts.readRateLimit.take(req.ip)) return reply(429, TOO_MANY);
        const out = await read();
        return reply(out.status, out.body);
      }
      return reply(404, { error: "not found" });
    } catch (e) {
      if (e instanceof RelayBusyError) return reply(429, { error: e.message });
      if (e instanceof Error && e.message === "body too large") return reply(413, { error: "the request body is too large" });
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

/**
 * Read a request body of at most `max` bytes. Past it, the rest is drained unread and the read
 * fails, so the 413 still reaches the client; the listener then closes the connection.
 */
function readBody(req: IncomingMessage, max = MAX_BODY): Promise<string> {
  return new Promise((ok, fail) => {
    let size = 0;
    let over = false;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => {
      if (over) return;
      size += c.length;
      if (size > max) {
        over = true;
        chunks.length = 0;
        fail(new Error("body too large"));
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
      authorization: req.headers.authorization,
      body: (max) => readBody(req, max),
    })
      .then((out) => {
        // An oversized body is not read to its end: close the connection after the answer.
        res.writeHead(out.status, out.status === 413 ? { ...out.headers, connection: "close" } : out.headers);
        if (out.raw !== undefined) res.end(out.raw);
        else res.end(out.body === undefined ? undefined : JSON.stringify(out.body));
      })
      .catch(() => res.destroy());
  };
}
