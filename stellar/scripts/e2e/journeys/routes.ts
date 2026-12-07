/**
 * Every route, as a visitor and with a connected test wallet, at 1280 and 390 px: the page renders
 * its heading, the document title matches, nothing logs an error, axe finds no serious or critical
 * violation, and the phone layout does not scroll sideways. Also: titles after client-side
 * navigation, the phone bottom tabs, the share link (the
 * relay's `/l/<address>` page, which must send people back to this app's profile), the verified
 * domain badge (with the relay's identity check stubbed to `verified: true`, since no real leader
 * is verified), and the translucent sticky header's contrast while it slides over a primary button.
 *
 * Every page is screenshot loaded: the journey waits until its main data has answered (no skeleton,
 * nothing marked loading, and the page's own data, such as the vault's balances table) and fails if
 * it never does. Also: keyboard focus never hides under the sticky header (Tab and Shift+Tab on the
 * landing, a profile and a vault), `/network` and the vault page reflow at 320 px, and a vault's
 * skipped and failed signals are listed with their reasons (the relay's outcomes stubbed). The
 * network page's tabs follow the URL hash: deep links, live-check links and the vault's Verified
 * badge open the right tab with their section in view. By role: a guest or a wallet without a role
 * has three tabs and no Studio link, gets the Apply form on /studio and is refused on /admin; a
 * leader Sigmax does not list shows "Not listed" and cannot be copied (profile and follow page).
 */

import { Account, BASE_FEE, Keypair, Networks, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import type { BrowserContext, Page } from "playwright-core";

import { openTab, shareCardCounts, stubLeaderRole, ticketSubmitProblem, WIDTHS, type Harness, type Journey, type Width } from "../harness.js";

/** A vault from the README's verified Testnet run; any C... address renders the page. */
const SAMPLE_VAULT = "CA4LEW3SHJZSPGP2PINMNHJEWGICXNOJPDOH5ZGJVSIRTLQPHIQT4E72";
/**
 * The deployment's admin account: a real, funded G... address with no signals that Sigmax does not
 * list as a leader (the not-listed profile and follow page; the journey checks the relay agrees).
 */
const SAMPLE_LEADER = "GBHR6NSBSR36O5ZT3QEE42YY5I26KIV24KEQJAIU75OYAO6BAKRSN5QO";
/** A leader Sigmax lists (seeded on the Testnet relay), for the follow flow itself. */
const LISTED_LEADER = "GB4WD4GAGH2IX2MZI5MSTTI4AU5UPOMRZDTMWKYJMQ4LLY7LCHP6EEXD";

const short = (s: string) => `${s.slice(0, 4)}…${s.slice(-4)}`;

/** The relay the app reads (the profile checks pick a leader with finished trades from it). */
const RELAY = (process.env.RELAY_URL ?? "http://127.0.0.1:8788").replace(/\/$/, "");

interface RouteCase {
  slug: string;
  path: string;
  title: string;
  /** Text the page's h1 must contain. */
  heading: RegExp;
  /** The page's own data, beyond the generic settle (no skeletons, nothing loading). */
  ready?: (page: Page, state: "guest" | "wallet") => Promise<void>;
}

const DATA_TIMEOUT = 60_000;

/** No skeleton, no busy region and nothing marked loading inside main. */
async function settled(page: Page) {
  await page.waitForFunction(
    () => document.querySelectorAll('main [data-slot="skeleton"], main [aria-busy="true"], main [data-state="loading"]').length === 0,
    undefined,
    { timeout: DATA_TIMEOUT },
  );
}

/** What is still loading in main, for the failure message. */
const stillLoading = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('main [data-slot="skeleton"], main [aria-busy="true"], main [data-state="loading"]')]
      .slice(0, 4)
      .map((el) => (el.closest("[data-testid]") as HTMLElement | null)?.dataset.testid ?? el.closest("section, [role=region]")?.id ?? el.tagName.toLowerCase())
      .join(", "),
  );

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
  { slug: "follow", path: `/leaders/${SAMPLE_LEADER}/follow`, title: `Copy ${short(SAMPLE_LEADER)} – Sigmax`, heading: /Copy this leader|Not listed/ },
  {
    slug: "follow-listed",
    path: `/leaders/${LISTED_LEADER}/follow`,
    title: `Copy ${short(LISTED_LEADER)} – Sigmax`,
    heading: /Copy this leader/,
    ready: async (page) => {
      await page.locator('[data-testid^="follow-step-"]').first().waitFor({ timeout: DATA_TIMEOUT });
    },
  },
  {
    slug: "portfolio",
    path: "/portfolio",
    title: "Portfolio – Sigmax",
    heading: /Portfolio/,
    ready: async (page, state) => {
      // Connected: the vault list (or its empty state) with every row's figures read.
      if (state === "wallet") await page.locator('[data-testid="portfolio-summary"], main [data-slot="empty-title"]').first().waitFor({ timeout: DATA_TIMEOUT });
    },
  },
  {
    slug: "vault",
    path: `/portfolio/${SAMPLE_VAULT}`,
    title: `Vault ${short(SAMPLE_VAULT)} – Sigmax`,
    heading: /Vault/,
    ready: async (page) => {
      await page.locator('[data-testid="balances-table"]').waitFor({ timeout: DATA_TIMEOUT });
      // Open trades: the owner-only note (guests and other accounts), the owner's unlock, or the
      // owner's cards and empty state. History: a table, or its empty state.
      await page
        .locator('#open-trades [data-testid="open-trades-private"], #open-trades [data-testid="open-trades-locked"], #open-trades [data-testid="vault-position"], #open-trades [data-testid="held-asset"], #open-trades [data-slot="empty"]')
        .first()
        .waitFor({ timeout: DATA_TIMEOUT });
      await page.locator('#history [data-testid="vault-history"], #history [data-slot="empty"]').first().waitFor({ timeout: DATA_TIMEOUT });
    },
  },
  { slug: "studio", path: "/studio", title: "Studio – Sigmax", heading: /Studio/ },
  { slug: "admin", path: "/admin", title: "Admin – Sigmax", heading: /Admin/ },
  {
    slug: "network",
    path: "/network",
    title: "Network – Sigmax",
    heading: /Network/,
    ready: async (page) => {
      await page.locator('[data-testid="network-checks"]').waitFor({ timeout: DATA_TIMEOUT });
      await page.waitForFunction(() => document.querySelectorAll('[data-testid^="check-"][data-state="loading"]').length === 0, undefined, { timeout: DATA_TIMEOUT });
    },
  },
  { slug: "not-found", path: "/no-such-page", title: "Page not found – Sigmax", heading: /./ },
  { slug: "bad-leader", path: "/leaders/not-an-address", title: "Leader not-…ress – Sigmax", heading: /./ },
];

async function visit(h: Harness, page: Page, r: RouteCase, where: string, state: "guest" | "wallet") {
  const t0 = Date.now();
  await page.goto(`${h.baseUrl}${r.path}`, { waitUntil: "domcontentloaded" });
  // A route either has an h1 or (404, invalid address) an empty-state title.
  await page.locator("main h1, main [data-slot=empty-title]").first().waitFor({ timeout: 30_000 });
  const h1 = await page.locator("main h1").first().innerText().catch(() => "");
  if (h1 && !r.heading.test(h1)) h.fail(where, `h1 "${h1}" does not match ${r.heading}`);
  // Loaded, not loading: the screenshot and axe see the page's data.
  try {
    if (r.ready) await r.ready(page, state);
    await settled(page);
  } catch {
    h.fail(where, `the page's data did not load within ${DATA_TIMEOUT / 1000} s (still loading: ${(await stillLoading(page)) || "its own data"})`);
  }
  const ms = Date.now() - t0;
  if (ms > 5_000) console.log(`  ${where}: data loaded in ${(ms / 1000).toFixed(1)} s`);
  // The wallet button settles from "Checking wallet…" to its final state ("attached": on phones the
  // header copy is compact).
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
          await visit(h, page, r, where, state);
          await h.checkTitle(page, where, r.title);
          if (r.slug === "leader") {
            // The sample leader has no verified domain: nothing is shown, never an "unverified" badge.
            await page.waitForTimeout(500);
            if (await page.locator('main [data-testid="verified-domain"]').count()) h.fail(where, "a verified domain is shown for a leader the relay did not verify");
            await unlistedLeaderChecks(h, page, where);
          }
          if (r.slug === "follow") {
            await page.locator('[data-testid="follow-not-listed"]').waitFor({ timeout: DATA_TIMEOUT }).catch(() => h.fail(where, "the follow page of a leader Sigmax does not list is not refused"));
            if (await page.locator('[data-testid^="follow-step-"]').count()) h.fail(where, "the follow flow is offered for a leader Sigmax does not list");
          }
          if (r.slug === "studio" && state === "wallet") {
            // A wallet with no role applies to lead; it has no studio.
            await page.locator('[data-testid="apply-form"]').waitFor({ timeout: DATA_TIMEOUT }).catch(() => h.fail(where, "no Apply form for a wallet that is not a leader"));
            if (await page.locator('[data-testid="publish-area"]').count()) h.fail(where, "the studio is open to a wallet that is not a leader");
          }
          if (r.slug === "admin") {
            await page.locator('[data-testid="admin-refused"]').waitFor({ timeout: DATA_TIMEOUT }).catch(() => h.fail(where, "/admin does not refuse a non-admin"));
            if (await page.locator('[data-testid="admin-pending"], [data-testid="admin-locked"]').count()) h.fail(where, "/admin shows the admin's desk to a non-admin");
          }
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
          const main = page.getByRole("navigation", { name: "Main" });
          // No role: Leaders, Portfolio and Network only (wait for the role answer to settle).
          await page.waitForTimeout(1_000);
          const labels = (await main.getByRole("link").allTextContents()).map((t) => t.trim());
          if (labels.join(",") !== "Leaders,Portfolio,Network") h.fail(where, `the Main navigation reads ${labels.join(", ")}`);
          await main.getByRole("link", { name: "Network" }).click();
          await h.checkTitle(page, where, "Network – Sigmax");
          if ((await page.locator('[data-testid="bottom-tabs"]').count()) !== 0) h.fail(where, "bottom tabs are in the DOM at 1280px");
          if ((await page.getByRole("navigation", { name: "Main" }).count()) !== 1) h.fail(where, "expected exactly one Main navigation at 1280px");
        } else {
          // Phones: the bottom tabs are the one navigation, and tapping a tab navigates.
          await bottomTabsChecks(h, page, where, state);
        }
        if (state === "wallet" && width === 1280) await walletChecks(h, page);
        if (state === "guest" && width === 390) await keyboardChecks(h, page);
        await ctx.close();
      }
    }
    await darkPass(h);
    await profileHistory(h);
    await focusNotObscured(h);
    await reflow320(h);
    await networkTabs(h);
    await guestVaultPrivacy(h);
    await wrongNetwork(h);
    await studioLayout(h);
    await shareLinks(h);
    await verifiedDomain(h);
    await headerContrast(h);
  },
};

/** Every route again at 1280 px in the dark theme (the system asks for it): the class is set, axe finds no contrast issue. */
async function darkPass(h: Harness) {
  const ctx = await h.context(1280, { wallet: false, colorScheme: "dark" });
  let where = "";
  const page = await h.page(ctx, () => where);
  for (const r of ROUTES) {
    where = `dark 1280px ${r.path}`;
    await visit(h, page, r, where, "guest");
    if (!(await page.evaluate(() => document.documentElement.classList.contains("dark")))) h.fail(where, "<html> has no dark class");
    await h.checkA11y(page, where);
    await h.shot(page, `dark-1280-${r.slug}`);
  }
  await ctx.close();
}

/** One "Copy this leader" in the DOM; on phones it is in the dock (it arrives once the dock is mounted, so wait for it). */
async function copyLeaderOnce(h: Harness, page: Page, where: string, width: Width) {
  const sel = width === 390 ? '[data-testid="bottom-dock"] [data-testid="copy-leader"]' : '[data-testid="copy-leader"]';
  await page.locator(sel).waitFor({ timeout: 15_000 }).catch(() => h.fail(where, width === 390 ? "Copy this leader is not in the dock" : "no Copy this leader"));
  const n = await page.locator('[data-testid="copy-leader"]').count();
  if (n !== 1) h.fail(where, `${n} Copy this leader buttons in the DOM, expected 1`);
}

/**
 * The sample leader: no signals, and not listed (the relay says `listed: false`). The "Not listed"
 * badge and its note, the new-leader state, no Copy this leader (no dock either), no trust line, no
 * trade summary and no tabs.
 */
async function unlistedLeaderChecks(h: Harness, page: Page, where: string) {
  const relayListed = await fetch(`${RELAY}/leaders/${SAMPLE_LEADER}`)
    .then((r) => r.json() as Promise<{ listed?: boolean }>)
    .then((d) => d.listed)
    .catch(() => undefined);
  if (relayListed !== false) h.fail(where, `the relay does not report the sample leader as not listed (listed: ${String(relayListed)}); the checks below need it`);
  await page.locator('[data-testid="leader-new"]').waitFor({ timeout: DATA_TIMEOUT }).catch(() => h.fail(where, "the sample leader does not read as a new leader"));
  for (const id of ["not-listed", "not-listed-note"]) if ((await page.locator(`[data-testid="${id}"]`).count()) !== 1) h.fail(where, `${id} is not shown once for a leader Sigmax does not list`);
  if (await page.locator('[data-testid="copy-leader"]').count()) h.fail(where, "Copy this leader is offered for a leader Sigmax does not list");
  if (await page.locator('[data-testid="trust-line"]').count()) h.fail(where, "the trust line invites copying a leader Sigmax does not list");
  if (await page.locator('[data-testid="history-summary"]').count()) h.fail(where, "a trade summary on a leader with no finished trade");
  if (await page.locator('[role="tablist"]').count()) h.fail(where, "a leader's profile has tabs");
}

/** The first leader in the relay's directory with at least two finished trades (a close signal ended them). */
async function leaderWithFinishedTrades(): Promise<{ address: string; finished: number } | null> {
  const list = (await (await fetch(`${RELAY}/leaders`)).json()) as { address: string }[];
  for (const l of list) {
    const d = (await (await fetch(`${RELAY}/leaders/${l.address}`)).json()) as { finishedTrades?: number };
    if (typeof d.finishedTrades === "number" && d.finishedTrades >= 2) return { address: l.address, finished: d.finishedTrades };
  }
  return null;
}

/**
 * A listed profile with finished trades, at 1280 and 390 px (light) and in the dark theme: one
 * Copy this leader (in the dock on phones, also on a hard load straight onto the profile), the
 * one-sentence trust line, "History (Finished trades)" with its count and hint, one summary line
 * ("4 trades · 3 won · 1 lost") and no chart, each finished trade's result as a pill (no Vaults
 * column, no vault counts, no fold of trades followers ended, signal numbers as plain text), no
 * tabs, an old `?tab=` link opening the same page, and no sideways scroll at 390 and 320 px.
 */
async function profileHistory(h: Harness) {
  const pick = await leaderWithFinishedTrades().catch(() => null);
  if (!pick) {
    // Environment data, not a fault in the app: the new-leader checks (no summary) still ran in the route loop.
    console.log(`  profile history: SKIPPED, no leader on the relay at ${RELAY} has two finished trades (the summary and history checks did not run)`);
    return;
  }
  const path = `/leaders/${pick.address}`;
  for (const scheme of ["light", "dark"] as const) {
    for (const width of WIDTHS) {
      const ctx = await h.context(width, { wallet: false, colorScheme: scheme });
      let where = `${scheme} ${width}px profile ${short(pick.address)}`;
      const page = await h.page(ctx, () => where);
      // A hard load straight onto the profile URL.
      await page.goto(`${h.baseUrl}${path}`, { waitUntil: "domcontentloaded" });
      await page.locator('[data-testid="history-heading"]').waitFor({ timeout: DATA_TIMEOUT });
      await copyLeaderOnce(h, page, where, width);
      await page.locator('[data-testid="history-summary"]').waitFor({ timeout: DATA_TIMEOUT }).catch(() => h.fail(where, `no trade summary for a leader with ${pick.finished} finished trades`));
      await settled(page).catch(() => undefined);
      const heading = ((await page.locator('[data-testid="history-heading"]').innerText().catch(() => "")) ?? "").replace(/\s+/g, " ").trim();
      if (!/^History \(Finished trades\)( \d+\+?)?$/.test(heading)) h.fail(where, `the history heading reads "${heading}"`);
      if (await page.locator('[data-testid="result-chart"]').count()) h.fail(where, "the profile still shows a running-total chart");
      // One count line: "N trades · W won · L lost" (and "· E even" only when some are flat), no totals.
      const summary = ((await page.locator('[data-testid="history-summary"]').innerText().catch(() => "")) ?? "").replace(/\s+/g, " ").trim();
      const m = /^(\d+) trades? · (\d+) won · (\d+) lost(?: · (\d+) even)?$/.exec(summary);
      const counted = (await page.locator('[data-testid="finished-count"]').innerText().catch(() => "")).trim();
      if (!m) h.fail(where, `the trade summary reads "${summary}"`);
      else if (!/^\d+\+?$/.test(counted)) h.fail(where, `the History heading has no count ("${counted}")`);
      else {
        if (!counted.endsWith("+") && m[1] !== counted) h.fail(where, `the summary counts ${m[1]} trades while the heading counts ${counted}`);
        if (m[4] === "0") h.fail(where, "the summary says 0 even");
        if (Number(m[2]) + Number(m[3]) + Number(m[4] ?? 0) > Number(m[1])) h.fail(where, `the summary's won, lost and even exceed its trades ("${summary}")`);
      }
      // Each shown trade with a known result has its pill.
      const shownResults = await page.locator('[data-testid="finished-trades"] [data-result="realized"]:visible').count();
      const pills = await page.locator('[data-testid="finished-trades"] [data-testid="result-pill"]:visible').count();
      if (pills !== shownResults) h.fail(where, `${shownResults} known results but ${pills} result pills`);
      if (await page.locator('[role="tablist"]').count()) h.fail(where, "the profile has tabs");
      // Each trade's result only: no Vaults column, no vault counts, no fold of trades followers ended.
      const headers = (await page.locator('[data-testid="finished-trades"] thead th').allTextContents()).map((t) => t.trim());
      if (headers.includes("Vaults")) h.fail(where, "the public history has a Vaults column");
      if (/\b\d+ vaults?\b/.test(await page.locator('[data-testid="finished-trades"]').innerText().catch(() => ""))) h.fail(where, "the public history counts vaults");
      if (await page.locator('[data-testid="ended-by-followers"]').count()) h.fail(where, "the public history folds the trades followers ended");
      if (await page.locator('[data-testid="finished-signals"] a').count()) h.fail(where, "a signal number in the public history is a link");
      // One sentence and a link before the trades.
      const trust = ((await page.locator('[data-testid="trust-line"]').innerText().catch(() => "")) ?? "").replace(/\s+/g, " ").trim();
      if (!/^[^.]+\. What can go wrong$/.test(trust)) h.fail(where, `the trust line reads "${trust}"`);
      // The intro is one sentence and a link; the address check is a hint beside the header's address.
      const intro = ((await page.locator('[data-testid="leader-intro"]').innerText().catch(() => "")) ?? "").replace(/\s+/g, " ").trim();
      if (!/^New to Sigmax\? [^.]+\. How it works$/.test(intro)) h.fail(where, `the intro reads "${intro}"`);
      await page.locator('[data-testid="leader-address"] [data-testid="hint"]').click();
      const full = ((await page.locator('[data-slot="popover-content"] [data-testid="leader-full-address"]').textContent({ timeout: 5_000 }).catch(() => "")) ?? "").replace(/\s+/g, "");
      if (full !== pick.address) h.fail(where, `the address hint shows "${full}", not the full address`);
      if (!/links this exact address from their own X or Telegram/.test(await page.locator('[data-slot="popover-content"]').innerText().catch(() => ""))) h.fail(where, "the address hint does not say where to check it");
      if (width === 390) await h.checkNoSideScroll(page, `${where} address hint open`);
      await h.checkA11y(page, `${where} address hint open`);
      await page.keyboard.press("Escape");
      for (const id of ["results-note", "open-trades-note"]) if (!(await page.locator(`[data-testid="${id}"]`).isVisible())) h.fail(where, `${id} is not visible under the history`);
      if ((await page.locator('[data-testid="history-heading"] + [data-testid="hint"]').count()) !== 1) h.fail(where, "the history heading has no hint beside it");
      if (width === 390) await h.checkNoSideScroll(page, where);
      await h.checkA11y(page, where);
      await h.shot(page, `${scheme}-${width}-profile-history`);

      // An old link to a tab opens the same page.
      if (scheme === "light") {
        where = `${scheme} ${width}px profile old tab link`;
        await page.goto(`${h.baseUrl}${path}?tab=signals#signal-1`, { waitUntil: "domcontentloaded" });
        await page.locator('[data-testid="history-heading"]').waitFor({ timeout: DATA_TIMEOUT }).catch(() => h.fail(where, "?tab=signals does not open the History page"));
        await copyLeaderOnce(h, page, where, width);
        if (await page.locator('[role="tablist"]').count()) h.fail(where, "an old tab link shows tabs");
      }
      await ctx.close();
    }
  }

  // WCAG 1.4.10 at 400% zoom: 320 px, the page never scrolls sideways.
  const ctx = await h.browser.newContext({ viewport: { width: 320, height: 640 }, reducedMotion: "reduce", deviceScaleFactor: 1 });
  const where = `guest 320px profile ${short(pick.address)}`;
  const page = await h.page(ctx, () => where);
  await page.goto(`${h.baseUrl}${path}`, { waitUntil: "domcontentloaded" });
  await page.locator('[data-testid="history-heading"]').waitFor({ timeout: DATA_TIMEOUT });
  await settled(page).catch(() => undefined);
  await h.checkNoSideScroll(page, where);
  await h.shot(page, "guest-320-profile-history", { fullPage: false });
  await ctx.close();
}

/** As long as a `home_domain` can be (32 characters), so the layouts are checked at their worst. */
const STUB_DOMAIN = "trading-desk.long-domain-name.io";

/**
 * Answer the relay's identity check with `verified: true` for every leader. The request is
 * cross-origin, so the real response is fetched and only its body replaced: its CORS headers stay.
 */
async function stubVerified(ctx: BrowserContext) {
  await ctx.route(/\/leaders\/G[A-Z2-7]{55}\/identity$/, async (route) => {
    const address = new URL(route.request().url()).pathname.split("/")[2]!;
    const response = await route.fetch();
    await route.fulfill({
      response,
      status: 200,
      json: { address, homeDomain: STUB_DOMAIN, verified: true, checkedAt: "2026-12-07T09:30:00.000Z" },
    });
  });
}

/** The relay's share page for `url` (it answers 503 until it has read the chain once). */
async function sharePage(page: Page, url: string): Promise<{ status: number; body: string }> {
  for (let i = 0; ; i++) {
    const res = await page.request.get(url);
    if (res.status() !== 503 || i >= 30) return { status: res.status(), body: await res.text() };
    await page.waitForTimeout(3_000);
  }
}

/** The Share dialog is titled "Your link" and holds no counts of its own (they show once, in the record). */
async function expectDialogTitle(h: Harness, page: Page, where: string) {
  const title = (await page.getByRole("dialog").locator('[data-slot="dialog-title"]').innerText().catch(() => "")).trim();
  if (title !== "Your link") h.fail(where, `the Share dialog is titled "${title}", expected "Your link"`);
  const repeated = await shareCardCounts(page);
  if (repeated) h.fail(where, `the Share dialog repeats the record's counts (${repeated})`);
}

/**
 * The studio as a trading ticket. Guest at 1280: the inert preview in two columns, the form left of
 * the link example. Connected (a wallet with no signals) at 1280: the ticket column left of the
 * trades and record; Who sees what is a disclosure whose software-mode note stays visible when
 * folded; at a window 600 px high the publish button can be scrolled into view inside the ticket
 * column. At 390: one column, the ticket first (no open trades), no New signal, no sideways scroll.
 */
async function studioLayout(h: Harness) {
  // Guest preview.
  let ctx = await h.context(1280, { wallet: false });
  let where = "guest 1280px /studio layout";
  let page = await h.page(ctx, () => where);
  await page.goto(`${h.baseUrl}/studio`, { waitUntil: "domcontentloaded" });
  const form = page.locator('[data-testid="studio-preview"] [data-testid="publish-form-preview"]');
  await form.waitFor({ timeout: 30_000 });
  const formBox = await form.boundingBox();
  const linkBox = await page.locator('[data-testid="studio-link-example"]').boundingBox();
  if (!formBox || !linkBox || !(formBox.x + formBox.width <= linkBox.x) || Math.abs(formBox.y - linkBox.y) > 40) h.fail(where, "the guest preview is not two columns (the form left of the link example)");
  if (formBox && (formBox.width < 300 || formBox.width > 360)) h.fail(where, `the guest ticket is ${Math.round(formBox.width)} px wide, expected the 22rem column`);
  if ((await page.locator('[data-testid="studio-preview"] [data-testid="sealed-preview-toggle"]').getAttribute("aria-expanded")) !== "true") h.fail(where, "the guest preview's Who sees what is folded (it cannot be opened there)");
  await page.setViewportSize({ width: 1280, height: 600 });
  const guestSubmit = page.locator('[data-testid="studio-preview"] [data-testid="publish-submit"]');
  await guestSubmit.scrollIntoViewIfNeeded();
  await page.waitForTimeout(250);
  const gb = await guestSubmit.boundingBox();
  if (!gb || gb.y < 56 || gb.y + gb.height > 600) h.fail(where, "at 600 px high the guest preview's publish button cannot be scrolled into view");
  await page.setViewportSize({ width: 1280, height: 900 });
  await ctx.close();

  // Connected as a leader (the role stubbed for the random wallet), no signals yet.
  ctx = await h.context(1280, { wallet: true });
  await stubLeaderRole(ctx, h.wallet.publicKey());
  where = "wallet 1280px /studio layout";
  page = await h.page(ctx, () => where);
  await page.goto(`${h.baseUrl}/studio`, { waitUntil: "domcontentloaded" });
  await page.locator('[data-testid="publish-form"]').waitFor({ timeout: 30_000 });
  await page.locator('[data-testid="leader-record"]').waitFor({ timeout: DATA_TIMEOUT });
  await settled(page).catch(() => undefined);
  const ticket = await page.locator('[data-testid="publish-area"]').boundingBox();
  const right = await page.locator('[data-testid="leader-record"]').boundingBox();
  if (!ticket || !right || !(ticket.x + ticket.width <= right.x)) h.fail(where, "the ticket is not the left column beside the record");
  if (ticket && (ticket.width < 340 || ticket.width > 370)) h.fail(where, `the ticket column is ${Math.round(ticket.width)} px wide, expected 22rem`);
  const publishingAs = (await page.locator('[data-testid="publishing-as"]').innerText().catch(() => "")).replace(/\s+/g, " ").trim();
  if (!/^Publishing as G[A-Z2-7]{3}…[A-Z2-7]{4}$/.test(publishingAs)) h.fail(where, `the ticket says "${publishingAs}", expected "Publishing as G…" with the explanation in a hint`);
  if ((await page.locator('[data-testid="publishing-as"] [data-testid="hint"]').count()) !== 1) h.fail(where, "no hint beside Publishing as");
  // Who sees what: open for a leader with no signals; folded, its software-mode note still shows.
  const toggle = page.locator('[data-testid="sealed-preview-toggle"]');
  if (!(await page.locator('[data-testid="sealed-preview"][data-collapsible]').count())) h.fail(where, "Who sees what is not a disclosure at 1280");
  if ((await toggle.getAttribute("aria-expanded")) !== "true") h.fail(where, "Who sees what is folded for a leader with no signals");
  await toggle.click();
  await page.waitForFunction(() => document.querySelector('[data-testid="sealed-preview-toggle"]')?.getAttribute("aria-expanded") === "false", undefined, { timeout: 5_000 }).catch(() => h.fail(where, "Who sees what did not fold"));
  if (!(await page.locator('[data-testid="software-mode-note"]').isVisible())) h.fail(where, "the software-mode note is hidden when Who sees what is folded");
  await page
    .locator('[data-testid="sealed-preview"]')
    .getByText(/^Take profit/)
    .waitFor({ state: "hidden", timeout: 5_000 })
    .catch(() => h.fail(where, "Who sees what shows its rows while folded"));
  await h.shot(page, "wallet-1280-studio-preview-folded", { fullPage: false });
  await toggle.click();
  await page.locator('[data-testid="sealed-preview"]').getByText(/^Take profit/).waitFor({ timeout: 5_000 }).catch(() => h.fail(where, "Who sees what does not show its rows once opened"));
  const problem = await ticketSubmitProblem(page);
  if (problem) h.fail(`${where} 600px high`, problem);
  await page.setViewportSize({ width: 1280, height: 600 });
  await h.shot(page, "wallet-1280x600-studio-ticket", { fullPage: false });
  await page.setViewportSize({ width: 1280, height: 900 });
  await ctx.close();

  ctx = await h.context(390, { wallet: true });
  await stubLeaderRole(ctx, h.wallet.publicKey());
  where = "wallet 390px /studio layout";
  page = await h.page(ctx, () => where);
  await page.goto(`${h.baseUrl}/studio`, { waitUntil: "domcontentloaded" });
  await page.locator('[data-testid="publish-form"]').waitFor({ timeout: 30_000 });
  await page.locator('[data-testid="leader-record"]').waitFor({ timeout: DATA_TIMEOUT });
  const ticketFirst = await page.evaluate(() => {
    const f = document.querySelector('[data-testid="publish-form"]');
    const r = document.querySelector('[data-testid="leader-record"]');
    return !!f && !!r && !!(f.compareDocumentPosition(r) & Node.DOCUMENT_POSITION_FOLLOWING);
  });
  if (!ticketFirst) h.fail(where, "with no open trades, the ticket does not come first");
  await page.waitForTimeout(500);
  if (await page.locator('[data-testid="new-signal"]').count()) h.fail(where, "New signal is offered with no open trades (the form is already first)");
  await h.checkNoSideScroll(page, where);
  await ctx.close();
}

/**
 * The studio's share card and the profile's Copy link hand out `<share origin>/l/<address>`, never
 * the SPA path; X and Telegram carry the same URL; that page answers with a meta refresh to this
 * app's `/leaders/<address>`. The "Verify your domain" help shows this address in its snippet.
 */
async function shareLinks(h: Harness) {
  const address = h.wallet.publicKey();
  const ctx = await h.context(1280, { wallet: true });
  await stubLeaderRole(ctx, address);
  await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: h.baseUrl });
  let where = "wallet 1280px /studio share";
  const page = await h.page(ctx, () => where);
  await page.goto(`${h.baseUrl}/studio`, { waitUntil: "domcontentloaded" });
  // The link lives in the Share dialog only.
  await page.locator('[data-testid="share-open"]').waitFor({ timeout: 30_000 });
  if (await page.locator('[data-testid="share-card"]').count()) h.fail(where, "the share card is on the page before Share is opened");
  await page.locator('[data-testid="share-open"]').click();
  const shown = page.locator('[data-testid="share-url"]');
  await shown.waitFor({ timeout: 30_000 });
  await expectDialogTitle(h, page, where);
  const url = (await shown.innerText()).trim();
  console.log(`  share link: ${url}`);
  if (!new RegExp(`^https?://[^/]+/l/${address}$`).test(url)) h.fail(where, `the share link is "${url}", expected <share origin>/l/${address}`);
  if (url.startsWith(`${h.baseUrl}/leaders/`)) h.fail(where, "the share link is the SPA profile path");
  for (const id of ["share-x", "share-telegram"]) {
    const href = await page.locator(`[data-testid="${id}"]`).getAttribute("href");
    if (!href?.includes(encodeURIComponent(url))) h.fail(where, `${id} does not carry the share link`);
  }
  await page.locator('[data-testid="share-copy"]').click();
  const copied = await page.evaluate(() => navigator.clipboard.readText()).catch(() => "");
  if (copied !== url) h.fail(where, `the clipboard holds "${copied}", expected "${url}"`);

  const help = page.locator('[data-testid="domain-help"]');
  await help.getByRole("button", { name: /Verify your domain/ }).click();
  await help
    .getByText(`ACCOUNTS = ["${address}"]`)
    .waitFor({ timeout: 5_000 })
    .catch(() => h.fail(where, "the domain help does not show this address under ACCOUNTS"));
  await help.scrollIntoViewIfNeeded();
  await h.checkA11y(page, where);
  await h.shot(page, "wallet-1280-studio-share");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(250);
  await h.checkNoSideScroll(page, `${where} 390px`);
  await h.checkA11y(page, `${where} 390px`);
  await h.shot(page, "wallet-390-studio-share", { fullPage: false });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.keyboard.press("Escape");
  await page.locator('[data-testid="share-card"]').waitFor({ state: "detached", timeout: 5_000 }).catch(() => h.fail(where, "the Share dialog did not close on Escape"));

  where = "share page";
  const share = await sharePage(page, url);
  const refresh = `content="0;url=${h.baseUrl}/leaders/${address}"`;
  if (share.status !== 200) h.fail(where, `${url} answered HTTP ${share.status}`);
  else if (!share.body.includes(refresh)) h.fail(where, `${url} does not refresh to ${h.baseUrl}/leaders/${address} (is the relay's WEB_ORIGIN this app?)`);

  where = "wallet 1280px profile copy link";
  await page.goto(`${h.baseUrl}/leaders/${address}`, { waitUntil: "domcontentloaded" });
  await page.locator('[data-testid="copy-profile-link"]').click();
  await page.waitForTimeout(300);
  const fromProfile = await page.evaluate(() => navigator.clipboard.readText()).catch(() => "");
  if (fromProfile !== url) h.fail(where, `the profile's Copy link gave "${fromProfile}", expected "${url}"`);
  await ctx.close();
}

/** With the identity check stubbed as passed: the profile header and the directory show the domain, and its explanation opens. */
async function verifiedDomain(h: Harness) {
  for (const width of WIDTHS) {
    const ctx = await h.context(width, { wallet: false });
    await stubVerified(ctx);
    let where = `guest ${width}px verified domain profile`;
    const page = await h.page(ctx, () => where);

    await page.goto(`${h.baseUrl}/leaders/${SAMPLE_LEADER}`, { waitUntil: "domcontentloaded" });
    const badge = page.locator('main [data-testid="verified-domain"]').first();
    await badge.waitFor({ timeout: 30_000 }).catch(() => h.fail(where, "no verified domain in the profile header"));
    const text = (await badge.innerText().catch(() => "")).replace(/\s+/g, " ").trim();
    // The whole domain shows (it wraps rather than being cut), then what verified it.
    if (!/· verified by stellar\.toml$/.test(text) || !text.replace(/\s/g, "").startsWith(STUB_DOMAIN)) h.fail(where, `the badge reads "${text}"`);
    if ((await badge.getAttribute("aria-label")) !== `${STUB_DOMAIN} · verified by stellar.toml`) h.fail(where, "the badge's name is not the whole domain");
    await badge.click();
    const detail = page.locator('[data-testid="verified-domain-detail"]');
    await detail.waitFor({ timeout: 5_000 }).catch(() => h.fail(where, "the badge's explanation did not open"));
    const explained = await detail.innerText().catch(() => "");
    if (!/This domain's stellar\.toml lists this address\. Sigmax checked it on .+\./.test(explained)) h.fail(where, `the explanation reads "${explained}"`);
    if (width === 390) await h.checkNoSideScroll(page, where);
    await h.checkA11y(page, where);
    await h.shot(page, `guest-${width}-leader-verified`, { fullPage: false });
    await page.keyboard.press("Escape");

    where = `guest ${width}px verified domain directory`;
    await page.goto(`${h.baseUrl}/leaders`, { waitUntil: "domcontentloaded" });
    const rowBadge = page.locator('[data-testid^="leader-G"] [data-testid="verified-domain"]:visible').first();
    await rowBadge.waitFor({ timeout: 60_000 }).catch(() => h.fail(where, "no verified domain in the directory"));
    const rowText = (await rowBadge.innerText().catch(() => "")).replace(/\s/g, "");
    if (!rowText.includes(STUB_DOMAIN)) h.fail(where, `the directory badge shortens the domain: "${rowText}"`);
    await rowBadge.click();
    await page
      .locator('[data-testid="verified-domain-detail"]')
      .waitFor({ timeout: 5_000 })
      .catch(() => h.fail(where, "the row badge's explanation did not open"));
    if (!new URL(page.url()).pathname.endsWith("/leaders")) h.fail(where, "clicking the badge opened the profile instead of the explanation");
    if (width === 390) await h.checkNoSideScroll(page, where);
    await h.checkA11y(page, where);
    await h.shot(page, `guest-${width}-leaders-verified`, { fullPage: false });
    // Identity checks may still be in flight for rows further down: let them go before closing.
    await ctx.unrouteAll({ behavior: "ignoreErrors" });
    await ctx.close();
  }
}

/**
 * The sticky header is translucent: scroll a primary button under its nav links and check the
 * links' contrast there (axe blends the header's background with what is behind it). The studio's
 * publish button, for an entry and for a close, is where it failed before.
 */
async function headerContrast(h: Harness) {
  const cases = [
    { wallet: false, path: "/", target: '[data-testid="cta-find-leader"]', name: "landing-cta", close: false },
    { wallet: true, path: "/studio", target: '[data-testid="publish-submit"]', name: "studio-entry", close: false },
    { wallet: true, path: "/studio", target: '[data-testid="publish-submit"]', name: "studio-close", close: true },
  ];
  for (const c of cases) {
    const ctx = await h.context(1280, { wallet: c.wallet });
    // The studio's button needs the studio: the random wallet's leader role is stubbed.
    if (c.wallet) await stubLeaderRole(ctx, h.wallet.publicKey());
    const where = `${c.wallet ? "wallet" : "guest"} 1280px header over ${c.name}`;
    const page = await h.page(ctx, () => where);
    await page.goto(`${h.baseUrl}${c.path}`, { waitUntil: "domcontentloaded" });
    const target = page.locator(c.target).first();
    await target.waitFor({ timeout: 30_000 });
    await page.waitForTimeout(500);
    if (c.close) await page.locator('[data-testid="kind-close"]').click();
    // Room to scroll: the studio's ticket can be the page's tallest part, so the page alone may end
    // before its button reaches the nav.
    await page.evaluate(() => document.querySelector<HTMLElement>("main")?.style.setProperty("padding-bottom", "100vh"));
    await page.waitForTimeout(200);
    const box = await target.boundingBox();
    // The nav link that the button passes under (they must overlap sideways).
    const links = await page.getByRole("navigation", { name: "Main" }).getByRole("link").all();
    let nav: { x: number; y: number } | null = null;
    for (const l of links) {
      const b = await l.boundingBox();
      if (b && box && b.x + b.width > box.x && b.x < box.x + box.width) {
        // The middle of the part where the link and the button overlap.
        nav = { x: (Math.max(b.x, box.x) + Math.min(b.x + b.width, box.x + box.width)) / 2, y: b.y + b.height / 2 };
        break;
      }
    }
    if (!box || !nav) {
      h.fail(where, "no nav link sits above the button's column");
      await ctx.close();
      continue;
    }
    // Put the button's middle behind that link's middle.
    await page.evaluate((dy) => window.scrollBy(0, dy), box.y + box.height / 2 - nav.y);
    await page.waitForTimeout(300);
    const under = await page.evaluate(
      ([sel, x, y]) => document.elementsFromPoint(x as number, y as number).some((el) => el.closest(sel as string)),
      [c.target, nav.x, nav.y] as const,
    );
    if (!under) h.fail(where, "the button did not end up under the nav links");
    await h.checkA11y(page, where);
    await h.shot(page, `header-over-${c.name}`, { fullPage: false });
    await ctx.close();
  }
}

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

/** At 390px: one navigation (the bottom tabs, no link row in the header), three links without a role, the current one marked, a tap navigates. */
async function bottomTabsChecks(h: Harness, page: Page, where: string, state: string) {
  const tabs = page.locator('[data-testid="bottom-tabs"]');
  if (!(await tabs.isVisible())) return h.fail(where, "bottom tabs are not visible at 390px");
  if ((await page.getByRole("navigation", { name: "Main" }).count()) !== 1) h.fail(where, "expected exactly one Main navigation at 390px");
  if ((await page.locator("header nav a").count()) !== 0) h.fail(where, "the header has a link row at 390px");
  await page.waitForTimeout(1_000);
  const labels = (await tabs.getByRole("link").allTextContents()).map((t) => t.trim());
  if (labels.join(",") !== "Leaders,Portfolio,Network") h.fail(where, `the bottom tabs read ${labels.join(", ")}, expected Leaders, Portfolio, Network`);
  await page.goto(`${h.baseUrl}/leaders`, { waitUntil: "domcontentloaded" });
  await page.locator("main h1").first().waitFor();
  const current = await tabs.locator('a[aria-current="page"]').allTextContents();
  if (current.length !== 1 || current[0].trim() !== "Leaders") h.fail(where, `aria-current is on ${JSON.stringify(current)}, expected Leaders only`);
  const box = await tabs.getByRole("link", { name: "Leaders" }).boundingBox();
  if (!box || box.height < 44) h.fail(where, `a tab is ${box?.height ?? 0}px tall, under 44`);
  await h.checkA11y(page, `${where} tabs`);
  await h.shot(page, `${state}-390-bottom-tabs`);
  await tabs.getByRole("link", { name: "Network" }).click();
  await h.checkTitle(page, where, "Network – Sigmax");
  await h.checkNoSideScroll(page, where);
}

/** Keyboard only: the skip link moves focus into main. */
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

/**
 * WCAG 2.4.11: Tab forwards, then Shift+Tab back, through the landing, a profile and a vault at both
 * widths; every focused element outside the header must sit fully below the sticky header (the page
 * scrolls with `scroll-padding-top`). Each stop's focus indicator is also checked to be drawn: an
 * outline or a box-shadow ring.
 */
async function focusNotObscured(h: Harness) {
  const paths = ["/", `/leaders/${SAMPLE_LEADER}`, `/portfolio/${SAMPLE_VAULT}`];
  for (const width of WIDTHS) {
    const ctx = await h.context(width, { wallet: false });
    let where = "";
    const page = await h.page(ctx, () => where);
    for (const path of paths) {
      where = `guest ${width}px keyboard ${path}`;
      await page.goto(`${h.baseUrl}${path}`, { waitUntil: "domcontentloaded" });
      await page.locator("main h1").first().waitFor({ timeout: 30_000 });
      await settled(page).catch(() => undefined);
      const hidden: string[] = [];
      const unmarked: string[] = [];
      let stops = 0;
      for (const key of [...Array<string>(45).fill("Tab"), ...Array<string>(45).fill("Shift+Tab")]) {
        await page.keyboard.press(key);
        const r = await page.evaluate(() => {
          const el = document.activeElement as HTMLElement | null;
          if (!el || el === document.body || el.closest("header") || el.closest("[data-slot=sheet-content]")) return null;
          const box = el.getBoundingClientRect();
          const header = document.querySelector("body header")?.getBoundingClientRect();
          const cs = getComputedStyle(el);
          const ring = cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) >= 2 ? "outline" : cs.boxShadow !== "none" ? "shadow" : null;
          // A row link marks its row instead (the stretched-link pattern).
          const rowRing = !ring && el.parentElement?.closest("tr, li") ? getComputedStyle(el.parentElement!.closest("tr, li")!).outlineStyle !== "none" || getComputedStyle(el.parentElement!.closest("tr, li")!).boxShadow !== "none" : false;
          const name = (el.getAttribute("aria-label") || el.textContent || el.tagName).trim().replace(/\s+/g, " ").slice(0, 40);
          // Covered: what is drawn at the middle of its top edge belongs to the header, not to it (the
          // skip link, drawn above the header, is not covered).
          const hit = box.top < (header?.bottom ?? 0) && box.bottom > 0 ? document.elementFromPoint(box.left + box.width / 2, Math.max(box.top + 1, 1)) : null;
          const covered = !!hit && !!hit.closest("body header") && !el.contains(hit);
          return { name, top: box.top, bottom: box.bottom, covered, headerBottom: header?.bottom ?? 0, marked: !!ring || rowRing, skip: el.id === "main" || box.height === 0 };
        });
        if (!r || r.skip) continue;
        stops++;
        // Fully or partly under the header while on screen.
        if (r.covered) hidden.push(`"${r.name}" (top ${Math.round(r.top)}, header ends ${Math.round(r.headerBottom)})`);
        if (!r.marked) unmarked.push(`"${r.name}"`);
      }
      if (stops === 0) h.fail(where, "no focusable element in main was reached");
      if (hidden.length) h.fail(where, `focus hidden under the sticky header: ${[...new Set(hidden)].slice(0, 4).join(", ")}`);
      if (unmarked.length) h.fail(where, `focus drawn without an outline or ring: ${[...new Set(unmarked)].slice(0, 4).join(", ")}`);
    }
    await ctx.close();
  }
}

/** WCAG 1.4.10 at 400% zoom: 320 CSS px wide, no sideways scroll on the network page (Enclave and Contracts tabs), the landing and a vault. */
async function reflow320(h: Harness) {
  const ctx = await h.browser.newContext({ viewport: { width: 320, height: 640 }, reducedMotion: "reduce", deviceScaleFactor: 1 });
  let where = "";
  const page = await h.page(ctx, () => where);
  for (const path of ["/network", "/", "/network#contracts", `/portfolio/${SAMPLE_VAULT}`]) {
    where = `guest 320px ${path}`;
    await page.goto(`${h.baseUrl}${path}`, { waitUntil: "domcontentloaded" });
    await page.locator("main h1").first().waitFor({ timeout: 30_000 });
    await settled(page).catch(() => undefined);
    await h.checkNoSideScroll(page, where);
  }
  await h.shot(page, "guest-320-vault");
  await ctx.close();
}

/** The tab selected on the network page, or null when none is. */
const selectedNetworkTab = (page: Page) =>
  page.evaluate(() => document.querySelector('[data-testid^="tab-"][aria-selected="true"]')?.getAttribute("data-testid")?.slice(4) ?? null);

/**
 * `#${id}` on the network page: its tab is selected and its section's heading is on screen, below
 * the sticky header and above the phone tabs. Polls, so a scroll still under way can finish.
 */
async function expectNetworkSection(h: Harness, page: Page, where: string, id: string, tab: string) {
  await page
    .waitForFunction(
      ([t, i]) => {
        if (document.querySelector(`[data-testid="tab-${t}"]`)?.getAttribute("aria-selected") !== "true") return false;
        const title = document.getElementById(`${i}-title`)?.getBoundingClientRect();
        const top = document.querySelector("body header")?.getBoundingClientRect().bottom ?? 0;
        const bottom = document.querySelector('[data-testid="bottom-tabs"]')?.getBoundingClientRect().top ?? window.innerHeight;
        return !!title && title.top >= top - 1 && title.bottom <= bottom + 1;
      },
      [tab, id] as const,
      { timeout: 10_000 },
    )
    .catch(async () => {
      const box = await page.locator(`[id="${id}-title"]`).boundingBox().catch(() => null);
      h.fail(where, `#${id}: selected tab is ${(await selectedNetworkTab(page)) ?? "none"} (expected ${tab}), its heading ${box ? `at ${Math.round(box.y)} px` : "is not rendered"}`);
    });
}

/** Keyboard focus is on `#${id}-title` (a link to a section moves it there). */
async function expectNetworkFocus(h: Harness, page: Page, where: string, id: string | null) {
  const active = await page.evaluate(() => document.activeElement?.id || document.activeElement?.tagName.toLowerCase() || null);
  if (id && active !== `${id}-title`) h.fail(where, `focus is on ${active}, expected the #${id} heading`);
  if (!id && active?.endsWith("-title")) h.fail(where, `focus moved to ${active} without a link asking for it`);
}

/** Every network tab in turn: its panel settles, axe finds nothing serious, and phones do not scroll sideways. */
async function eachNetworkTab(h: Harness, page: Page, prefix: string, width: Width) {
  for (const tab of ["enclave", "contracts", "market", "verify", "risks"]) {
    const where = `${prefix} tab ${tab}`;
    await page.evaluate(() => window.scrollTo(0, 0));
    await openTab(page, tab).catch(() => h.fail(where, `the ${tab} tab did not open`));
    await settled(page).catch(() => h.fail(where, "the tab's data did not load"));
    await h.checkA11y(page, where);
    if (width === 390) await h.checkNoSideScroll(page, where);
  }
}

/**
 * The network page's tabs follow the URL hash: `/network#contracts` and `#governance` open Contracts
 * with the section in view (again once the page's data has loaded); a live check's link opens the
 * tab of its evidence; choosing a tab replaces the hash, keeps the tab strip on screen and adds no
 * history entry; the vault's Verified badge lands on Contracts. A link moves keyboard focus to the
 * section's heading; a plain load and a tab click do not. Every tab passes axe (light at both widths,
 * dark at 1280) and does not scroll sideways at 390.
 */
async function networkTabs(h: Harness) {
  for (const width of WIDTHS) {
    const ctx = await h.context(width, { wallet: false });
    let where = `guest ${width}px network tabs`;
    const page = await h.page(ctx, () => where);
    for (const id of ["contracts", "governance"]) {
      where = `guest ${width}px /network#${id}`;
      await page.goto(`${h.baseUrl}/network#${id}`, { waitUntil: "domcontentloaded" });
      await expectNetworkSection(h, page, where, id, "contracts");
      await settled(page).catch(() => undefined);
      await expectNetworkSection(h, page, `${where} (loaded)`, id, "contracts");
      await expectNetworkFocus(h, page, where, id);
      if (id === "governance") await h.shot(page, `guest-${width}-network-governance`, { fullPage: false });
    }

    where = `guest ${width}px network live checks`;
    await page.goto(`${h.baseUrl}/network`, { waitUntil: "domcontentloaded" });
    await page.locator('[data-testid="network-checks"]').waitFor({ timeout: DATA_TIMEOUT });
    await page.waitForFunction(() => document.querySelectorAll('[data-testid^="check-"][data-state="loading"]').length === 0, undefined, { timeout: DATA_TIMEOUT });
    await page
      .waitForFunction(() => document.querySelector('[data-testid="tab-enclave"]')?.getAttribute("aria-selected") === "true", undefined, { timeout: 5_000 })
      .catch(async () => h.fail(where, `/network opens on ${(await selectedNetworkTab(page)) ?? "no tab"}, expected enclave`));
    await expectNetworkFocus(h, page, where, null);
    for (const [check, id, tab] of [
      ["proposals", "governance", "contracts"],
      ["index", "indexer", "market"],
      ["key", "enclave", "enclave"],
    ] as const) {
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.locator(`[data-testid="check-${check}"] a`).click();
      await page.waitForURL((u) => u.hash === `#${id}`, { timeout: 5_000 }).catch(() => h.fail(where, `check-${check} did not link to #${id}`));
      await expectNetworkSection(h, page, `${where} check-${check}`, id, tab);
      await expectNetworkFocus(h, page, `${where} check-${check}`, id);
    }

    where = `guest ${width}px network tab click`;
    await page.evaluate(() => window.scrollTo(0, 0));
    const entries = await page.evaluate(() => history.length);
    await openTab(page, "risks");
    await page.waitForURL((u) => u.hash === "#risks", { timeout: 5_000 }).catch(() => h.fail(where, `choosing Risks left the URL at ${page.url()}`));
    if ((await page.evaluate(() => history.length)) !== entries) h.fail(where, "choosing a tab added a history entry");
    await page.locator('[data-testid="network-risks"]').waitFor({ timeout: 5_000 }).catch(() => h.fail(where, "the Risks tab shows no risks section"));
    await page.waitForTimeout(300);
    const strip = await page.locator("[data-scroll-strip]").boundingBox();
    const headerBottom = await page.evaluate(() => document.querySelector("body header")?.getBoundingClientRect().bottom ?? 0);
    if (!strip || strip.y < headerBottom - 1) h.fail(where, "choosing a tab scrolled the tab strip under the header");
    if ((await page.evaluate(() => document.activeElement?.getAttribute("data-testid"))) !== "tab-risks") h.fail(where, "choosing a tab moved focus off it");
    await eachNetworkTab(h, page, `guest ${width}px network`, width);

    where = `guest ${width}px vault Verified badge`;
    await page.goto(`${h.baseUrl}/portfolio/${SAMPLE_VAULT}`, { waitUntil: "domcontentloaded" });
    const badge = page.locator('[data-testid="verified-badge"]');
    if (await badge.waitFor({ timeout: DATA_TIMEOUT }).then(() => true, () => false)) {
      await badge.click();
      await page.waitForURL((u) => u.pathname === "/network" && u.hash === "#contracts", { timeout: 10_000 }).catch(() => h.fail(where, `the badge led to ${page.url()}`));
      await expectNetworkSection(h, page, where, "contracts", "contracts");
      await expectNetworkFocus(h, page, where, "contracts");
    } else h.fail(where, "the sample vault shows no Verified badge");
    await ctx.close();
  }

  // The dark pass sees only the Enclave tab: every tab once more in dark at 1280.
  const ctx = await h.context(1280, { wallet: false, colorScheme: "dark" });
  const where = "dark 1280px network tabs";
  const page = await h.page(ctx, () => where);
  await page.goto(`${h.baseUrl}/network`, { waitUntil: "domcontentloaded" });
  await page.locator('[data-testid="network-checks"]').waitFor({ timeout: DATA_TIMEOUT });
  await eachNetworkTab(h, page, "dark 1280px network", 1280);
  await ctx.close();
}

/**
 * Round 3, decision 1: a guest's vault page shows balances, limits and finished trades, and says
 * "Open trades are shown only to the vault's owner…" It never asks the relay for the owner-only
 * reads (open positions, outcomes), and shows no open trade, held-asset card or "Signals not
 * copied" list.
 */
async function guestVaultPrivacy(h: Harness) {
  for (const width of WIDTHS) {
    const ctx = await h.context(width, { wallet: false });
    const where = `guest ${width}px vault privacy`;
    const page = await h.page(ctx, () => where);
    const asked: string[] = [];
    page.on("request", (r) => {
      const u = r.url();
      if (/\/positions\?state=open|\/outcomes(\?|$)|\/exits(\?|$)/.test(u)) asked.push(u);
    });
    await page.goto(`${h.baseUrl}/portfolio/${SAMPLE_VAULT}`, { waitUntil: "domcontentloaded" });
    const note = page.locator('#open-trades [data-testid="open-trades-private"]');
    await note.waitFor({ timeout: DATA_TIMEOUT }).catch(() => h.fail(where, "the guest does not read the owner-only note"));
    await page.locator('#history [data-testid="vault-history"], #history [data-slot="empty"]').first().waitFor({ timeout: DATA_TIMEOUT }).catch(() => h.fail(where, "History did not load for a guest"));
    await settled(page).catch(() => undefined);
    const text = ((await note.innerText().catch(() => "")) ?? "").replace(/\s+/g, " ");
    if (!text.includes("Open trades are shown only to the vault's owner")) h.fail(where, `the note reads "${text}"`);
    for (const id of ["vault-position", "held-asset", "exit-now", "activity-missed", "unlock-open-trades"]) {
      if (await page.locator(`[data-testid="${id}"]`).count()) h.fail(where, `a guest sees ${id}`);
    }
    if (await page.locator("#not-copied").count()) h.fail(where, 'a guest sees "Signals not copied"');
    // A visitor gets no Funds card and no dock buttons.
    if (await page.locator('[data-testid="deposit-open"], [data-testid="withdraw-open"], #funds').count()) h.fail(where, "a guest sees the Funds buttons or card");
    // Limits opens on its 24-hour usage, as meters, whenever the vault's policy was read.
    const limitsUnread = await page.locator("#limits", { hasText: "could not read the vault's limits" }).count();
    if (!limitsUnread) {
      if ((await page.locator('#limits [data-testid="limits-summary"]').count()) !== 1) h.fail(where, "Limits shows no summary although the policy was read");
      for (const id of ["usage-buys", "usage-usd"]) {
        if ((await page.locator(`#limits [data-testid="${id}"] [role="meter"]`).count()) !== 1) h.fail(where, `Limits has no ${id} meter`);
      }
    }
    const callout = ((await page.locator('[data-testid="guest-callout"]').innerText().catch(() => "")) ?? "").replace(/\s+/g, " ");
    if (/Everything here is public/.test(callout)) h.fail(where, "the guest callout still says everything is public");
    if (asked.length) h.fail(where, `a guest page asked for owner-only reads: ${asked.join(", ")}`);
    if (width === 390) {
      await h.checkNoSideScroll(page, where);
      // Phones read Balances, Open trades, History, then the summary.
      const order = await page.evaluate(() =>
        ["balances-table", "open-trades", "history", "read-only-summary"].map((id) => {
          const el = document.querySelector(`[data-testid="${id}"]`);
          return el ? Math.round(el.getBoundingClientRect().top + window.scrollY) : -1;
        }),
      );
      if (order.some((y) => y < 0) || order.some((y, i) => i > 0 && y <= order[i - 1]!)) h.fail(where, `the phone order is not Balances, Open trades, History, summary: ${order.join(", ")}`);
    }
    await h.checkA11y(page, where);
    await page.locator("#open-trades").scrollIntoViewIfNeeded();
    await h.shot(page, `guest-${width}-vault-privacy`);
    await ctx.close();
  }
}
