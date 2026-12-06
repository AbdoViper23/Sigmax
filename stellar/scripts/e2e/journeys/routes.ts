/**
 * Every route, as a visitor and with a connected test wallet, at 1280 and 390 px: the page renders
 * its heading, the document title matches, nothing logs an error, axe finds no serious or critical
 * violation, and the phone layout does not scroll sideways. Also: titles after client-side
 * navigation, and the mobile menu (a modal Sheet) opened under the page's CSP.
 */

import { Account, BASE_FEE, Keypair, Networks, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import type { Page } from "playwright-core";

import { WIDTHS, type Harness, type Journey } from "../harness.js";

/** A vault from the README's verified Testnet run; any C... address renders the page. */
const SAMPLE_VAULT = "CA4LEW3SHJZSPGP2PINMNHJEWGICXNOJPDOH5ZGJVSIRTLQPHIQT4E72";
/** The deployment's admin account: a real, funded G... address to stand in for a leader. */
const SAMPLE_LEADER = "GBHR6NSBSR36O5ZT3QEE42YY5I26KIV24KEQJAIU75OYAO6BAKRSN5QO";

const short = (s: string) => `${s.slice(0, 4)}…${s.slice(-4)}`;

interface RouteCase {
  slug: string;
  path: string;
  title: string;
  /** Text the page's h1 must contain. */
  heading: RegExp;
  /** Wait for live data before the screenshot. */
  ready?: (page: Page) => Promise<void>;
}

const ROUTES: RouteCase[] = [
  {
    slug: "landing",
    path: "/",
    title: "Sigmax: confidential copy trading on Stellar",
    heading: /Copy traders on the record/,
    ready: async (page) => {
      // The live proof strip settles when every read has answered (ok, warn or error).
      await page.waitForFunction(() => document.querySelectorAll('[data-testid^="proof-"][data-state="loading"]').length === 0, undefined, {
        timeout: 90_000,
      });
    },
  },
  { slug: "leaders", path: "/leaders", title: "Leaders – Sigmax", heading: /Leaders/ },
  { slug: "leader", path: `/leaders/${SAMPLE_LEADER}`, title: `Leader ${short(SAMPLE_LEADER)} – Sigmax`, heading: /Leader/ },
  { slug: "follow", path: `/leaders/${SAMPLE_LEADER}/follow`, title: `Copy ${short(SAMPLE_LEADER)} – Sigmax`, heading: /Copy this leader/ },
  { slug: "portfolio", path: "/portfolio", title: "Portfolio – Sigmax", heading: /Portfolio/ },
  { slug: "vault", path: `/portfolio/${SAMPLE_VAULT}`, title: `Vault ${short(SAMPLE_VAULT)} – Sigmax`, heading: /Vault/ },
  { slug: "studio", path: "/studio", title: "Studio – Sigmax", heading: /Studio/ },
  { slug: "network", path: "/network", title: "Network – Sigmax", heading: /Network/ },
  { slug: "not-found", path: "/no-such-page", title: "Page not found – Sigmax", heading: /./ },
  { slug: "bad-leader", path: "/leaders/not-an-address", title: "Leader not-…ress – Sigmax", heading: /./ },
];

async function visit(h: Harness, page: Page, r: RouteCase, where: string) {
  await page.goto(`${h.baseUrl}${r.path}`, { waitUntil: "domcontentloaded" });
  // A route either has an h1 or (404, invalid address) an empty-state title.
  await page.locator("main h1, main [data-slot=empty-title]").first().waitFor({ timeout: 30_000 });
  const h1 = await page.locator("main h1").first().innerText().catch(() => "");
  if (h1 && !r.heading.test(h1)) h.fail(where, `h1 "${h1}" does not match ${r.heading}`);
  if (r.ready) await r.ready(page);
  // The wallet button settles from "Checking wallet…" to its final state ("attached": on phones the
  // header copy is hidden and lives in the menu).
  await page
    .locator('[data-testid="wallet-connect"], [data-testid="wallet-account"]')
    .first()
    .waitFor({ state: "attached", timeout: 15_000 })
    .catch(() => undefined);
}

export const routesJourney: Journey = {
  name: "routes",
  description: "every route, guest and connected, at 1280 and 390 px",
  async run(h) {
    for (const state of ["guest", "wallet"] as const) {
      for (const width of WIDTHS) {
        const ctx = await h.context(width, { wallet: state === "wallet" });
        let where = "";
        const page = await h.page(ctx, () => where);
        for (const r of ROUTES) {
          where = `${state} ${width}px ${r.path}`;
          await visit(h, page, r, where);
          await h.checkTitle(page, where, r.title);
          if (state === "wallet" && width === 1280 && r.slug === "landing") {
            const account = await page.locator('[data-testid="wallet-account"]').count();
            if (!account) h.fail(where, "the test wallet bridge did not connect");
          }
          if (width === 390) await h.checkNoSideScroll(page, where);
          await h.checkA11y(page, where);
          await h.shot(page, `${state}-${width}-${r.slug}`);
        }

        // Client-side navigation keeps titles right (no hard load in between).
        where = `${state} ${width}px client-nav`;
        await page.goto(`${h.baseUrl}/`, { waitUntil: "domcontentloaded" });
        await page.locator("main h1").first().waitFor();
        if (width === 1280) {
          await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Studio" }).click();
          await h.checkTitle(page, where, "Studio – Sigmax");
        } else {
          // The mobile menu is a modal Sheet: open it, screenshot it, follow a link from it.
          await page.locator('[data-testid="mobile-menu"]').click();
          const dialog = page.getByRole("dialog");
          await dialog.waitFor();
          await h.checkA11y(page, `${where} menu open`);
          await h.shot(page, `${state}-${width}-menu-open`);
          await dialog.getByRole("link", { name: "Leaders" }).click();
          await dialog.waitFor({ state: "detached", timeout: 5_000 }).catch(() => h.fail(where, "menu did not close after navigating"));
          await h.checkTitle(page, where, "Leaders – Sigmax");
          await h.checkNoSideScroll(page, where);
        }
        if (state === "wallet" && width === 1280) await walletChecks(h, page);
        if (state === "guest" && width === 390) await keyboardChecks(h, page);
        await ctx.close();
      }
    }
    await wrongNetwork(h);
  },
};

/** The test bridge signs in Node; the account menu, its toast and Disconnect work. */
async function walletChecks(h: Harness, page: Page) {
  const where = "wallet 1280px account";
  await page.goto(`${h.baseUrl}/`, { waitUntil: "domcontentloaded" });
  const account = page.locator('[data-testid="wallet-account"]');
  await account.waitFor();

  // A signature made through window.__sigmaxTestWallet verifies against the wallet's public key.
  const tx = new TransactionBuilder(new Account(h.wallet.publicKey(), "1"), { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.manageData({ name: "sigmax-e2e", value: "bridge" }))
    .setTimeout(60)
    .build();
  const signedXdr = await page.evaluate(
    ([xdr, passphrase]) =>
      (window as unknown as { __sigmaxTestWallet: { signTransaction(x: string, p: string): Promise<string> } }).__sigmaxTestWallet.signTransaction(xdr!, passphrase!),
    [tx.toXDR(), Networks.TESTNET],
  );
  const signed = TransactionBuilder.fromXDR(signedXdr, Networks.TESTNET);
  // `signature` is an XDR accessor at run time; the SDK's typings disagree across versions.
  const decorated = signed.signatures[0] as unknown as { signature: (() => Buffer) | Buffer } | undefined;
  const raw = decorated && (typeof decorated.signature === "function" ? decorated.signature() : decorated.signature);
  if (!raw || !Keypair.fromPublicKey(h.wallet.publicKey()).verify(signed.hash(), raw)) h.fail(where, "the bridge's signature does not verify");

  const styles = () => page.evaluate(() => document.querySelectorAll("style").length);
  const before = await styles();
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: h.baseUrl });
  await account.click();
  const menu = page.getByRole("menu");
  await menu.waitFor();
  await h.checkA11y(page, `${where} menu open`);
  await h.shot(page, "wallet-1280-account-menu");
  await menu.getByRole("menuitem", { name: "Copy address" }).click();
  const toast = page.getByText("Address copied");
  await toast.waitFor({ timeout: 5_000 }).catch(() => h.fail(where, "no 'Address copied' toast"));
  const copied = await page.evaluate(() => navigator.clipboard.readText()).catch(() => "");
  if (copied !== h.wallet.publicKey()) h.fail(where, "the clipboard does not hold the wallet address");
  await h.shot(page, "wallet-1280-copied-toast");
  if ((await styles()) !== before) h.fail(where, "opening the menu or the toast added a <style> element");

  await account.click();
  await page.getByRole("menuitem", { name: "Disconnect" }).click();
  await page
    .locator('[data-testid="wallet-connect"]')
    .waitFor({ timeout: 5_000 })
    .catch(() => h.fail(where, "Disconnect did not return to the connect button"));
}

/** Keyboard only: the skip link moves focus into main; the menu opens with Enter, closes with Escape, and gives focus back. */
async function keyboardChecks(h: Harness, page: Page) {
  const where = "guest 390px keyboard";
  await page.goto(`${h.baseUrl}/`, { waitUntil: "domcontentloaded" });
  await page.locator("main h1").first().waitFor();
  await page.keyboard.press("Tab");
  const first = await page.evaluate(() => document.activeElement?.textContent?.trim());
  if (first !== "Skip to content") h.fail(where, `first Tab stop is "${first}", expected the skip link`);
  await page.keyboard.press("Enter");
  const inMain = await page.evaluate(() => document.activeElement?.id === "main" || !!document.activeElement?.closest("main"));
  if (!inMain) h.fail(where, "the skip link did not move focus into main");

  const trigger = page.locator('[data-testid="mobile-menu"]');
  await trigger.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog");
  await dialog.waitFor({ timeout: 5_000 }).catch(() => h.fail(where, "Enter did not open the menu"));
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached", timeout: 5_000 }).catch(() => h.fail(where, "Escape did not close the menu"));
  const back = await page.evaluate(() => document.activeElement?.getAttribute("data-testid"));
  if (back !== "mobile-menu") h.fail(where, `focus went to ${back ?? "nothing"}, not back to the menu button`);
}

/** A wallet on another network gets the warning, on every page. */
async function wrongNetwork(h: Harness) {
  const ctx = await h.context(1280, { wallet: true, walletNetwork: Networks.PUBLIC });
  const where = "wallet on Mainnet 1280px /portfolio";
  const page = await h.page(ctx, () => where);
  await page.goto(`${h.baseUrl}/portfolio`, { waitUntil: "domcontentloaded" });
  await page
    .locator('[data-testid="wallet-network-warning"]')
    .waitFor({ timeout: 10_000 })
    .catch(() => h.fail(where, "no wrong-network warning"));
  await h.checkA11y(page, where);
  await h.shot(page, "wallet-wrong-network-1280-portfolio");
  await ctx.close();
}
