/**
 * The leader's journey on live Testnet, with the test wallet as the leader: open the studio,
 * publish an entry (XLM/USDC, 10%), sign the commit through the bridge, wait for the relay's job to
 * reach a final state with every vault's outcome shown (the form locks meanwhile), publish a close
 * of that entry (selling all of it by default), copy the share link, then open /network. One
 * screenshot per step at 1280 and at 390 px.
 *
 * It commits two real signals, so it is opt-in and needs a funded account:
 *
 *   E2E_WALLET_SECRET=<leader secret> E2E_JOURNEYS=leader pnpm e2e:web
 *
 * The outcome per vault depends on the relay's enclave (with no enclave every job ends `failed`,
 * with none following, `done` and empty): the journey asserts that the page reaches a final state
 * and shows each vault's outcome, whatever it is.
 */

import type { Page } from "playwright-core";

import type { Harness, Journey } from "../harness.js";

/** Commit, relay pick-up, up to two re-posts: generous, the relay polls Testnet. */
const RUN_TIMEOUT = 10 * 60_000;

export const leaderJourney: Journey = {
  name: "leader",
  description: "studio: publish an entry and its close on Testnet, see each vault's outcome, copy the share link, open /network",
  optIn: true,
  async run(h) {
    if (!process.env.E2E_WALLET_SECRET) throw new Error("the leader journey signs on Testnet: set E2E_WALLET_SECRET to a funded leader account");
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

    // 5. Close that entry: the form switches to close with it chosen.
    where = "leader close form";
    // "Close this entry" is offered once a vault copied it; otherwise (no enclave, no follower) the
    // close is started from the form, picking the entry by hand.
    if (await page.locator('[data-testid="close-this-entry"]').count()) {
      await page.locator('[data-testid="close-this-entry"]').click();
      await page.locator('[data-testid="entry-picker"]').waitFor();
    } else {
      await page.locator('[data-testid="publish-unlock"]').click();
      await page.locator('[data-testid="kind-close"]').click();
      await page.locator('[data-testid="entry-picker"]').waitFor();
      if (entry) await page.locator(`[data-testid="entry-picker"] input[value="${entry}"]`).check();
    }
    const checked = await page.locator('[data-testid="entry-picker"] input[type=radio]:checked').getAttribute("value");
    if (!entry || checked !== entry) h.fail(where, `the close does not reference the entry just published (${checked ?? "none"} vs ${entry ?? "none"})`);
    // A close sells all of each vault's position unless "Partial close" is chosen.
    if ((await page.locator('[data-testid="close-all"]').getAttribute("aria-pressed")) !== "true") h.fail(where, "the close does not default to Close all");
    if (await page.locator('[data-testid="close-pct"]').count()) h.fail(where, "the partial share is shown before Partial close is chosen");
    await page.locator('[data-testid="close-partial"]').click();
    if (!(await page.locator('[data-testid="close-pct"]').count())) h.fail(where, "Partial close does not reveal the share");
    await page.locator('[data-testid="close-all"]').click();
    await both(h, page, where, "leader-close-form");

    where = "leader close run";
    await page.locator('[data-testid="publish-submit"]').click();
    await followRun(h, page, where, "leader-close");

    // The record lists both signals (from the relay's index, or from this browser while it catches up).
    where = "leader record";
    await page
      .locator('[data-testid="recent-signals"] > li')
      .nth(1)
      .waitFor({ timeout: 30_000 })
      .catch(() => h.fail(where, "the record does not list the two signals"));

    // 6. The share link: copy it, check the clipboard.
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
    await both(h, page, where, "leader-share");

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
  },
};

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
  const text = await page.locator(selector).innerText();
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
 * the job is final (or reported lost), and that every vault has an outcome and the status line says
 * what happened. Returns the commitment.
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
  console.log(`  ${where}: job ${job ?? "lost"}, outcome ${outcome}, ${n} vault row(s); "${status}"`);
  await both(h, page, where, `${name}-settled`);
  const commitment = await panel.locator('[data-testid="run-ids"] dd[title]').first().getAttribute("title");
  return commitment;
}
