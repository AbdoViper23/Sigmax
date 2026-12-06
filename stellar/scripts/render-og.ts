/**
 * Render the link preview image `web/public/og.png` (1200x630) from `web/design/og.svg`.
 *
 *   cd stellar && npx tsx scripts/render-og.ts
 *
 * The SVG uses the self-hosted IBM Plex Sans, so the page below loads it before the screenshot.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { launch } from "./e2e/harness.js";

const web = join(dirname(fileURLToPath(import.meta.url)), "..", "web");
const svg = readFileSync(join(web, "design", "og.svg"), "utf-8");
// Inlined as a data URL: a page set with setContent cannot load file:// fonts.
const font = `data:font/woff2;base64,${readFileSync(join(web, "public", "fonts", "ibm-plex-sans-latin-wght-normal.woff2")).toString("base64")}`;

const html = `<!doctype html><html><head><style>
@font-face { font-family: "IBM Plex Sans"; src: url("${font}") format("woff2"); font-weight: 100 700; }
html, body { margin: 0; width: 1200px; height: 630px; overflow: hidden; }
</style></head><body>${svg}</body></html>`;

const browser = await launch();
const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
await page.setContent(html);
await page.evaluate(() => document.fonts.ready);
await page.screenshot({ path: join(web, "public", "og.png"), clip: { x: 0, y: 0, width: 1200, height: 630 } });
await browser.close();
console.log("wrote web/public/og.png");
