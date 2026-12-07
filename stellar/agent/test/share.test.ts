import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { describe, expect, it, vi } from "vitest";

import { createApi, nodeListener, parseCorsOrigins, RateLimiter, type ApiRequest } from "../src/http.js";
import type { Identity } from "../src/identity.js";
import { escapeXml, genericCardSvg, leaderCardSvg, renderPng, TAGLINE } from "../src/og-image.js";
import type { LeaderSummary } from "../src/read-api.js";
import { SHARE_PAGE_CSP, SharePages } from "../src/share.js";
import { LEADER, OTHER_LEADER } from "./fakes.js";

const NEWBIE = "GBEFRRTN7A5C47S243CK4FHBHOXNNMZECPBGJABMEOSFHSIPWPXDYE3H";
const OTHER_NEWBIE = "GB4V3MKXUF2MVNV3D3UKYE6YSG5TZ6D35GYXHLR6CAFGCXEC5LFMI3D5";
const PUBLIC = "https://relay.sigmax.example";
const WEB = "https://app.sigmax.example";
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const NOW = new Date("2026-12-07T10:00:00Z");

const stats = (address: string, signals: number, followers: number, copiedTrades: number): LeaderSummary => ({
  address,
  signals,
  lastSignalAt: null,
  followers,
  delegatedUsd: "0",
  copiedTrades,
});

/** `ReadApi.finishedOf` over a map of finished-trade counts. */
const finishedOf = (finished: Map<string, number>) => (a: string) => ({ finishedTrades: finished.get(a) ?? 0, endedByFollowers: 0 });

/** An identity check that answers `identities[address]`, or "no home domain". */
function fakeIdentity(identities: Record<string, Partial<Identity>>) {
  return {
    check: vi.fn(async (address: string): Promise<Identity> => ({
      address,
      homeDomain: null,
      verified: false,
      checkedAt: NOW.toISOString(),
      reason: "no home domain",
      ...identities[address],
    })),
  };
}

function setup(
  opts: { webOrigin?: string; sharePerMinute?: number; readPerMinute?: number; identity?: ReturnType<typeof fakeIdentity>; isListed?: (a: string) => boolean } = {},
) {
  const leaders = new Map<string, LeaderSummary>([
    [LEADER, stats(LEADER, 14, 3, 21)],
    [OTHER_LEADER, stats(OTHER_LEADER, 1, 1, 1)],
  ]);
  /** Finished trades (closed positions a signal ended) per leader. */
  const finished = new Map<string, number>([
    [LEADER, 4],
    [OTHER_LEADER, 1],
  ]);
  const read = { ready: true, summaryOf: (a: string) => leaders.get(a), finishedOf: finishedOf(finished) };
  const render = vi.fn((svg: string) => renderPng(svg));
  const share = new SharePages({ read, webOrigin: opts.webOrigin ?? WEB, publicOrigin: PUBLIC, network: "testnet", render, now: () => NOW, identity: opts.identity, isListed: opts.isListed });
  const reads = { route: vi.fn((path: string) => (path === "/index/status" ? () => ({ status: 200, body: { ready: true } }) : undefined)) };
  const handler = createApi({
    relay: { accept: vi.fn(), get: vi.fn(), list: vi.fn(() => []) },
    health: async () => ({ ok: true }),
    corsOrigins: parseCorsOrigins(undefined),
    rateLimit: new RateLimiter(30),
    read: reads,
    readRateLimit: new RateLimiter(opts.readPerMinute ?? 300),
    share,
    shareRateLimit: new RateLimiter(opts.sharePerMinute ?? 120),
  });
  const get = (url: string, req: Partial<ApiRequest> = {}) => handler({ method: "GET", url, ip: "203.0.113.7", origin: "http://localhost:5174", body: async () => "", ...req });
  return { leaders, finished, read, render, share, handler, get };
}

/** The content of `<meta property|name="key" content="...">`, unescaped. */
function meta(html: string, key: string): string | undefined {
  const m = new RegExp(`<meta (?:property|name)="${key.replace(/[.:]/g, "\\$&")}" content="([^"]*)">`).exec(html);
  return m?.[1]?.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

const text = (raw: unknown) => (typeof raw === "string" ? raw : Buffer.from(raw as Uint8Array).toString("utf-8"));

/** Width and height from the IHDR chunk. */
const pngSize = (png: Buffer) => [png.readUInt32BE(16), png.readUInt32BE(20)];

describe("HTML escaping", () => {
  it("escapes the five HTML-special characters", () => {
    expect(escapeXml(`<a href="x" title='y'>&</a>`)).toBe("&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;");
  });

  it("escapes every interpolated value in the page", async () => {
    const { get } = setup({ webOrigin: `https://app.example/"><script>alert(1)</script>` });
    const res = await get(`/l/${LEADER}`);
    const html = text(res.raw);
    expect(html).not.toContain("<script");
    expect(html).toContain("&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;");
  });

  it("escapes values put into the SVG card", () => {
    const svg = leaderCardSvg({ address: LEADER, signals: 1, followers: 0, finishedTrades: 0, copiedTrades: 0, networkLine: "<Stellar & co>" });
    expect(svg).toContain("&lt;Stellar &amp; co&gt;");
    expect(svg).not.toMatch(/\{\{[A-Z_]+\}\}/);
  });
});

describe("share page", () => {
  it("serves per-leader Open Graph and Twitter tags with chain-proven, dated counts", async () => {
    const { get } = setup();
    const res = await get(`/l/${LEADER}`);
    expect(res.status).toBe(200);
    expect(res.body).toBeUndefined();
    expect(res.headers).toEqual({
      "content-type": "text/html; charset=utf-8",
      "content-length": String(Buffer.byteLength(text(res.raw))),
      "cache-control": "public, max-age=300",
      "content-security-policy": SHARE_PAGE_CSP,
      "x-content-type-options": "nosniff",
    });
    expect(SHARE_PAGE_CSP).toBe("default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");

    const html = text(res.raw);
    const short = `${LEADER.slice(0, 4)}…${LEADER.slice(-4)}`;
    const description = "As of 7 Dec 2026 on Stellar Testnet: 14 sealed signals, 3 vaults following, 4 finished trades, 21 copied trades. Copy from a vault you own, inside limits only you can change.";
    expect(html).toContain(`<title>Leader ${short} on Sigmax</title>`);
    expect(meta(html, "description")).toBe(description);
    expect(meta(html, "og:type")).toBe("profile");
    expect(meta(html, "og:site_name")).toBe("Sigmax");
    expect(meta(html, "og:url")).toBe(`${PUBLIC}/l/${LEADER}`);
    expect(meta(html, "og:title")).toBe(`Leader ${short} on Sigmax`);
    expect(meta(html, "og:description")).toBe(description);
    expect(meta(html, "og:image")).toBe(`${PUBLIC}/l/${LEADER}/og.png?v=14-3-21-4`);
    expect(meta(html, "og:image:width")).toBe("1200");
    expect(meta(html, "og:image:height")).toBe("630");
    expect(meta(html, "og:image:type")).toBe("image/png");
    expect(meta(html, "og:image:alt")).toBe(`Sigmax leader ${short}: 14 sealed signals, 3 vaults following, 4 finished trades, 21 copied trades.`);
    expect(meta(html, "twitter:card")).toBe("summary_large_image");
    expect(meta(html, "twitter:image")).toBe(meta(html, "og:image"));
    expect(meta(html, "twitter:image:alt")).toBe(meta(html, "og:image:alt"));
    expect(html).toContain(`<meta http-equiv="refresh" content="0;url=${WEB}/leaders/${LEADER}">`);
    expect(html).toContain(`<a href="${WEB}/leaders/${LEADER}">Open this leader on Sigmax</a>`);
    // No script, style or CORS: the page is static.
    expect(html).not.toMatch(/<script|<style|style=/);
    expect(Object.keys(res.headers).some((h) => h.startsWith("access-control-"))).toBe(false);
  });

  it("names a verified domain in full in the title, descriptions and alt text, and waits for the check", async () => {
    const domain = "a-very-long-leader-domain.example";
    const identity = fakeIdentity({ [LEADER]: { homeDomain: domain, verified: true, reason: undefined } });
    const { get } = setup({ identity });
    const html = text((await get(`/l/${LEADER}`)).raw);
    const short = `${LEADER.slice(0, 4)}…${LEADER.slice(-4)}`;
    const title = `Leader ${short}, ${domain} (verified), on Sigmax`;
    const description = `${domain} (verified). As of 7 Dec 2026 on Stellar Testnet: 14 sealed signals, 3 vaults following, 4 finished trades, 21 copied trades. Copy from a vault you own, inside limits only you can change.`;
    const alt = `Sigmax leader ${short}, ${domain} (verified): 14 sealed signals, 3 vaults following, 4 finished trades, 21 copied trades.`;
    expect(html).toContain(`<title>${title}</title>`);
    for (const key of ["og:title", "twitter:title"]) expect(meta(html, key)).toBe(title);
    for (const key of ["description", "og:description", "twitter:description"]) expect(meta(html, key)).toBe(description);
    for (const key of ["og:image:alt", "twitter:image:alt"]) expect(meta(html, key)).toBe(alt);
    // The image URL's version is the counts alone: signals, followers, copied trades, finished trades.
    expect(meta(html, "og:image")).toBe(`${PUBLIC}/l/${LEADER}/og.png?v=14-3-21-4`);
    expect(identity.check).toHaveBeenCalledWith(LEADER);
  });

  it("shows no domain that is not verified, and checks none for an address no data names", async () => {
    const identity = fakeIdentity({ [LEADER]: { homeDomain: "impostor.example", verified: false, reason: "address not in ACCOUNTS" } });
    const { get } = setup({ identity });
    const html = text((await get(`/l/${LEADER}`)).raw);
    expect(html).not.toContain("impostor.example");
    expect(html).not.toContain("(verified)");
    await get(`/l/${NEWBIE}`);
    await get(`/l/${NEWBIE}/og.png`);
    expect(identity.check).toHaveBeenCalledTimes(1);
  });

  it("uses singular labels for counts of one", async () => {
    const { get } = setup();
    const html = text((await get(`/l/${OTHER_LEADER}`)).raw);
    expect(meta(html, "og:description")).toContain(": 1 sealed signal, 1 vault following, 1 finished trade, 1 copied trade.");
  });

  it("serves a 'New leader' page with the generic card for a valid address no data names", async () => {
    const { get } = setup();
    const res = await get(`/l/${NEWBIE}`);
    expect(res.status).toBe(200);
    const html = text(res.raw);
    expect(html).toContain("New leader");
    expect(meta(html, "og:title")).toBe(`New leader ${NEWBIE.slice(0, 4)}…${NEWBIE.slice(-4)} on Sigmax`);
    expect(meta(html, "og:description")).toBe("As of 7 Dec 2026 on Stellar Testnet, this address has no sealed signals and no vault following it yet.");
    expect(meta(html, "og:image")).toBe(`${PUBLIC}/l/${NEWBIE}/og.png?v=new`);
  });

  it("does not invite anyone to copy a leader Sigmax does not list, and shows it the generic card", async () => {
    const { get, render } = setup({ isListed: (a) => a !== LEADER });
    const html = text((await get(`/l/${LEADER}`)).raw);
    const short = `${LEADER.slice(0, 4)}…${LEADER.slice(-4)}`;
    expect(meta(html, "og:title")).toBe(`Leader ${short}, not listed on Sigmax`);
    expect(meta(html, "og:description")).toMatch(/^As of 7 Dec 2026 on Stellar Testnet: .*\. Not listed on Sigmax\.$/);
    expect(meta(html, "og:image")).toBe(`${PUBLIC}/l/${LEADER}/og.png?v=unlisted`);
    expect(html).not.toMatch(/Copy from a vault/i);

    await get(`/l/${LEADER}/og.png`);
    expect(render).toHaveBeenCalledTimes(1);
    expect(render.mock.calls[0]![0]).not.toContain("Copy this trader");
    // A listed leader keeps its own page and card.
    expect(meta(text((await get(`/l/${OTHER_LEADER}`)).raw), "og:description")).toContain("Copy from a vault you own");
  });

  it("answers 404 HTML for an invalid address or path", async () => {
    const { get, render } = setup();
    for (const url of ["/l/not-an-address", "/l/not-an-address/og.png", `/l/${LEADER}/other`, `/l/${LEADER}/og.png/x`, "/l/%E0%A4%A", `/l/${LEADER.toLowerCase()}`]) {
      const res = await get(url);
      expect(res.status, url).toBe(404);
      expect(res.headers["content-type"]).toBe("text/html; charset=utf-8");
      expect(res.headers["content-security-policy"]).toBe(SHARE_PAGE_CSP);
      expect(text(res.raw)).toContain("Not found");
    }
    expect(render).not.toHaveBeenCalled();
  });

  it("answers 503 with no-store until the indexer is ready, never zeros", async () => {
    const { get, read, render } = setup();
    read.ready = false;
    for (const url of [`/l/${LEADER}`, `/l/${LEADER}/og.png`]) {
      const res = await get(url);
      expect(res.status).toBe(503);
      expect(res.headers["cache-control"]).toBe("no-store");
      expect(text(res.raw)).not.toContain("New leader");
    }
    expect(render).not.toHaveBeenCalled();
  });

  it("answers HEAD with the headers and no body", async () => {
    const { get } = setup();
    const res = await get(`/l/${LEADER}`, { method: "HEAD" });
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect(res.raw).toBeUndefined();
  });

  it("leaves the JSON routes as they were", async () => {
    const { get } = setup();
    const res = await get("/index/status");
    expect(res).toMatchObject({ status: 200, body: { ready: true }, headers: { "content-type": "application/json" } });
    expect(res.raw).toBeUndefined();
    expect((await get("/l")).body).toEqual({ error: "not found" });
  });
});

describe("share image", () => {
  it("renders a 1200x630 PNG with caching headers", async () => {
    const { get } = setup();
    const res = await get(`/l/${LEADER}/og.png`);
    expect(res.status).toBe(200);
    const png = Buffer.from(res.raw as Uint8Array);
    expect(png.subarray(0, 8).equals(PNG_SIGNATURE)).toBe(true);
    expect(pngSize(png)).toEqual([1200, 630]);
    expect(res.headers).toMatchObject({
      "content-type": "image/png",
      "content-length": String(png.length),
      "cache-control": "public, max-age=3600",
      "x-content-type-options": "nosniff",
    });
    expect(res.headers.etag).toMatch(/^"[A-Za-z0-9_-]{27}"$/);
  });

  it("renders once while the stats are unchanged, whatever the query string, and again when they change", async () => {
    const { get, render, leaders, finished } = setup();
    const first = await get(`/l/${LEADER}/og.png?v=14-3-21-4`);
    const again = await get(`/l/${LEADER}/og.png?v=anything-else`);
    const bare = await get(`/l/${LEADER}/og.png`);
    expect(render).toHaveBeenCalledTimes(1);
    expect(again.headers.etag).toBe(first.headers.etag);
    expect(Buffer.from(bare.raw as Uint8Array).equals(Buffer.from(first.raw as Uint8Array))).toBe(true);

    leaders.set(LEADER, stats(LEADER, 15, 3, 21));
    const changed = await get(`/l/${LEADER}/og.png`);
    expect(render).toHaveBeenCalledTimes(2);
    expect(changed.headers.etag).not.toBe(first.headers.etag);
    expect(render.mock.calls[1]![0]).toContain(">15<");
    await get(`/l/${LEADER}/og.png`);
    expect(render).toHaveBeenCalledTimes(2);

    // Only the finished trades change (a last vault left a signal-closed trade): a new image and URL.
    finished.set(LEADER, 5);
    const more = await get(`/l/${LEADER}/og.png`);
    expect(render).toHaveBeenCalledTimes(3);
    expect(more.headers.etag).not.toBe(changed.headers.etag);
    expect(render.mock.calls[2]![0]).toMatch(/>5<\/text>\s*<text[^>]*>finished trades</);
    expect(meta(text((await get(`/l/${LEADER}`)).raw), "og:image")).toBe(`${PUBLIC}/l/${LEADER}/og.png?v=15-3-21-5`);
  });

  it("answers 304 to a matching If-None-Match", async () => {
    const { get } = setup();
    const { headers } = await get(`/l/${LEADER}/og.png`);
    const res = await get(`/l/${LEADER}/og.png`, { ifNoneMatch: `"other", W/${headers.etag}` });
    expect(res.status).toBe(304);
    expect(res.raw).toBeUndefined();
    expect(res.headers).toMatchObject({ etag: headers.etag, "cache-control": "public, max-age=3600" });
    expect((await get(`/l/${LEADER}/og.png`, { ifNoneMatch: '"stale"' })).status).toBe(200);
  });

  it("serves one generic card, rendered once, for every address no data names", async () => {
    const { get, render } = setup();
    const a = await get(`/l/${NEWBIE}/og.png`);
    const b = await get(`/l/${OTHER_NEWBIE}/og.png`);
    expect(render).toHaveBeenCalledTimes(1);
    expect(render.mock.calls[0]![0]).toContain("Without trusting them.");
    expect(b.headers.etag).toBe(a.headers.etag);
    expect(Buffer.from(a.raw as Uint8Array).subarray(0, 8).equals(PNG_SIGNATURE)).toBe(true);
  });

  it("keeps at most the configured number of leader images", async () => {
    const leaders = new Map([LEADER, OTHER_LEADER].map((a) => [a, stats(a, 1, 1, 1)]));
    const render = vi.fn(() => Buffer.from("png"));
    const share = new SharePages({ read: { ready: true, summaryOf: (a) => leaders.get(a), finishedOf: finishedOf(new Map()) }, webOrigin: WEB, publicOrigin: PUBLIC, network: "testnet", render, maxCachedImages: 1 });
    await share.route(`/l/${LEADER}/og.png`)!();
    await share.route(`/l/${OTHER_LEADER}/og.png`)!();
    await share.route(`/l/${LEADER}/og.png`)!();
    expect(render).toHaveBeenCalledTimes(3);
  });
});

describe("share image: verified domain", () => {
  it("draws the verified domain in full on the card, above the tagline that says what Sigmax does", () => {
    const domain = "abcdefghijklmnopqrstuvwxyz012.io";
    const svg = leaderCardSvg({ address: LEADER, signals: 1, followers: 0, finishedTrades: 0, copiedTrades: 0, networkLine: "x", verifiedDomain: domain });
    expect(TAGLINE).toBe("Copy this trader's sealed signals from a vault you own.");
    expect(svg).toContain(`>${domain} (verified)</text>`);
    // Both lines, the domain first.
    expect(svg.indexOf(`${domain} (verified)`)).toBeLessThan(svg.indexOf(escapeXml(TAGLINE)));
    expect(svg).not.toContain("<!--SUBLINE:");
    const plain = leaderCardSvg({ address: LEADER, signals: 1, followers: 0, finishedTrades: 0, copiedTrades: 0, networkLine: "x" });
    expect(plain).toContain(`>${escapeXml(TAGLINE)}</text>`);
    expect(plain).not.toContain("(verified)");
  });

  it("shows four counts, finished trades among them, and no take-profit or stop-loss on any card", () => {
    const svg = leaderCardSvg({ address: LEADER, signals: 74, followers: 3, finishedTrades: 1, copiedTrades: 1234, networkLine: "x" });
    for (const [n, label] of [["74", "sealed signals"], ["3", "vaults following"], ["1", "finished trade"], ["1,234", "copied trades"]]) {
      expect(svg).toMatch(new RegExp(`>${n}</text>\\s*<text[^>]*>${label}</text>`));
    }
    for (const card of [svg, genericCardSvg()]) {
      expect(card).not.toMatch(/take profit|stop loss|take-profit|stop-loss/i);
      expect(card).toContain(">Trade</text>");
      expect(card).toContain(">Size</text>");
    }
    expect(genericCardSvg()).toContain("A vault you own copies a trader's sealed signals,");
  });

  it("makes the domain's font smaller only when the longest home domain would reach the card on the right", () => {
    const size = (domain: string) => Number(/font-size="(\d+)" fill="#0a7f5c"><circle/.exec(leaderCardSvg({ address: LEADER, signals: 1, followers: 0, finishedTrades: 0, copiedTrades: 0, networkLine: "x", verifiedDomain: domain }))![1]);
    expect(size("sigmax.trade")).toBe(27);
    // `home_domain` holds at most 32 bytes; "w" is the widest glyph.
    const widest = size(`${"w".repeat(29)}.io`);
    expect(widest).toBeLessThan(27);
    expect(widest).toBeGreaterThanOrEqual(16);
  });

  it("escapes the domain on the card", () => {
    const svg = leaderCardSvg({ address: LEADER, signals: 1, followers: 0, finishedTrades: 0, copiedTrades: 0, networkLine: "x", verifiedDomain: "<b>&.example" });
    expect(svg).toContain("&lt;b&gt;&amp;.example (verified)");
  });

  it("answers without a domain, and not to be kept, when the check takes too long", async () => {
    const leaders = new Map([[LEADER, stats(LEADER, 14, 3, 21)]]);
    const identity = { check: vi.fn(() => new Promise<Identity>(() => {})) };
    const share = new SharePages({
      read: { ready: true, summaryOf: (a) => leaders.get(a), finishedOf: finishedOf(new Map()) },
      webOrigin: WEB,
      publicOrigin: PUBLIC,
      network: "testnet",
      render: vi.fn(() => Buffer.from("png")),
      now: () => NOW,
      identity,
      identityWaitMs: 20,
    });
    const page = await share.route(`/l/${LEADER}`)!();
    expect(page.status).toBe(200);
    expect(page.headers["cache-control"]).toBe("no-store");
    expect(String(page.body)).not.toContain("(verified)");
    const image = await share.route(`/l/${LEADER}/og.png`)!();
    expect(image.status).toBe(200);
    expect(image.headers["cache-control"]).toBe("no-store");
  });

  it("renders the card again when the verified domain changes, and keys its cache by it", async () => {
    const identity = fakeIdentity({});
    const { get, render } = setup({ identity });
    const first = await get(`/l/${LEADER}/og.png`);
    expect((await get(`/l/${LEADER}/og.png`)).headers.etag).toBe(first.headers.etag);
    expect(render).toHaveBeenCalledTimes(1);
    identity.check.mockImplementation(async (address: string) => ({ address, homeDomain: "leader.example", verified: true, checkedAt: NOW.toISOString() }));
    const verified = await get(`/l/${LEADER}/og.png`);
    expect(render).toHaveBeenCalledTimes(2);
    expect(verified.headers.etag).not.toBe(first.headers.etag);
    expect(render.mock.calls[1]![0]).toContain("leader.example (verified)");
  });
});

describe("crawler rate limit", () => {
  it("limits /l/ per address in a bucket of its own", async () => {
    const { get, render } = setup({ sharePerMinute: 2, readPerMinute: 1 });
    expect((await get(`/l/${LEADER}`)).status).toBe(200);
    expect((await get(`/l/${LEADER}/og.png`)).status).toBe(200);
    const limited = await get(`/l/${LEADER}/og.png`);
    expect(limited.status).toBe(429);
    expect(limited.headers).toMatchObject({ "content-type": "text/plain; charset=utf-8", "retry-after": "60" });
    expect(render).toHaveBeenCalledTimes(1);
    // Another address has its own bucket, and the read bucket is untouched.
    expect((await get(`/l/${LEADER}`, { ip: "198.51.100.9" })).status).toBe(200);
    expect((await get("/index/status")).status).toBe(200);
    expect((await get("/index/status")).status).toBe(429);
    expect((await get(`/l/${LEADER}`, { ip: "198.51.100.9" })).status).toBe(200);
  });
});

describe("share routes over a socket", () => {
  it("sends the HTML and PNG bytes as they are", async () => {
    const { handler } = setup();
    const server = createServer(nodeListener(handler));
    await new Promise<void>((listening) => server.listen(0, "127.0.0.1", listening));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const page = await fetch(`${base}/l/${LEADER}`, { redirect: "manual" });
      expect(page.status).toBe(200);
      expect(page.headers.get("content-type")).toBe("text/html; charset=utf-8");
      expect(page.headers.get("content-security-policy")).toBe(SHARE_PAGE_CSP);
      expect(await page.text()).toMatch(/^<!doctype html>/);

      const image = await fetch(`${base}/l/${LEADER}/og.png`);
      expect(image.headers.get("content-type")).toBe("image/png");
      const png = Buffer.from(await image.arrayBuffer());
      expect(png.subarray(0, 8).equals(PNG_SIGNATURE)).toBe(true);
      expect(png.length).toBe(Number(image.headers.get("content-length")));

      const cached = await fetch(`${base}/l/${LEADER}/og.png`, { headers: { "if-none-match": image.headers.get("etag")! } });
      expect(cached.status).toBe(304);

      const status = await fetch(`${base}/index/status`);
      expect(await status.json()).toEqual({ ready: true });
    } finally {
      server.close();
    }
  });
});
