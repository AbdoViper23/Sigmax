/**
 * Share pages for link previews: what X, Telegram, Discord, LinkedIn and Messages show when someone
 * pastes a leader's link. The web app is a static SPA, so its HTML carries only the generic tags;
 * the relay, which holds the numbers, serves a tiny page per leader instead.
 *
 *   GET /l/:address          HTML with per-leader `og:*` and `twitter:*` tags, a 0-second meta
 *                            refresh and a visible link to the SPA's `/leaders/:address`. Never a
 *                            3xx: crawlers follow redirects and would read the SPA's generic tags.
 *   GET /l/:address/og.png   1200x630 PNG card (see `og-image.ts`)
 *
 * Both answer HEAD too. Rules:
 * - Every number is chain-proven (`ReadApi`'s definitions) and dated in the description, since a
 *   crawler keeps a card for days: sealed signals, vaults following, finished trades (closed
 *   positions a signal ended, `ReadApi.finishedOf`) and copied trades.
 * - An invalid address gets a 404 page; a valid address no leader data names gets a "New leader"
 *   page and the generic card; until the indexer has read the chain once both routes answer 503
 *   with `no-store`, so a crawler never keeps zeros that were never counted.
 * - The page has no script, style or image of its own: its CSP is `default-src 'none'`.
 * - A per-leader PNG is rendered only for a leader the read API knows, and cached in memory per
 *   leader, keyed by that leader's current counts and verified domain. The `?v=` on the `og:image`
 *   URL only busts crawler caches; it is never read here, so a client cannot force a render. It is
 *   `<signals>-<followers>-<copied trades>-<finished trades>` (`new` for a new leader), so it moves
 *   with every count the image shows.
 * - A leader Sigmax does not list (`isListed`, the approved leaders of `leaders.ts`) gets a neutral
 *   page, "Not listed on Sigmax." with its counts and no invitation to copy, and the generic card.
 * - A leader whose `home_domain`'s stellar.toml lists the address (`identity.ts`) gets
 *   "<domain> (verified)" in the title, description, image alt text and image, the domain in full.
 *   For a leader the read API knows, both routes wait for that check (cached, never rejects), so the
 *   first crawler after a restart does not keep a card without it, but at most `identityWaitMs`:
 *   past that the answer shows no domain and is served `no-store`, so no crawler keeps it.
 */

import { createHash } from "node:crypto";

import { StrKey } from "@stellar/stellar-sdk";

import {
  countLabels,
  escapeXml as escapeHtml,
  formatCount,
  genericCardSvg,
  leaderCardSvg,
  OG_HEIGHT,
  OG_WIDTH,
  renderPng,
  shortAddress,
} from "./og-image.js";
import type { IdentityVerifier } from "./identity.js";
import type { LeaderSummary, ReadApi } from "./read-api.js";

export interface ShareResult {
  status: number;
  headers: Record<string, string>;
  body: string | Buffer;
}

export interface ShareOptions {
  read: Pick<ReadApi, "ready" | "summaryOf" | "finishedOf">;
  /** Origin of the web app, for example `https://app.sigmax.example`. */
  webOrigin: string;
  /** Origin this relay is reached at from the internet, for absolute `og:url` and `og:image`. */
  publicOrigin: string;
  /** The deployment's network, for example `testnet`. */
  network: string;
  /** Domain identity checks; absent, no domain is shown. */
  identity?: Pick<IdentityVerifier, "check">;
  /** True for a leader Sigmax lists (the approved ones); absent, every leader is listed. */
  isListed?: (address: string) => boolean;
  /** Longest wait for a domain check before answering without it, in ms (default 2 s). */
  identityWaitMs?: number;
  /** SVG to PNG (default: resvg, `renderPng`). Injectable so tests can count renders. */
  render?: (svg: string) => Buffer;
  now?: () => Date;
  /** Per-leader images kept in memory (default 500); the least recently served goes first. */
  maxCachedImages?: number;
}

/** The page has nothing to load: no script, style, image, frame, form or base. */
export const SHARE_PAGE_CSP = "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const PAGE_CACHE = "public, max-age=300";
const IMAGE_CACHE = "public, max-age=3600";

const dateFormat = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** "Stellar Testnet" for `testnet`, "Stellar" for the public network. */
export function networkName(network: string): string {
  const n = network.toLowerCase();
  if (n === "testnet") return "Stellar Testnet";
  if (n === "futurenet") return "Stellar Futurenet";
  return "Stellar";
}

/** What a leader's page and card show: the summary's counts and its finished trades. */
type ShareStats = LeaderSummary & { finishedTrades: number };

interface CachedImage {
  key: string;
  png: Buffer;
  etag: string;
}

export class SharePages {
  private readonly images = new Map<string, CachedImage>();
  private generic: CachedImage | undefined;
  private readonly render: (svg: string) => Buffer;
  private readonly now: () => Date;
  private readonly maxCached: number;
  /** Renders done, for tests and logs. */
  renders = 0;

  constructor(private readonly o: ShareOptions) {
    this.render = o.render ?? renderPng;
    this.now = o.now ?? (() => new Date());
    this.maxCached = o.maxCachedImages ?? 500;
  }

  /**
   * The handler for `path`, or undefined when it is not under `/l/`. Returning a thunk lets the
   * HTTP layer apply the crawler rate limit before any work is done.
   */
  route(path: string, ifNoneMatch?: string): (() => ShareResult | Promise<ShareResult>) | undefined {
    if (!path.startsWith("/l/")) return undefined;
    const m = /^\/l\/([^/]+)(\/og\.png)?$/.exec(path);
    const address = m ? decode(m[1]!) : undefined;
    if (!m || address === undefined || !StrKey.isValidEd25519PublicKey(address)) {
      return () => html(404, "no-store", notFoundPage());
    }
    const image = m[2] !== undefined;
    return async () => {
      if (!this.o.read.ready) return html(503, "no-store", pendingPage(), { "retry-after": "30" });
      const found = this.o.read.summaryOf(address);
      const summary: ShareStats | undefined = found && { ...found, finishedTrades: this.o.read.finishedOf(address).finishedTrades };
      const { domain, known } = summary ? await this.verifiedDomain(address) : { domain: null, known: true };
      const listed = this.o.isListed?.(address) ?? true;
      const out = image ? this.image(address, summary, domain, ifNoneMatch, listed) : html(200, PAGE_CACHE, this.page(address, summary, domain, listed));
      if (!known) out.headers["cache-control"] = "no-store";
      return out;
    };
  }

  /**
   * The leader's home domain when its stellar.toml lists the address, else null. `known` is false
   * when the check took longer than `identityWaitMs`: the answer goes out without a domain then.
   */
  private async verifiedDomain(address: string): Promise<{ domain: string | null; known: boolean }> {
    if (!this.o.identity) return { domain: null, known: true };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<undefined>((ok) => (timer = setTimeout(() => ok(undefined), this.o.identityWaitMs ?? 2_000)));
    try {
      const id = await Promise.race([this.o.identity.check(address), late]);
      if (!id) return { domain: null, known: false };
      return { domain: id.verified && id.homeDomain ? id.homeDomain : null, known: true };
    } finally {
      clearTimeout(timer);
    }
  }

  // -- page --------------------------------------------------------------------------------

  private page(address: string, s: ShareStats | undefined, domain: string | null, listed = true): string {
    const short = shortAddress(address);
    const net = networkName(this.o.network);
    const asOf = dateFormat.format(this.now());
    const shareUrl = `${this.o.publicOrigin}/l/${address}`;
    const appUrl = `${this.o.webOrigin}/leaders/${address}`;
    let title: string;
    let heading: string;
    let description: string;
    let alt: string;
    let version: string;
    if (s && !listed) {
      const l = countLabels(s);
      const counts =
        `${formatCount(s.signals)} ${l.signals}, ${formatCount(s.followers)} ${l.followers}, ` +
        `${formatCount(s.finishedTrades)} ${l.finishedTrades}, ${formatCount(s.copiedTrades)} ${l.copiedTrades}`;
      title = `Leader ${short}, not listed on Sigmax`;
      heading = `Leader ${short}`;
      description = `As of ${asOf} on ${net}: ${counts}. Not listed on Sigmax.`;
      alt = "Sigmax: Copy traders on the record. Without trusting them. A sealed signal card.";
      version = "unlisted";
    } else if (s) {
      const l = countLabels(s);
      const counts =
        `${formatCount(s.signals)} ${l.signals}, ${formatCount(s.followers)} ${l.followers}, ` +
        `${formatCount(s.finishedTrades)} ${l.finishedTrades}, ${formatCount(s.copiedTrades)} ${l.copiedTrades}`;
      const verified = domain ? `${domain} (verified)` : null;
      title = verified ? `Leader ${short}, ${verified}, on Sigmax` : `Leader ${short} on Sigmax`;
      heading = `Leader ${short}`;
      description = verified
        ? `${verified}. As of ${asOf} on ${net}: ${counts}. Copy from a vault you own, inside limits only you can change.`
        : `As of ${asOf} on ${net}: ${counts}. Copy from a vault you own, inside limits only you can change.`;
      alt = verified ? `Sigmax leader ${short}, ${verified}: ${counts}.` : `Sigmax leader ${short}: ${counts}.`;
      version = `${s.signals}-${s.followers}-${s.copiedTrades}-${s.finishedTrades}`;
    } else {
      title = `New leader ${short} on Sigmax`;
      heading = `New leader ${short}`;
      description = `As of ${asOf} on ${net}, this address has no sealed signals and no vault following it yet.`;
      alt = "Sigmax: Copy traders on the record. Without trusting them. A sealed signal card.";
      version = "new";
    }
    const imageUrl = `${shareUrl}/og.png?v=${version}`;
    const e = escapeHtml;
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${e(title)}</title>
<meta name="description" content="${e(description)}">
<meta property="og:type" content="profile">
<meta property="og:site_name" content="Sigmax">
<meta property="og:url" content="${e(shareUrl)}">
<meta property="og:title" content="${e(title)}">
<meta property="og:description" content="${e(description)}">
<meta property="og:image" content="${e(imageUrl)}">
<meta property="og:image:type" content="image/png">
<meta property="og:image:width" content="${OG_WIDTH}">
<meta property="og:image:height" content="${OG_HEIGHT}">
<meta property="og:image:alt" content="${e(alt)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${e(title)}">
<meta name="twitter:description" content="${e(description)}">
<meta name="twitter:image" content="${e(imageUrl)}">
<meta name="twitter:image:alt" content="${e(alt)}">
<meta http-equiv="refresh" content="0;url=${e(appUrl)}">
</head>
<body>
<h1>${e(heading)}</h1>
<p>${e(description)}</p>
<p><a href="${e(appUrl)}">Open this leader on Sigmax</a></p>
</body>
</html>
`;
  }

  // -- image -------------------------------------------------------------------------------

  private image(address: string, s: ShareStats | undefined, domain: string | null, ifNoneMatch: string | undefined, listed = true): ShareResult {
    // A leader Sigmax does not list gets the generic card: its own card invites people to copy it.
    const img = s && listed ? this.leaderImage(address, s, domain) : (this.generic ??= this.make("generic", genericCardSvg()));
    const headers = { "cache-control": IMAGE_CACHE, etag: img.etag, "x-content-type-options": "nosniff" };
    if (ifNoneMatch !== undefined && matches(ifNoneMatch, img.etag)) return { status: 304, headers, body: "" };
    return { status: 200, headers: { "content-type": "image/png", "content-length": String(img.png.length), ...headers }, body: img.png };
  }

  private leaderImage(address: string, s: ShareStats, domain: string | null): CachedImage {
    const key = `${s.signals}:${s.followers}:${s.copiedTrades}:${s.finishedTrades}:${this.o.network}:${domain ?? ""}`;
    let img = this.images.get(address);
    if (img?.key !== key) {
      img = this.make(
        key,
        leaderCardSvg({
          address,
          signals: s.signals,
          followers: s.followers,
          finishedTrades: s.finishedTrades,
          copiedTrades: s.copiedTrades,
          networkLine: `Live on ${networkName(this.o.network)}`,
          verifiedDomain: domain,
        }),
      );
    }
    // Map order is recency: re-insert on every use, drop the oldest past the cap.
    this.images.delete(address);
    this.images.set(address, img);
    while (this.images.size > this.maxCached) this.images.delete(this.images.keys().next().value!);
    return img;
  }

  private make(key: string, svg: string): CachedImage {
    const png = this.render(svg);
    this.renders++;
    return { key, png, etag: `"${createHash("sha256").update(png).digest("base64url").slice(0, 27)}"` };
  }
}

function decode(segment: string): string | undefined {
  try {
    return decodeURIComponent(segment);
  } catch {
    return undefined;
  }
}

/** `If-None-Match` is `*` or a list of entity tags, possibly weak. */
function matches(header: string, etag: string): boolean {
  return header
    .split(",")
    .map((t) => t.trim().replace(/^W\//, ""))
    .some((t) => t === "*" || t === etag);
}

function html(status: number, cacheControl: string, body: string, extra: Record<string, string> = {}): ShareResult {
  return {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-length": String(Buffer.byteLength(body)),
      "cache-control": cacheControl,
      "content-security-policy": SHARE_PAGE_CSP,
      "x-content-type-options": "nosniff",
      ...extra,
    },
    body,
  };
}

function simplePage(title: string, text: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
</head>
<body>
<h1>${escapeHtml(title)}</h1>
<p>${escapeHtml(text)}</p>
</body>
</html>
`;
}

const notFoundPage = () => simplePage("Not found", "This link does not name a Stellar account address (G...).");
const pendingPage = () => simplePage("Sigmax", "The relay is still reading the chain. Try again in a minute.");
