/**
 * Share images: 1200x630 PNG cards for link previews (`/l/:address/og.png`, see `share.ts`).
 *
 * The cards are SVG templates in `assets/` (`og.svg` is a copy of `stellar/web/design/og.svg`, the
 * generic card; `og-leader.svg` is its per-leader variant) rendered to PNG with `@resvg/resvg-js`.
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

/** The three chain-proven counts' labels, singular or plural. */
export const countLabels = (c: { signals: number; followers: number; copiedTrades: number }) => ({
  signals: c.signals === 1 ? "sealed signal" : "sealed signals",
  followers: c.followers === 1 ? "vault following" : "vaults following",
  copiedTrades: c.copiedTrades === 1 ? "copied trade" : "copied trades",
});

export interface LeaderCard {
  address: string;
  signals: number;
  followers: number;
  copiedTrades: number;
  /** For example "Live on Stellar Testnet". */
  networkLine: string;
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
    TRADES: formatCount(card.copiedTrades),
    TRADES_LABEL: labels.copiedTrades,
    NETWORK: card.networkLine,
  };
  return load().leader.replace(/\{\{([A-Z_]+)\}\}/g, (_, key: string) => escapeXml(values[key] ?? ""));
}

/** The generic Sigmax card's SVG, the same as the web app's static `og.png`. */
export function genericCardSvg(): string {
  return load().generic;
}

/** Render an SVG card to PNG at 1200x630. Synchronous: about 50 to 100 ms per card. */
export function renderPng(svg: string): Buffer {
  const resvg = new Resvg(svg, {
    fitTo: { mode: "original" },
    font: { fontFiles: FONT_FILES, loadSystemFonts: false, defaultFontFamily: "IBM Plex Sans" },
  });
  return resvg.render().asPng();
}
