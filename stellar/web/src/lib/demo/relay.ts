/**
 * The demo build's relay: every route the app calls, answered from the dataset with the relay's
 * own shapes and rules (owner-only routes want that owner's session token, 401 otherwise; unknown
 * vaults are 404). Sessions open without a prompt: the demo wallet signs at once. Every write
 * (signals, notebook, exits, applications, decisions) is refused with "Disabled in the demo.".
 *
 * `demoRequest` stands in for `request()` (`lib/relay.ts`); `installDemoFetch` serves the few
 * modules that call `fetch` on the relay directly, and refuses every other request that leaves
 * this origin, so the demo never reaches a network.
 */

import { hash } from "@stellar/stellar-sdk";

import { RELAY_URL } from "../deployment";
import { RelayError, type RelayRequestInit } from "../relay";
import { bytesToBase64 } from "../wallet/signature";
import { DEMO_DISABLED, demoBlocked } from "./blocked";
import { type DemoData, demoData, demoKeypair, findSignal, jobOf, leaderDetail } from "./data";

interface Answer {
  status: number;
  json: unknown;
}

const ok = (json: unknown): Answer => ({ status: 200, json });
const fail = (status: number, error: string): Answer => ({ status, json: { error } });
const notFound = () => fail(404, "not found");
const noSession = () => fail(401, "a session token is required");

/** The session token the demo relay hands `address` (one per address; no secret in a demo). */
export const demoToken = (address: string) => `demo-session.${address}`;

const G = /^G[A-Z2-7]{55}$/;
const SESSION_HOURS = 12;

/** The leaders' notebooks, sealed once per leader with the key their demo wallet derives. */
const sealed = /* @__PURE__ */ new Map<string, Promise<string>>();

async function sealedNotebook(d: DemoData, address: string): Promise<string | null> {
  const notes = d.notes.get(address);
  const kp = demoKeypair(d, address);
  if (!notes || !kp) return null;
  let p = sealed.get(address);
  if (!p) {
    p = (async () => {
      const { deriveNotebookKey, encryptNotebook, notebookKeyMessage } = await import("../notebook");
      const signature = new Uint8Array(kp.signMessage(notebookKeyMessage(address)));
      return encryptNotebook(await deriveNotebookKey(signature, address), notes);
    })();
    sealed.set(address, p);
  }
  return p;
}

/** The demo relay's answer to one request. */
export async function demoAnswer(method: string, path: string, token: string | null): Promise<Answer> {
  const d = demoData();
  const url = new URL(path, "http://relay.demo");
  const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  const [root, id, sub] = parts;
  const state = url.searchParams.get("state");
  const isGet = method === "GET";
  const owns = (address: string) => token === demoToken(address);
  const refuse = (): Answer => {
    demoBlocked();
    return fail(403, DEMO_DISABLED);
  };

  if (root === "health" && isGet) return ok(d.health);
  if (root === "index" && id === "status") return ok(d.index);

  if (root === "sessions" && id && method === "POST") {
    if (!G.test(id)) return fail(400, "not a Stellar account");
    if (sub === "challenge") {
      const nonce = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("hex");
      return ok({ message: `Sigmax session\nAddress: ${id}\nNonce: ${nonce}\nThis demo moves no funds.`, expiresAt: new Date(Date.now() + 5 * 60_000).toISOString() });
    }
    if (!sub) return ok({ token: demoToken(id), expiresAt: new Date(Date.now() + SESSION_HOURS * 3_600_000).toISOString() });
  }

  if (root === "roles" && id && isGet) return ok({ address: id, leader: d.applications.approved.includes(id), admin: id === d.admin });

  if (root === "leaders") {
    if (!id) return isGet ? ok(d.leaders.filter((l) => l.listed).map((l) => l.summary)) : notFound();
    if (!G.test(id)) return fail(400, "not a Stellar account");
    const l = d.leaders.find((x) => x.address === id);
    if (!sub && isGet) {
      if (l) return ok(leaderDetail(l, owns(id)));
      return ok({ address: id, signals: 0, lastSignalAt: null, followers: 0, delegatedUsd: "0", copiedTrades: 0, homeDomain: null, verified: false, signalsTotal: 0, listed: false, recentSignals: [], recentTrades: [] });
    }
    if (sub === "identity" && isGet) {
      return ok(d.identity.get(id) ?? { address: id, homeDomain: null, verified: false, checkedAt: new Date().toISOString(), reason: "the account has no home domain" });
    }
    if (sub === "positions" && isGet) {
      if (state === "open") {
        if (!owns(id)) return noSession();
        return ok({ leader: id, state: "open", positions: l?.open ?? [], holdings: l?.holdings ?? {} });
      }
      return ok({ leader: id, state: "closed", positions: l?.closed ?? [] });
    }
    if (sub === "notebook") {
      if (!owns(id)) return noSession();
      if (method === "PUT") return refuse();
      const ciphertext = await sealedNotebook(d, id);
      if (!ciphertext) return ok({ ciphertext: null, etag: null, updatedAt: null });
      return ok({ ciphertext, etag: Buffer.from(hash(Buffer.from(ciphertext))).toString("hex"), updatedAt: new Date(d.now - 10 * 3_600_000).toISOString() });
    }
    return notFound();
  }

  if (root === "applications") {
    if (!id) return method === "POST" ? refuse() : notFound();
    if (!owns(id)) return noSession();
    return ok([...d.applications.pending, ...d.applications.decided].find((a) => a.address === id) ?? null);
  }

  if (root === "admin") {
    if (!token || token !== demoToken(d.admin)) return token ? fail(403, "only the Sigmax admin can do this") : noSession();
    if (id === "applications" && isGet) return ok(d.applications);
    if (id === "leaders" && method === "POST") return refuse();
    return notFound();
  }

  if (root === "vaults") {
    if (!id) {
      const owner = url.searchParams.get("owner");
      if (!owner || !G.test(owner)) return fail(400, "owner must be a Stellar account");
      return ok(
        d.vaults
          .filter((v) => v.state.owner === owner)
          .map((v) => ({ vault: v.vault, leader: v.leader, createdAt: new Date(v.createdAt).toISOString(), netDepositedUsd: v.summary.netDepositedUsd, historyComplete: true })),
      );
    }
    const v = d.vaults.find((x) => x.vault === id);
    const owner = v?.state.owner ?? null;
    if (sub === "exits" && method === "POST") return refuse();
    if (sub === "activity" && isGet) {
      if (!v) return ok([]);
      const openIds = new Set(v.positions.filter((p) => p.state === "open").flatMap((p) => p.entries.map((e) => e.tx)));
      return ok(owner && owns(owner) ? v.activity : v.activity.filter((t) => !openIds.has(t.tx)));
    }
    if (!v) return notFound();
    if (sub === "positions" && isGet) {
      if (state === "open") return owns(owner!) ? ok({ vault: id, state: "open", positions: v.positions.filter((p) => p.state === "open") }) : noSession();
      return ok({ vault: id, state: "closed", positions: v.positions.filter((p) => p.state === "closed") });
    }
    if (sub === "outcomes" && isGet) return owns(owner!) ? ok(v.outcomes) : noSession();
    if (sub === "summary" && isGet) return ok(v.summary);
    return notFound();
  }

  if (root === "signals") {
    if (method === "POST") return refuse();
    if (!id) return ok([]);
    const s = findSignal(d, id);
    return s ? ok(jobOf(s, owns(s.leader))) : notFound();
  }

  return notFound();
}

/** A short wait, so loading states show as they would against a relay. */
const pause = (signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, 120);
    signal?.addEventListener("abort", () => {
      clearTimeout(t);
      reject(new DOMException("Aborted", "AbortError"));
    });
  });

/** `request()` in the demo build: the same contract, from `demoAnswer`. */
export async function demoRequest<T>(path: string, init?: RelayRequestInit): Promise<T> {
  await pause(init?.signal);
  const method = init?.method ?? (init?.body === undefined ? "GET" : "POST");
  const { status, json } = await demoAnswer(method, path, init?.token ?? null);
  if (status >= 400) throw new RelayError((json as { error?: string } | null)?.error ?? `The relay answered HTTP ${status}.`, status, json ?? undefined);
  if (json === null) {
    if (init?.allowNull) return null as T;
    if (init?.allowEmpty) return {} as T;
    throw new RelayError("The relay sent an empty or unreadable answer.", status);
  }
  return json as T;
}

/**
 * Route `fetch` calls on the relay to `demoAnswer`, and refuse any other request that leaves this
 * origin (Friendbot, RPC): the demo build talks to nothing.
 */
export function installDemoFetch(): void {
  if (typeof window === "undefined" || (window as { __sigmaxDemoFetch?: boolean }).__sigmaxDemoFetch) return;
  (window as { __sigmaxDemoFetch?: boolean }).__sigmaxDemoFetch = true;
  const real = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const href = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(href, window.location.href);
    if (href.startsWith(RELAY_URL)) {
      await pause(init?.signal ?? undefined);
      const headers = new Headers(init?.headers);
      const auth = headers.get("authorization");
      const { status, json } = await demoAnswer(init?.method ?? "GET", href.slice(RELAY_URL.length), auth?.startsWith("Bearer ") ? auth.slice(7) : null);
      return new Response(JSON.stringify(json), { status, headers: { "content-type": "application/json" } });
    }
    if (url.origin !== window.location.origin) throw new TypeError("The demo build makes no network requests.");
    return real(input, init);
  };
}

/** The demo wallet's SEP-53 signature of `message` for `address`, standard base64. */
export function demoSignMessage(address: string, message: string): string {
  const kp = demoKeypair(demoData(), address);
  if (!kp) throw new Error("This address has no demo wallet.");
  return bytesToBase64(new Uint8Array(kp.signMessage(message)));
}
