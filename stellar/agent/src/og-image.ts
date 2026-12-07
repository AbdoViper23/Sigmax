/**
 * Share images: 1200x630 PNG cards for link previews (`/l/:address/og.png`, see `share.ts`).
 *
 * The cards are SVG templates in `assets/` (`og.svg`, the generic card, derived from the web app's
 * `stellar/web/design/og.svg`; `og-leader.svg`, its per-leader variant) rendered to PNG with
 * `@resvg/resvg-js`. Their sealed-signal mock lists only what the product acts on (the trade and
 * its size), never a take-profit or stop-loss, and each says what Sigmax does in plain words.
 *
 * Why `@resvg/resvg-js`: link-preview crawlers (X in particular) refuse SVG, so the card must be a
 * raster image, and the relay already holds the numbers. resvg-js renders SVG in Rust from a
 * prebuilt per-platform binary (no node-gyp, no postinstall script, no headless browser, no system
 * libraries such as libvips or fontconfig), takes font files from disk, and is MPL-2.0. Satori or a
 * headless browser would add tens of MB for a layout this template already fixes.
 *
 * Fonts: static IBM Plex Sans Regular and SemiBold TTFs vendored in `assets/fonts/` (OFL, source in
 * `SOURCE.txt`). System fonts are never loaded, so a render is the same on every host.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { Resvg } from "@resvg/resvg-js";

export const OG_WIDTH = 1200;
export const OG_HEIGHT = 630;

const asset = (name: string) => fileURLToPath(new URL(`../assets/${name}`, import.meta.url));
const FONT_FILES = [asset("fonts/IBMPlexSans-Regular.ttf"), asset("fonts/IBMPlexSans-SemiBold.ttf")];

let templates: { generic: string; leader: string } | undefined;
function load() {
  templates ??= { generic: readFileSync(asset("og.svg"), "utf-8"), leader: readFileSync(asset("og-leader.svg"), "utf-8") };
  return templates;
}

/** Escape text for HTML or XML, in element content and in quoted attributes alike. */
export function escapeXml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** "GABC…WXYZ": the first and last four characters, as the web app shows addresses. */
export function shortAddress(address: string): string {
  return address.length > 9 ? `${address.slice(0, 4)}…${address.slice(-4)}` : address;
}

const grouping = new Intl.NumberFormat("en-US");
export const formatCount = (n: number) => grouping.format(n);

/** The four chain-proven counts' labels, singular or plural. */
export const countLabels = (c: { signals: number; followers: number; finishedTrades: number; copiedTrades: number }) => ({
  signals: c.signals === 1 ? "sealed signal" : "sealed signals",
  followers: c.followers === 1 ? "vault following" : "vaults following",
  finishedTrades: c.finishedTrades === 1 ? "finished trade" : "finished trades",
  copiedTrades: c.copiedTrades === 1 ? "copied trade" : "copied trades",
});

export interface LeaderCard {
  address: string;
  signals: number;
  followers: number;
  /** Closed positions a signal ended (`ReadApi.finishedOf`). */
  finishedTrades: number;
  copiedTrades: number;
  /** For example "Live on Stellar Testnet". */
  networkLine: string;
  /** The leader's home domain, only when its stellar.toml lists the address; shown in full. */
  verifiedDomain?: string | null;
}

/** What Sigmax does, in plain words: on every leader card, under the address (and the domain). */
export const TAGLINE = "Copy this trader's sealed signals from a vault you own.";
/** Room for the lines under the address: from x = 72 to the sealed-signal card at x = 812, less a margin. */
const SUBLINE_WIDTH = 716;
/** Baselines of the line under the address, and of the tagline under a verified domain. */
const LINE_1 = 304;
const LINE_2 = 346;
const FONT_OPTIONS = { fontFiles: FONT_FILES, loadSystemFonts: false, defaultFontFamily: "IBM Plex Sans" };

/** Width in px of `text` in IBM Plex Sans SemiBold at `size`, measured with the card's own fonts. */
function semiboldWidth(text: string, size: number): number {
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="4000" height="${size * 2}">` +
    `<text x="0" y="${size * 1.5}" font-family="IBM Plex Sans" font-weight="600" font-size="${size}">${escapeXml(text)}</text></svg>`;
  // Should the measure fail, assume the widest glyphs (about 0.9 em).
  return new Resvg(svg, { font: FONT_OPTIONS }).getBBox()?.width ?? text.length * size * 0.9;
}

const tagline = (y: number) => `<text x="72" y="${y}" font-family="IBM Plex Sans" font-size="27" fill="#4a5361">${escapeXml(TAGLINE)}</text>`;

/**
 * The lines under the address: "<domain> (verified)" after a check mark, in full (never cut short),
 * its font made smaller when a long domain would reach the card on the right, then the tagline;
 * without a verified domain, the tagline alone.
 */
function subline(domain: string | null | undefined): string {
  if (!domain) return tagline(LINE_1);
  const label = `${domain} (verified)`;
  // The mark and its gap take about 1.5 em.
  const width = semiboldWidth(label, 27);
  const size = Math.max(12, Math.min(27, Math.floor((27 * SUBLINE_WIDTH) / (width + 27 * 1.5))));
  const r = Math.round(size * 0.5);
  const cy = LINE_1 - Math.round(size * 0.36);
  return (
    `<g font-family="IBM Plex Sans" font-weight="600" font-size="${size}" fill="#0a7f5c">` +
    `<circle cx="${72 + r}" cy="${cy}" r="${r}" fill="#0a7f5c"/>` +
    `<path d="M${72 + r * 0.5} ${cy} l${r * 0.35} ${r * 0.35} l${r * 0.65} ${-r * 0.7}" fill="none" stroke="#ffffff" stroke-width="${Math.max(2, Math.round(size / 10))}" stroke-linecap="round" stroke-linejoin="round"/>` +
    `<text x="${72 + 2 * r + 12}" y="${LINE_1}">${escapeXml(label)}</text>` +
    `</g>` +
    tagline(LINE_2)
  );
}

/** The per-leader card's SVG: every value is XML-escaped before it goes into the template. */
export function leaderCardSvg(card: LeaderCard): string {
  const labels = countLabels(card);
  const values: Record<string, string> = {
    ADDRESS: shortAddress(card.address),
    SIGNALS: formatCount(card.signals),
    SIGNALS_LABEL: labels.signals,
    FOLLOWERS: formatCount(card.followers),
    FOLLOWERS_LABEL: labels.followers,
    FINISHED: formatCount(card.finishedTrades),
    FINISHED_LABEL: labels.finishedTrades,
    TRADES: formatCount(card.copiedTrades),
    TRADES_LABEL: labels.copiedTrades,
    NETWORK: card.networkLine,
  };
  return load()
    .leader.replace(/\{\{([A-Z_]+)\}\}/g, (_, key: string) => escapeXml(values[key] ?? ""))
    .replace(/<!--SUBLINE:[^>]*-->/, () => subline(card.verifiedDomain));
}

/** The generic Sigmax card's SVG (see the file comment for how it relates to the web app's `og.png`). */
export function genericCardSvg(): string {
  return load().generic;
}

/** Render an SVG card to PNG at 1200x630. Synchronous: about 50 to 100 ms per card. */
export function renderPng(svg: string): Buffer {
  const resvg = new Resvg(svg, {
    fitTo: { mode: "original" },
    font: FONT_OPTIONS,
  });
  return resvg.render().asPng();
}
