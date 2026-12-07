/**
 * The leader's journey, with the test wallet as the leader. Two parts:
 *
 * 1. Mocked relay (`page.route`, nothing signed): the studio in a browser with no stored signals,
 *    against a leader with 250 signals, 2 vaults following, both holding XLM, and a verified
 *    domain. Checks "Your link" comes before the record on phones, the record shows 3 rows on
 *    phones and 10 on wide screens with "Latest 25 of 250" and "Show N more", the domain appears in
 *    full on the card and in the post text, the preview image carries the relay's `?v=`, and the
 *    close form needs no entry and shows how many vaults hold XLM. Then that browser publishes a
 *    full close (one real commit on Testnet; the relay's job is mocked: one vault sold, one
 *    skipped), and the result says "(all it held, up to the pool's depth)", offers "Close again" as a secondary
 *    action, and leaves "Publish another signal" the one primary action.
 * 2. Live Testnet: publish an entry (XLM/USDC, 10%), sign the commit through the bridge, wait for
 *    the relay's job to reach a final state with every vault's outcome shown (the form locks
 *    meanwhile, and "Publish another signal" is the one primary action), then publish a full close
 *    from a second browser that never sent anything (a close names no entry), copy the share link,
 *    and open /network. One screenshot per step at 1280 and at 390 px.
 *
 * Part 2 commits two real signals, so the journey is opt-in and needs a funded account:
 *
 *   E2E_WALLET_SECRET=<leader secret> E2E_JOURNEYS=leader pnpm e2e:web
 *
 * The outcome per vault depends on the relay's enclave (with no enclave every job ends `failed`,
 * with none following, `done` and empty): the journey asserts that the page reaches a final state
 * and shows each vault's outcome, whatever it is.
 */

import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { StrKey } from "@stellar/stellar-sdk";
import type { BrowserContext, Page } from "playwright-core";

import type { Harness, Journey } from "../harness.js";

/** Commit, relay pick-up, up to two re-posts: generous, the relay polls Testnet. */
const RUN_TIMEOUT = 10 * 60_000;

/** The XLM token contract of the Testnet deployment (the relay keys `holdings` by contract id). */
const XLM_TOKEN = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
const USDC_TOKEN = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
const MOCK_DOMAIN = "trading-desk.long-domain-name.io";

export const leaderJourney: Journey = {
  name: "leader",
  description: "studio: mocked record (layout, holdings, domain, preview version), then publish an entry and a close from a fresh browser on Testnet",
  optIn: true,
  async run(h) {
    if (!process.env.E2E_WALLET_SECRET) throw new Error("the leader journey signs on Testnet: set E2E_WALLET_SECRET to a funded leader account");
    await mockedStudio(h);
    await liveStudio(h);
  },
};

// -- part 1: mocked relay ----------------------------------------------------------------------

async function mockedStudio(h: Harness) {
  const ctx = await h.context(1280, { wallet: true });
  let where = "leader mocked";
  const page = await h.page(ctx, () => where);
  const address = h.wallet.publicKey();
  await mockRelay(ctx, address);

  where = "leader mocked studio";
  await page.goto(`${h.baseUrl}/studio`, { waitUntil: "domcontentloaded" });
  await page.locator('[data-testid="publish-form"]').waitFor({ timeout: 30_000 });
  await page.locator('[data-testid="leader-stats"]').waitFor({ timeout: 30_000 });
  await page.locator('[data-testid="share-domain"]').waitFor({ timeout: 15_000 }).catch(() => h.fail(where, "the verified domain is not on the share card"));
  if (await page.evaluate((a) => localStorage.getItem(`sigmax.signals.${a}`), address)) h.fail(where, "this browser was expected to hold no sent signals");

  // The record: "Latest 25 of 250", 10 rows wide, 3 on phones, "Show N more".
  const listed = (await page.locator('[data-testid="signals-window"]').innerText().catch(() => "")).trim();
  if (listed !== "Latest 25 of 250") h.fail(where, `the record says "${listed}", expected "Latest 25 of 250"`);
  await expectVisibleRows(h, page, where, 10);
  await expectText(h, page, where, '[data-testid="record-more"]', /^Show 15 more$/);

  // The domain in full, on the card and in the post text; the preview at the relay's version.
  await expectText(h, page, where, '[data-testid="share-domain"]', new RegExp(`${MOCK_DOMAIN.replace(/\./g, "\\.")} \\(verified\\)`));
  const x = new URL((await page.locator('[data-testid="share-x"]').getAttribute("href")) ?? "https://x.invalid");
  if (!x.searchParams.get("text")?.includes(`as ${MOCK_DOMAIN} (verified)`)) h.fail(where, `the post text does not name the verified domain: "${x.searchParams.get("text")}"`);
  const src = await page.locator('[data-testid="link-preview-image"]').getAttribute("src");
  if (!src?.endsWith(`/l/${address}/og.png?v=250-2-7`)) h.fail(where, `the preview image is "${src}", expected the relay's /l/<address>/og.png?v=250-2-7`);
  await both(h, page, where, "leader-mocked-studio");

  // Phones: "Your link" before "Your record", 3 rows, then all 25.
  where = "leader mocked phone";
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(250);
  const linkTop = await page.locator('[data-testid="share-card"]').evaluate((e) => e.getBoundingClientRect().top);
  const recordTop = await page.locator('[data-testid="leader-record"]').evaluate((e) => e.getBoundingClientRect().top);
  if (!(linkTop < recordTop)) h.fail(where, "on a phone, Your link does not come before Your record");
  await expectVisibleRows(h, page, where, 3);
  await expectText(h, page, where, '[data-testid="record-more"]', /^Show 22 more$/);
  await page.locator('[data-testid="record-more"]').click();
  await expectVisibleRows(h, page, where, 25);
  await h.checkNoSideScroll(page, where);
  await page.locator('[data-testid="record-more"]').click();
  await expectVisibleRows(h, page, where, 3);
  await h.shot(page, "leader-mocked-phone-390");
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.waitForTimeout(250);

  // A close from this browser, which sent nothing: no entry to pick, the holders counted.
  where = "leader mocked close";
  await page.locator('[data-testid="kind-close"]').click();
  await expectCloseForm(h, page, where);
  await expectText(h, page, where, '[data-testid="holding-count"]', /Followers' vaults holding XLM\s*2/);
  await expectText(h, page, where, '[data-testid="publish-submit"]', /Seal and publish close/);
  if (await page.locator('[data-testid="publish-submit"]').isDisabled()) h.fail(where, "a close cannot be published from a browser with no stored entries");
  await both(h, page, where, "leader-mocked-close");

  // Publish it: the commit is real, the relay's job is mocked (one vault sold all, one skipped).
  where = "leader mocked close run";
  await mockJob(ctx);
  await page.locator('[data-testid="publish-submit"]').click();
  await page.locator('[data-testid="publish-run"][data-state="settled"], [data-testid="publish-run"][data-state="error"]').waitFor({ timeout: 180_000 });
  if ((await page.locator('[data-testid="publish-run"]').getAttribute("data-state")) === "error") {
    h.fail(where, `publishing stopped: ${await page.locator('[data-testid="publish-run"] [role="alert"]').innerText().catch(() => "no message")}`);
  } else {
    if ((await page.locator('[data-testid="publish-run"]').getAttribute("data-outcome")) !== "some") h.fail(where, "the mocked close did not settle as partly copied");
    await expectText(h, page, where, '[data-testid="vault-result"][data-status="submitted"]', /\(all it held, up to the pool's depth\)/);
    await expectText(h, page, where, '[data-testid="vault-result"][data-status="skipped"]', /This vault held none of the asset to sell\./);
    await expectText(h, page, where, '[data-testid="close-again"]', /^Close again: sell all XLM$/);
    await expectOnePrimary(h, page, where);
    const stored = await page.evaluate((a) => JSON.parse(localStorage.getItem(`sigmax.signals.${a}`) ?? "[]") as { kind: string; copied?: string[] }[], address);
    if (stored.length !== 1 || stored[0]!.kind !== "close" || stored[0]!.copied?.length !== 1) h.fail(where, `this browser stored ${JSON.stringify(stored)}`);
    await both(h, page, where, "leader-mocked-close-settled");
    // The secondary action opens a full close of the same pair.
    await page.locator('[data-testid="close-again"]').click();
    await expectCloseForm(h, page, where);
    await expectText(h, page, where, '[data-testid="last-close"]', /sold in 1 vault, 1 skipped/);
  }

  await ctx.close();
}

/** The relay's job for whatever is posted: waiting for the commit, then done with one vault that sold and one that skipped. */
async function mockJob(ctx: BrowserContext) {
  const vault = () => StrKey.encodeContract(randomBytes(32));
  const [sold, skipped] = [vault(), vault()];
  const jobs = new Map<string, number>();
  const job = (commitment: string, done: boolean) => ({
    commitment,
    receivedAt: jobs.get(commitment) ?? Date.now(),
    status: done ? "done" : "waiting-for-commit",
    results: done
      ? [
          { vault: sold, status: "submitted", attempts: 1, tx: randomBytes(32).toString("hex"), tokenIn: XLM_TOKEN, tokenOut: USDC_TOKEN, amountIn: "167238000", amountOut: "18911000" },
          { vault: skipped, status: "skipped", reason: "no_balance", attempts: 1 },
        ]
      : [],
  });
  const json = (body: unknown) => ({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
  await ctx.route(
    (url) => url.pathname === "/signals" || url.pathname.startsWith("/signals/"),
    (route) => {
      const req = route.request();
      if (req.method() === "POST") {
        const { commitment } = JSON.parse(req.postData() ?? "{}") as { commitment: string };
        jobs.set(commitment, Date.now());
        return route.fulfill(json(job(commitment, false)));
      }
      const commitment = new URL(req.url()).pathname.split("/").pop() ?? "";
      return jobs.has(commitment) ? route.fulfill(json(job(commitment, true))) : route.fulfill({ status: 404, contentType: "application/json", body: '{"error":"unknown"}' });
    },
  );
}

/** The relay's answers for `address`: a busy leader, holdings per token, a verified domain, and a stand-in card image. */
async function mockRelay(ctx: BrowserContext, address: string) {
  const now = Date.now();
  const recentSignals = Array.from({ length: 25 }, (_, i) => ({
    commitment: (i + 1).toString(16).padStart(64, "a"),
    seq: 250 - i,
    committedAt: new Date(now - (i + 1) * 3_600_000).toISOString(),
    ledger: 1_000_000 - i,
    tx: (i + 1).toString(16).padStart(64, "b"),
    vaults: i % 3 === 0 ? { submitted: 2, skipped: 0, failed: 0, source: "relay" } : { submitted: 0, skipped: null, failed: null, source: "chain" },
  }));
  const detail = {
    address,
    signals: 250,
    signalsTotal: 250,
    lastSignalAt: recentSignals[0]!.committedAt,
    followers: 2,
    delegatedUsd: "412500000",
    copiedTrades: 7,
    homeDomain: MOCK_DOMAIN,
    verified: true,
    holdings: { [XLM_TOKEN]: { vaults: 2 }, CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA: { vaults: 2 } },
    recentSignals,
    recentTrades: [],
  };
  const identity = { address, homeDomain: MOCK_DOMAIN, verified: true, checkedAt: new Date(now).toISOString() };
  const json = (body: unknown) => ({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
  await ctx.route(
    (url) => url.pathname === `/leaders/${address}` || url.pathname === `/leaders/${address}/identity`,
    (route) => route.fulfill(json(new URL(route.request().url()).pathname.endsWith("/identity") ? identity : detail)),
  );
  const png = readFileSync(fileURLToPath(new URL("../../../web/public/og.png", import.meta.url)));
  await ctx.route((url) => url.pathname === `/l/${address}/og.png`, (route) => route.fulfill({ status: 200, contentType: "image/png", body: png }));
}

async function expectVisibleRows(h: Harness, page: Page, where: string, n: number) {
  const visible = await page.locator('[data-testid="recent-signals"] > li:visible').count();
  if (visible !== n) h.fail(where, `the record shows ${visible} signal rows, expected ${n}`);
}

// -- part 2: live Testnet ----------------------------------------------------------------------

async function liveStudio(h: Harness) {
  const ctx = await h.context(1280, { wallet: true });
  await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: h.baseUrl });
  let where = "leader";
  const page = await h.page(ctx, () => where);
  const address = h.wallet.publicKey();

  // 1. The studio, connected.
  where = "leader studio";
  await page.goto(`${h.baseUrl}/studio`, { waitUntil: "domcontentloaded" });
  await page.locator('[data-testid="publish-form"]').waitFor({ timeout: 30_000 });
  await page.locator('[data-testid="leader-record"]').waitFor();
  await settleRecord(page);
  await h.checkTitle(page, where, "Studio – Sigmax");
  await both(h, page, where, "leader-studio");

  // 2. An entry: XLM bought with USDC, 10% of each vault's USDC.
  where = "leader entry form";
  await page.locator('[data-testid="kind-entry"]').click();
  await expectText(h, page, where, '[data-testid="base-asset"]', /XLM/);
  await expectText(h, page, where, '[data-testid="quote-asset"]', /USDC/);
  await page.getByRole("button", { name: "10%" }).click();
  if ((await page.locator('[data-testid="size-pct"]').inputValue()) !== "10") h.fail(where, "the 10% preset did not set the size");
  await both(h, page, where, "leader-entry-form");

  // 3-4. Publish, sign through the bridge, follow the job to its end.
  where = "leader entry run";
  await page.locator('[data-testid="publish-submit"]').click();
  const entry = await followRun(h, page, where, "leader-entry");
  if (entry) {
    // A published signal locks the form: one more click cannot publish it twice.
    if (!(await page.locator('[data-testid="publish-form"][data-locked]').count())) h.fail(where, "the form is not locked after a publish");
    if (await page.locator('[data-testid="publish-submit"]').count()) h.fail(where, "the publish button is still offered after a publish");
  }

  // 5. A close from a second browser that never sent anything: a close names no entry.
  where = "leader close form";
  const ctx2 = await h.context(1280, { wallet: true });
  const page2 = await h.page(ctx2, () => where);
  await page2.goto(`${h.baseUrl}/studio`, { waitUntil: "domcontentloaded" });
  await page2.locator('[data-testid="publish-form"]').waitFor({ timeout: 30_000 });
  await settleRecord(page2);
  if (await page2.evaluate((a) => localStorage.getItem(`sigmax.signals.${a}`), address)) h.fail(where, "the second browser already holds sent signals");
  await page2.locator('[data-testid="kind-close"]').click();
  await expectCloseForm(h, page2, where);
  await page2.locator('[data-testid="close-partial"]').click();
  if (!(await page2.locator('[data-testid="close-pct"]').count())) h.fail(where, "Partial close does not reveal the share");
  await expectText(h, page2, where, '[data-testid="close-help"]', /Each vault sells 50% of all the XLM it holds, including what earlier entries bought\./);
  await page2.locator('[data-testid="close-all"]').click();
  await both(h, page2, where, "leader-close-form");

  where = "leader close run";
  await page2.locator('[data-testid="publish-submit"]').click();
  await followRun(h, page2, where, "leader-close");

  // The record lists both signals: the entry from the relay's index, the close from this browser meanwhile.
  where = "leader record";
  await page2
    .locator('[data-testid="recent-signals"] > li')
    .nth(1)
    .waitFor({ state: "attached", timeout: 60_000 })
    .catch(() => h.fail(where, "the record does not list the two signals"));

  // 6. The share link: copy it, check the clipboard; the preview carries the relay's version.
  where = "leader share";
  const card = page.locator('[data-testid="share-card"]');
  await card.scrollIntoViewIfNeeded();
  await page.locator('[data-testid="share-copy"]').click();
  // The share link is the relay's per-leader page, `<share origin>/l/<address>`, not the SPA path.
  const expected = (await page.locator('[data-testid="share-url"]').innerText()).trim();
  if (!new RegExp(`^https?://[^/]+/l/${address}$`).test(expected)) h.fail(where, `the share link is "${expected}", expected <share origin>/l/${address}`);
  const copied = await page.evaluate(() => navigator.clipboard.readText()).catch(() => "");
  if (copied !== expected) h.fail(where, `the clipboard holds "${copied}", expected "${expected}"`);
  const x = await page.locator('[data-testid="share-x"]').getAttribute("href");
  if (!x?.startsWith("https://twitter.com/intent/tweet?") || !x.includes(encodeURIComponent(expected))) h.fail(where, "the X link does not carry the share link");
  const src = await page.locator('[data-testid="link-preview-image"]').getAttribute("src");
  if (!src || !new RegExp(`/l/${address}/og\\.png\\?v=(new|\\d+-\\d+-\\d+)$`).test(src)) h.fail(where, `the preview image "${src}" does not carry the relay's ?v= version`);
  await both(h, page, where, "leader-share");
  await ctx2.close();

  // 7. The transparency page, after every live check has answered.
  where = "leader network";
  await page.goto(`${h.baseUrl}/network`, { waitUntil: "domcontentloaded" });
  await page.locator('[data-testid="network-checks"]').waitFor();
  await page
    .waitForFunction(() => document.querySelectorAll('[data-testid^="check-"][data-state="loading"]').length === 0, undefined, { timeout: 90_000 })
    .catch(() => h.fail(where, "some live checks never answered"));
  await h.checkTitle(page, where, "Network – Sigmax");
  await both(h, page, where, "leader-network");

  await ctx.close();
}

// -- shared checks -----------------------------------------------------------------------------

/** The close form: no entry to pick, Close all by default, the share hidden until Partial close, the plain sentence. */
async function expectCloseForm(h: Harness, page: Page, where: string) {
  await page.locator('[data-testid="close-help"]').waitFor();
  if (await page.locator('[data-testid="entry-picker"], [data-testid="entry-option"]').count()) h.fail(where, "the close still asks for an entry");
  if ((await page.locator('[data-testid="close-all"]').getAttribute("aria-pressed")) !== "true") h.fail(where, "the close does not default to Close all");
  if (await page.locator('[data-testid="close-pct"]').count()) h.fail(where, "the partial share is shown before Partial close is chosen");
  await expectText(h, page, where, '[data-testid="kind-close"]', /Close: sell back XLM/);
  await expectText(h, page, where, '[data-testid="close-help"]', /Each vault sells 100% of all the XLM it holds, including what earlier entries bought\./);
}

/** After a publish settles: exactly one primary button in the form and the run panel, "Publish another signal". */
async function expectOnePrimary(h: Harness, page: Page, where: string) {
  const primaries = await page
    .locator('[data-testid="publish-form"] [data-slot="button"]:visible, [data-testid="publish-run"] [data-slot="button"]:visible')
    .evaluateAll((els) => els.filter((e) => e.classList.contains("bg-primary")).map((e) => (e.textContent ?? "").trim()));
  if (primaries.length !== 1 || primaries[0] !== "Publish another signal") h.fail(where, `primary actions after publishing: ${JSON.stringify(primaries)}, expected only "Publish another signal"`);
  if (await page.locator('[data-testid="publish-another"]').count()) h.fail(where, "the run panel repeats Publish another");
}

/** Screenshot at 1280, then at 390 with the phone checks, then back to 1280. */
async function both(h: Harness, page: Page, where: string, name: string) {
  await h.checkA11y(page, `${where} 1280px`);
  await h.shot(page, `${name}-1280`);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(250);
  await h.checkNoSideScroll(page, `${where} 390px`);
  await h.checkA11y(page, `${where} 390px`);
  await h.shot(page, `${name}-390`);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.waitForTimeout(250);
}

async function expectText(h: Harness, page: Page, where: string, selector: string, re: RegExp) {
  const text = (await page.locator(selector).innerText().catch(() => "")).replace(/\s+/g, " ").trim();
  if (!re.test(text)) h.fail(where, `${selector} shows "${text}", expected ${re}`);
}

/** The record settles from loading to stats, the first-signal steps, or the still-indexing note. */
async function settleRecord(page: Page) {
  await page
    .locator('[data-testid="leader-stats"], [data-testid="first-signal"], [data-testid="leader-record"] [role="status"]:not(:has(.sr-only))')
    .first()
    .waitFor({ timeout: 30_000 })
    .catch(() => undefined);
}

/**
 * Follow one publish: the panel passes the wallet step, reaches `copying`, then `settled`. Checks
 * the job is final (or reported lost), that every vault has an outcome and the status line says
 * what happened, and that "Publish another signal" is then the one primary action. Returns the
 * commitment.
 */
async function followRun(h: Harness, page: Page, where: string, name: string): Promise<string | null> {
  const panel = page.locator('[data-testid="publish-run"]');
  await panel.waitFor({ timeout: 15_000 });
  await page
    .locator('[data-testid="publish-run"][data-state="copying"], [data-testid="publish-run"][data-state="settled"], [data-testid="publish-run"][data-state="error"]')
    .waitFor({ timeout: 120_000 });
  if ((await panel.getAttribute("data-state")) === "copying") await both(h, page, `${where} copying`, `${name}-copying`);

  await page
    .locator('[data-testid="publish-run"][data-state="settled"], [data-testid="publish-run"][data-state="error"]')
    .waitFor({ timeout: RUN_TIMEOUT });
  const state = await panel.getAttribute("data-state");
  if (state === "error") {
    h.fail(where, `publishing stopped: ${await panel.locator('[role="alert"]').innerText().catch(() => "no message")}`);
    await both(h, page, where, `${name}-error`);
    return null;
  }

  const job = await panel.getAttribute("data-job-status");
  const lost = await panel.getByText("The relay lost track of this signal").count();
  if (!["done", "partial", "failed"].includes(job ?? "") && !lost) h.fail(where, `the job settled with status "${job}"`);
  const status = (await page.locator('[data-testid="tx-copy"]').innerText()).trim().replace(/\s+/g, " ");
  if (!status) h.fail(where, "no status line after the run");
  const rows = page.locator('[data-testid="vault-result"]');
  const n = await rows.count();
  for (let i = 0; i < n; i++) {
    const s = await rows.nth(i).getAttribute("data-status");
    const text = (await rows.nth(i).innerText()).trim();
    if (!["submitted", "skipped", "failed"].includes(s ?? "") || !/Copied|Skipped|Failed/.test(text)) h.fail(where, `vault row ${i} shows no outcome`);
  }
  if (!(await panel.getByRole("link", { name: /^[0-9a-f]{6}…[0-9a-f]{6}/ }).count())) h.fail(where, "no link to the commit transaction");
  const outcome = await panel.getAttribute("data-outcome");
  if (outcome === "reached-none" && !(await panel.locator('[data-testid="reached-none"]').count())) h.fail(where, "a signal that reached no vault is not called out");
  await expectOnePrimary(h, page, where);
  console.log(`  ${where}: job ${job ?? "lost"}, outcome ${outcome}, ${n} vault row(s); "${status}"`);
  await both(h, page, where, `${name}-settled`);
  const commitment = await panel.locator('[data-testid="run-ids"] dd[title]').first().getAttribute("title");
  return commitment;
}
