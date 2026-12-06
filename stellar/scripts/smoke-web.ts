/**
 * Headless smoke check of the web app against live Testnet: the landing page's live proof strip
 * reads the Enclave Registry, the relay, the pool and the oracle, the main pages render, nothing
 * logs an error, and the phone layout does not scroll sideways. Wallet flows are covered by
 * `pnpm e2e:web` (test wallet bridge, development builds only).
 *
 *   pnpm --filter @sigmax/stellar-web dev   (in another terminal)
 *   pnpm smoke:web
 *
 *   WEB_URL           default http://localhost:5174
 *   CHROMIUM_PATH     browser binary (default: Playwright's cached headless shell)
 *   SCREENSHOT_DIR    where to write page screenshots (default: no screenshots)
 */

import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { chromium } from "playwright-core";

const URL = process.env.WEB_URL ?? "http://localhost:5174";

function cachedHeadlessShell(): string | undefined {
  const root = join(homedir(), ".cache", "ms-playwright");
  if (!existsSync(root)) return undefined;
  const dir = readdirSync(root)
    .filter((d) => d.startsWith("chromium_headless_shell-"))
    .sort()
    .pop();
  const bin = dir && join(root, dir, "chrome-headless-shell-linux64", "chrome-headless-shell");
  return bin && existsSync(bin) ? bin : undefined;
}

async function main() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? cachedHeadlessShell() });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  const shot = async (name: string) => {
    if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: join(process.env.SCREENSHOT_DIR, `${name}.png`), fullPage: true });
  };
  // The landing page's live proof strip reads the registries, the relay, the pool and the oracle.
  const proofSettled = () =>
    page.waitForFunction(() => document.querySelectorAll('[data-testid^="proof-"][data-state="loading"]').length === 0, undefined, {
      timeout: 90_000,
    });

  await page.goto(`${URL}/`);
  await page.locator('[data-testid="proof-market"]').waitFor({ timeout: 30_000 });
  await proofSettled();
  await shot("landing");
  const proofs = await page.locator('[data-testid^="proof-"]').evaluateAll((els) =>
    els.map((e) => `${e.getAttribute("data-testid")} [${e.getAttribute("data-state")}]: ${(e as HTMLElement).innerText.replace(/\n+/g, " / ")}`),
  );
  console.log(`landing:\n${proofs.map((p) => `  ${p}`).join("\n")}`);

  for (const path of ["/leaders", "/portfolio", "/studio", "/network"]) {
    await page.goto(`${URL}${path}`);
    await page.locator("main h1").first().waitFor({ timeout: 30_000 });
    await shot(path.slice(1));
    console.log(`${path}: ${await page.locator("main h1").first().innerText()} (${await page.title()})`);
  }

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${URL}/`);
  await page.locator('[data-testid="proof-market"]').waitFor({ timeout: 30_000 });
  await proofSettled();
  await shot("landing-phone");
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  await browser.close();

  console.log(`phone layout scrolls sideways: ${overflow}`);
  console.log(`console errors: ${errors.length ? `\n  ${errors.join("\n  ")}` : "none"}`);
  if (overflow || errors.length) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
