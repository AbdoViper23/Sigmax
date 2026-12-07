/**
 * Shared machinery for the web e2e harness (`pnpm e2e:web`): browser launch, the test wallet
 * bridge, per-page checks (console errors, axe, sideways scroll, title) and screenshots.
 *
 * The bridge: in development builds the app uses `window.__sigmaxTestWallet` when it exists
 * (stellar/web/src/lib/wallet/test-bridge.ts). The harness exposes two Node functions with
 * `exposeFunction` and assembles the bridge from them in an init script, so the secret key never
 * enters the page: the page hands Node an unsigned envelope and gets a signed one back. Messages
 * (the leader's session challenge and notebook key) are signed the same way, as SEP-53.
 */

import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import AxeBuilder from "@axe-core/playwright";
import { keypairSigner } from "@sigmax/stellar-client";
import type { Keypair } from "@stellar/stellar-sdk";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";

export const WIDTHS = [1280, 390] as const;
export type Width = (typeof WIDTHS)[number];
const HEIGHT: Record<Width, number> = { 1280: 900, 390: 844 };

export function cachedHeadlessShell(): string | undefined {
  const root = join(homedir(), ".cache", "ms-playwright");
  if (!existsSync(root)) return undefined;
  const dir = readdirSync(root)
    .filter((d) => d.startsWith("chromium_headless_shell-"))
    .sort()
    .pop();
  const bin = dir && join(root, dir, "chrome-headless-shell-linux64", "chrome-headless-shell");
  return bin && existsSync(bin) ? bin : undefined;
}

export interface Issue {
  where: string;
  kind: "console" | "pageerror" | "axe" | "overflow" | "title" | "assert";
  detail: string;
}

/** What a journey gets: one place to open pages, record problems and save screenshots. */
export class Harness {
  readonly issues: Issue[] = [];
  /** The first line of every message the test wallet signed (SEP-53), in order, across contexts. */
  readonly signedMessages: string[] = [];
  private shots = 0;

  constructor(
    readonly browser: Browser,
    readonly baseUrl: string,
    readonly outDir: string,
    /** The wallet the "connected" contexts sign with. Its secret stays in this process. */
    readonly wallet: Keypair,
  ) {
    mkdirSync(outDir, { recursive: true });
  }

  /** A fresh context at `width`, with reduced motion so screenshots show end states. */
  async context(width: Width, opts: { wallet: boolean; walletNetwork?: string; colorScheme?: "light" | "dark" }): Promise<BrowserContext> {
    const ctx = await this.browser.newContext({ viewport: { width, height: HEIGHT[width] }, reducedMotion: "reduce", colorScheme: opts.colorScheme ?? "light", deviceScaleFactor: 1 });
    if (opts.wallet) await installWalletBridge(ctx, this.wallet, opts.walletNetwork, (m) => this.signedMessages.push(m.split("\n")[0] ?? ""));
    return ctx;
  }

  /** A page whose console errors and uncaught exceptions are recorded against `label()`. */
  async page(ctx: BrowserContext, label: () => string): Promise<Page> {
    const page = await ctx.newPage();
    page.on("console", (m) => {
      if (m.type() === "error") this.issues.push({ where: label(), kind: "console", detail: m.text() });
    });
    page.on("pageerror", (e) => this.issues.push({ where: label(), kind: "pageerror", detail: e.message }));
    return page;
  }

  fail(where: string, detail: string) {
    this.issues.push({ where, kind: "assert", detail });
  }

  /** Screenshot (full page unless `fullPage: false`), numbered in the order taken. Returns the file path. */
  async shot(page: Page, name: string, opts: { fullPage?: boolean } = {}): Promise<string> {
    const file = join(this.outDir, `${String(++this.shots).padStart(3, "0")}-${name}.png`);
    await page.screenshot({ path: file, fullPage: opts.fullPage ?? true });
    return file;
  }

  /**
   * The 390 px check: the page must not scroll sideways, and no visible content may stick out of
   * the viewport (content clipped by an `overflow: hidden` ancestor does not scroll, so the first
   * test alone misses it). Decorative layers (`aria-hidden`) are ignored, and so is content inside
   * a strip marked `data-scroll-strip` (one that scrolls sideways on its own by design, such as the
   * profile's tab list) while the strip itself fits the viewport.
   */
  async checkNoSideScroll(page: Page, where: string) {
    const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (over > 0) this.issues.push({ where, kind: "overflow", detail: `page is ${over}px wider than the viewport` });
    const clipped = await page.evaluate(`(() => {
      const out = [];
      for (const el of document.querySelectorAll("main h1, main h2, main h3, main p, main a, main button, main li, main dd, main figure, main [data-slot]")) {
        if (el.closest("[aria-hidden=true]")) continue;
        const strip = el.closest("[data-scroll-strip]");
        if (strip) {
          const s = strip.getBoundingClientRect();
          if (s.left >= -1 && s.right <= window.innerWidth + 1) continue;
        }
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        if (r.right > window.innerWidth + 1 || r.left < -1) out.push(el.tagName.toLowerCase() + (el.className && typeof el.className === "string" ? "." + el.className.split(" ")[0] : "") + " right=" + Math.round(r.right));
      }
      return out.slice(0, 5);
    })()`);
    if ((clipped as string[]).length) this.issues.push({ where, kind: "overflow", detail: `content outside the viewport: ${(clipped as string[]).join(", ")}` });
  }

  async checkTitle(page: Page, where: string, expected: string) {
    // The router sets the title after the route renders; give it a moment.
    await page.waitForFunction((t) => document.title === t, expected, { timeout: 5_000 }).catch(() => undefined);
    const title = await page.title();
    if (title !== expected) this.issues.push({ where, kind: "title", detail: `title is "${title}", expected "${expected}"` });
  }

  /** axe-core, WCAG 2.1 A and AA rules; serious and critical violations are issues. */
  async checkA11y(page: Page, where: string) {
    const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
    for (const v of result.violations) {
      if (v.impact !== "serious" && v.impact !== "critical") continue;
      const targets = v.nodes
        .slice(0, 3)
        .map((n) => n.target.join(" "))
        .join(" | ");
      this.issues.push({ where, kind: "axe", detail: `${v.impact} ${v.id}: ${v.help} (${v.nodes.length} nodes: ${targets})` });
    }
  }
}

/**
 * Answer the relay's role check (`GET /roles/:address`) with "approved leader" for `address`, so a
 * random, unfunded test wallet gets the studio for layout checks. Nothing is relayed for it: the
 * relay itself still refuses an unapproved leader's signals.
 */
export async function stubLeaderRole(ctx: BrowserContext, address: string): Promise<void> {
  await ctx.route(
    (url) => url.pathname === `/roles/${address}`,
    (route) => {
      if (route.request().method() === "OPTIONS") return route.fallback();
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        headers: { "access-control-allow-origin": "*" },
        body: JSON.stringify({ address, leader: true, admin: false }),
      });
    },
  );
}

/**
 * Open a tab with `data-testid="tab-<id>"` (the network page's): click its trigger and wait until
 * it is selected and its panel is shown.
 */
export async function openTab(page: Page, id: string, timeout = 30_000): Promise<void> {
  const tab = page.locator(`[data-testid="tab-${id}"]`);
  await tab.click({ timeout });
  await page.waitForFunction((t) => document.querySelector(`[data-testid="tab-${t}"]`)?.getAttribute("aria-selected") === "true", id, { timeout });
  const panel = await tab.getAttribute("aria-controls");
  await (panel ? page.locator(`[id="${panel}"]`) : page.locator('[role="tabpanel"]')).first().waitFor({ state: "visible", timeout });
}

/**
 * What, if anything, makes the open Share dialog repeat the record's counts: a stats list (`dl`) on
 * the share card, or "copied trades" in its text outside the link preview (the preview mirrors the
 * unfurl's description, which names them). Null when it holds no counts of its own.
 */
export async function shareCardCounts(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const card = document.querySelector('[data-testid="share-card"]');
    if (!card) return "no share card is open";
    if (card.querySelector("dl")) return "a stats list";
    const copy = card.cloneNode(true) as HTMLElement;
    copy.querySelector('[data-testid="link-preview"]')?.remove();
    return /copied trades?/i.test(copy.textContent ?? "") ? "copied trades in its text" : null;
  });
}

/**
 * The studio's ticket at 1280 x 600: scroll the publish button into view (the ticket column scrolls
 * inside itself when taller than the window) and say what is wrong, or null when the button is on
 * screen, inside the column's visible part, and not covered (the sticky header included). The
 * viewport is left at 1280 x 900.
 */
export async function ticketSubmitProblem(page: Page): Promise<string | null> {
  await page.setViewportSize({ width: 1280, height: 600 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(250);
  const submit = page.locator('[data-testid="publish-area"] [data-testid="publish-submit"]');
  await submit.scrollIntoViewIfNeeded({ timeout: 5_000 }).catch(() => undefined);
  await page.waitForTimeout(250);
  const problem = await submit.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const col = el.closest('[data-testid="publish-area"]')!.getBoundingClientRect();
    if (r.top < 0 || r.bottom > window.innerHeight) return `the button is off screen (top ${Math.round(r.top)}, bottom ${Math.round(r.bottom)})`;
    if (r.top < col.top - 1 || r.bottom > col.bottom + 1) return "the button is outside the ticket column's visible part";
    const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return at && el.contains(at) ? null : `the button is covered by ${at?.tagName ?? "nothing"}`;
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.waitForTimeout(250);
  return problem;
}

/**
 * Unfold a collapsible section (the vault page's Signals not copied and Ownership): click its
 * `${id}-toggle` when the section is folded, then wait until it is open. Does nothing when open.
 */
export async function expandSection(page: Page, id: string, timeout = 30_000): Promise<void> {
  const toggle = page.locator(`[data-testid="${id}-toggle"]`);
  await toggle.waitFor({ timeout });
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click({ timeout });
  await page.waitForFunction((t) => document.querySelector(`[data-testid="${t}-toggle"]`)?.getAttribute("aria-expanded") === "true", id, { timeout });
}

/**
 * Install `window.__sigmaxTestWallet` in every page of `ctx`. Signing happens here, in Node, with
 * the client's own `keypairSigner`; the page only ever sees the public key and signed envelopes.
 * Messages are signed as SEP-53 (`ed25519(sha256("Stellar Signed Message:\n" + message))`, the
 * SDK's `Keypair.signMessage`, what the relay checks with `Keypair.verifyMessage`) and handed back
 * as base64, as Freighter's `signMessage` does. `onMessage` sees each message before it is signed.
 */
export async function installWalletBridge(ctx: BrowserContext, wallet: Keypair, network?: string, onMessage?: (message: string) => void): Promise<void> {
  const sign = keypairSigner(wallet);
  await ctx.exposeFunction("__sigmaxE2eAddress", () => wallet.publicKey());
  await ctx.exposeFunction("__sigmaxE2eSign", (xdr: string, passphrase: string) => sign(xdr, passphrase));
  await ctx.exposeFunction("__sigmaxE2eSignMessage", (message: string) => {
    onMessage?.(message);
    return Buffer.from(wallet.signMessage(message)).toString("base64");
  });
  if (network) await ctx.exposeFunction("__sigmaxE2eNetwork", () => network);
  // A string, not a function: tsx compiles functions with `__name` helpers that do not exist in the page.
  await ctx.addInitScript({
    content: `window.__sigmaxTestWallet = {
      address: () => window.__sigmaxE2eAddress(),
      signTransaction: (xdr, passphrase) => window.__sigmaxE2eSign(xdr, passphrase),
      signMessage: (message) => window.__sigmaxE2eSignMessage(message),
      ${network ? "networkPassphrase: () => window.__sigmaxE2eNetwork()," : ""}
    };`,
  });
}

export async function launch(): Promise<Browser> {
  return chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? cachedHeadlessShell() });
}

/** A journey: a named sequence of steps run against the app. Add new ones in ./journeys. */
export interface Journey {
  name: string;
  description: string;
  /** Runs only when named in E2E_JOURNEYS (for example a check that needs a production build). */
  optIn?: boolean;
  run(h: Harness): Promise<void>;
}
