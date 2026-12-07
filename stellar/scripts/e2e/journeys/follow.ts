/**
 * A follower's path from discovery to a funded vault, signed for real on Testnet:
 * landing → leaders → a leader with history → follow → Balanced preset → deposit 20 USDC → sign
 * both transactions → done. Afterwards the vault is read on-chain (owner, leader, balance). Also
 * opens the e2e leader's profile and a fresh account's, which has no signals and must still read well.
 *
 * Each step is screenshotted at 1280 and 390 px in one signing pass (the viewport is resized at
 * each step), so one run creates one vault.
 *
 * Opt-in: it spends Testnet USDC and creates a real vault that follows a shared leader. Run it with
 * a funded follower wallet (USDC trustline, at least 20 USDC, some XLM for fees):
 *
 *   E2E_WALLET_SECRET=S... WEB_URL=http://localhost:5181 E2E_JOURNEYS=follow pnpm e2e:web
 *
 * `E2E_FOLLOW_DRY=1` stops at the signing step without signing (for working on the pages).
 */

import { Chain } from "@sigmax/stellar-client";
import { Keypair } from "@stellar/stellar-sdk";
import type { Page } from "playwright-core";

import { loadDeployment } from "../../lib.js";
import type { Harness, Journey, Width } from "../harness.js";

/** A leader with signals and copied trades on Testnet. */
const LEADER = "GB4WD4GAGH2IX2MZI5MSTTI4AU5UPOMRZDTMWKYJMQ4LLY7LCHP6EEXD";
/** The e2e leader account (the leader journey publishes with it, so it may have signals by now). */
const E2E_LEADER = "GAWDI7743MHYYHXL3NXTQWQ76WZJOLQZXPC7DU4MORMRZT6TMK75JV4P";
const DEPOSIT = "20";
const ONE = 10_000_000n;

const short = (s: string) => `${s.slice(0, 4)}…${s.slice(-4)}`;
const HEIGHT: Record<Width, number> = { 1280: 900, 390: 844 };

export const followJourney: Journey = {
  name: "follow",
  description: "follower: landing → leaders → profile → follow (Balanced, 20 USDC) → sign → vault on-chain; empty profile",
  optIn: true,
  async run(h) {
    const deployment = loadDeployment();
    const chain = new Chain(deployment);
    const usdc = deployment.assets.USDC!.token;
    const dry = process.env.E2E_FOLLOW_DRY === "1";
    const me = h.wallet.publicKey();

    if (!dry) {
      const held = await chain.tokenBalance(usdc, me).catch(() => -1n);
      if (held < BigInt(DEPOSIT) * ONE) {
        h.fail("follow setup", `the test wallet ${short(me)} needs at least ${DEPOSIT} USDC on Testnet (has ${held < 0n ? "no account or trustline" : `${held / ONE}`}); set E2E_WALLET_SECRET to the funded follower wallet`);
        return;
      }
    }

    const ctx = await h.context(1280, { wallet: true });
    let where = "follow";
    const page = await h.page(ctx, () => where);

    /** Screenshot the current state at 1280, then at 390 (with the phone checks), then back. */
    const both = async (name: string) => {
      for (const width of [1280, 390] as const) {
        where = `follow ${width}px ${name}`;
        await page.setViewportSize({ width, height: HEIGHT[width] });
        // Screenshots show the page at rest: from the top, with no button under the pointer.
        await page.mouse.move(0, 0);
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.waitForTimeout(150);
        if (width === 390) await h.checkNoSideScroll(page, where);
        await h.checkA11y(page, where);
        await h.shot(page, `follow-${width}-${name}`);
      }
      await page.setViewportSize({ width: 1280, height: HEIGHT[1280] });
      where = `follow ${name}`;
    };

    // 1. Landing.
    await page.goto(`${h.baseUrl}/`, { waitUntil: "domcontentloaded" });
    await page.locator("main h1").first().waitFor();
    await page.locator('[data-testid="wallet-account"]').waitFor({ timeout: 15_000 }).catch(() => h.fail(where, "the test wallet did not connect"));
    await both("landing");

    // 2. Leaders directory.
    await page.locator('[data-testid="cta-find-leader"]').click();
    await h.checkTitle(page, "follow leaders", "Leaders – Sigmax");
    const row = page.locator(`[data-testid="leader-${LEADER}"]`).first();
    await row.waitFor({ timeout: 90_000 });
    await both("leaders");
    await checkStretchedRows(h, page);

    // 3. The leader's profile (opened by a click far from the address: the whole row is the link).
    await clickCentre(page, row.locator("td").last());
    await h.checkTitle(page, "follow profile", `Leader ${short(LEADER)} – Sigmax`);
    await page.locator('[data-testid="signal-list"]').waitFor({ timeout: 60_000 });
    await checkProfile(h, page, "follow profile");
    await both("leader");
    await checkTrustFirstOnPhones(h, page);

    // 4. Follow: limits with the Balanced preset.
    await page.locator('[data-testid="copy-leader"]').first().click();
    await h.checkTitle(page, "follow flow", `Copy ${short(LEADER)} – Sigmax`);
    await page.locator('[data-testid="follow-step-0"]').waitFor();
    await page.locator('[data-testid="preset-balanced"]').click();
    if ((await page.locator('[data-testid="preset-balanced"]').getAttribute("aria-checked")) !== "true") h.fail(where, "Balanced is not selected");
    await both("limits");

    // 5. Amount, with the worked example.
    await page.locator('[data-testid="follow-continue"]').click();
    await page.locator('[data-testid="follow-step-1"]').waitFor();
    await page.locator('[data-testid="deposit-amount"]').fill(DEPOSIT);
    await page.locator('[data-testid="worked-example"]').waitFor({ timeout: 30_000 });
    // The money line: the vault spends USDC on XLM, and the daily line stays in the deposit's terms.
    const example = await page.locator('[data-testid="worked-example"]').innerText();
    if (!/spends at most\s+5\.00 USDC\s+on XLM/.test(example)) h.fail(where, `worked example does not say the vault spends 5 USDC on XLM: "${example.slice(0, 120)}"`);
    if (/buys at most|\(\$5\.00\)/.test(example)) h.fail(where, "worked example still says 'buys at most' or repeats the dollar value");
    const daily = await page.locator('[data-testid="example-daily"]').innerText();
    if (!daily.includes(`With ${DEPOSIT}.00 USDC in it`) || /adding up to at most \$400/.test(daily)) h.fail(where, `daily line is not in the deposit's terms: "${daily}"`);
    if ((await page.locator('[data-testid="already-following"]').count()) > 0 && (await page.locator('[data-testid="already-following"][data-compact]').count()) === 0) {
      h.fail(where, "the 'already following' note is not compact after the first step");
    }
    await both("amount");

    // 6. Review.
    await page.locator('[data-testid="follow-continue"]').click();
    await page.locator('[data-testid="follow-step-2"]').waitFor();
    const reviewed = (await page.locator('[data-testid="review-deposit"]').innerText()).trim();
    if (reviewed !== `${DEPOSIT} USDC`) h.fail(where, `review shows a deposit of "${reviewed}"`);
    if (!/Sigmax takes no fee today/.test(await page.locator('[data-testid="review-fees"]').innerText().catch(() => ""))) h.fail(where, "review does not state the fees");
    await both("review");

    // 7. Sign.
    await page.locator('[data-testid="follow-continue"]').click();
    await page.locator('[data-testid="follow-step-3"]').waitFor();
    await both("sign");

    if (!dry) {
      await page.locator('[data-testid="follow-sign"]').click();
      // The hash shows as soon as the wallet has signed, before the network confirms.
      await page
        .locator('[data-testid="tx-create"] a[href*="/tx/"]')
        .waitFor({ timeout: 60_000 })
        .catch(() => h.fail(where, "no transaction link after signing the vault creation"));
      await h.shot(page, "follow-1280-signing");
      const done = page.locator('[data-testid="follow-done"]');
      await Promise.race([
        done.waitFor({ timeout: 240_000 }),
        page
          .locator('[data-testid="tx-progress"] [data-stage="failed"]')
          .waitFor({ timeout: 240_000 })
          .then(async () => {
            throw new Error(`signing failed: ${await page.locator('[data-testid="tx-progress"]').innerText()}`);
          }),
      ]);
      await both("done");

      // 8. The vault exists on-chain, is owned by the follower and holds the deposit.
      const vault = await done.getAttribute("data-vault");
      if (!vault) {
        h.fail(where, "the done state does not name the vault");
      } else {
        console.log(`  vault ${vault}`);
        const state = await chain.vaultState(vault);
        if (state.owner !== me) h.fail(where, `vault owner is ${state.owner}, expected ${me}`);
        if (state.policy.leader !== LEADER) h.fail(where, `vault follows ${state.policy.leader}, expected ${LEADER}`);
        if (state.policy.maxTradeBps !== 2_500 || state.policy.maxDailyTrades !== 6) h.fail(where, "vault limits are not the Balanced preset");
        if (state.balances[usdc] !== BigInt(DEPOSIT) * ONE) h.fail(where, `vault holds ${state.balances[usdc]} USDC base units, expected ${BigInt(DEPOSIT) * ONE}`);
        const href = await page.locator('[data-testid="open-vault"]').getAttribute("href");
        if (href !== `/portfolio/${vault}`) h.fail(where, `"Open your vault" links to ${href}`);
      }
    }

    // 9. A leader with no signals still gets a real profile.
    await emptyProfile(h, page, both);
    await ctx.close();
  },
};

/**
 * The e2e leader's profile, whatever it holds by now (the leader journey publishes with it), and a
 * fresh random account's, which is sure to have no signals: it must read as a new leader, not as
 * an error or a blank page.
 */
async function emptyProfile(h: Harness, page: Page, both: (name: string) => Promise<void>) {
  await page.goto(`${h.baseUrl}/leaders/${E2E_LEADER}`, { waitUntil: "domcontentloaded" });
  await h.checkTitle(page, "follow e2e leader profile", `Leader ${short(E2E_LEADER)} – Sigmax`);
  await page
    .locator('[data-testid="leader-new"], [data-testid="signal-list"]')
    .first()
    .waitFor({ timeout: 60_000 })
    .catch(() => h.fail("follow e2e leader profile", "the profile shows neither signals nor the new-leader state"));
  if (await page.locator('[data-testid="signal-list"]').count()) await checkProfile(h, page, "follow e2e leader profile");
  await both("leader-e2e");

  const fresh = Keypair.random().publicKey();
  await page.goto(`${h.baseUrl}/leaders/${fresh}`, { waitUntil: "domcontentloaded" });
  await h.checkTitle(page, "follow new leader profile", `Leader ${short(fresh)} – Sigmax`);
  await page
    .locator('[data-testid="leader-new"]')
    .waitFor({ timeout: 60_000 })
    .catch(() => h.fail("follow new leader profile", 'no "New leader" state for an account without signals'));
  const intro = await page.locator('[data-testid="leader-intro"]').innerText().catch(() => "");
  if (!/links this exact address from their own X or Telegram/.test(intro) || !intro.includes(fresh)) h.fail("follow new leader profile", "no visitor intro with the full address");
  await both("leader-new");
}

/**
 * Directory rows are one stretched link: a click on a far cell opens that leader (not another one,
 * as it would if the link's overlay escaped its row), and the copy button above it copies without
 * navigating.
 */
async function checkStretchedRows(h: Harness, page: Page) {
  const where = "follow leaders rows";
  const rows = page.locator('table [data-testid^="leader-G"]');
  const n = Math.min(await rows.count(), 3);
  for (let i = 0; i < n; i++) {
    const r = rows.nth(i);
    const address = (await r.getAttribute("data-testid"))!.slice("leader-".length);
    await clickCentre(page, r.locator("td").nth(2));
    await page.waitForURL(`**/leaders/${address}`, { timeout: 15_000 }).catch(() => h.fail(where, `row ${i + 1} did not open its own leader (at ${page.url()})`));
    await page.goBack();
    await rows.first().waitFor({ timeout: 30_000 });
  }
  const before = page.url();
  await rows.first().getByRole("button", { name: /Copy address/ }).click();
  await page.waitForTimeout(300);
  if (page.url() !== before) h.fail(where, `the copy button navigated to ${page.url()}`);
}

/** A real pointer click at the element's centre, wherever the overlay above it sends it (a stretched link). */
async function clickCentre(page: Page, el: ReturnType<Page["locator"]>) {
  await el.scrollIntoViewIfNeeded();
  const box = await el.boundingBox();
  if (!box) throw new Error("element to click has no box");
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

/** The profile's must-haves: the visitor intro, honest 0-copy rows, "Latest N of M", the trust card with fees. */
async function checkProfile(h: Harness, page: Page, where: string) {
  if (!(await page.locator('[data-testid="leader-intro"]').count())) {
    // Hidden only when the connected wallet already copies this leader.
    console.log(`  ${where}: intro hidden (this wallet already copies the leader)`);
  } else {
    const intro = await page.locator('[data-testid="leader-intro"]').innerText();
    if (!/links this exact address from their own X or Telegram/.test(intro)) h.fail(where, "the intro does not tell visitors to check the address");
  }
  const list = await page.locator('[data-testid="signal-list"]').innerText();
  if (/not known|skips not/i.test(list)) h.fail(where, "a signal row still says 'not known'");
  const zero = page.locator('[data-testid="signal-row"][data-copies="0"]');
  if ((await zero.count()) > 0) {
    if (!(await page.locator('[data-testid="zero-copies-note"]').count())) h.fail(where, "0-copy signals without the footnote");
    // No empty bar track on a 0-copy row (a bar showing only skipped or failed vaults is fine).
    const bars = await zero.locator(".rounded-full.bg-muted:not(:has(> div))").count();
    if (bars) h.fail(where, `${bars} empty bar(s) on 0-copy signal rows`);
  }
  for (const label of ["Commitment", "Commit transaction"]) if (!list.includes(label)) h.fail(where, `signal rows lack "${label}"`);
  const heading = (await page.locator('[data-testid="trade-list-heading"]').innerText().catch(() => "")).trim();
  if (heading && !/^(Latest \d[\d,]* of \d[\d,]* copied trades|\d[\d,]* copied trades?)$/.test(heading)) h.fail(where, `copied trades heading reads "${heading}"`);
  if (/Show all \d+ trades/.test(await page.locator('[data-testid="trade-list"]').innerText().catch(() => ""))) h.fail(where, 'the trade list still offers "Show all" for a partial list');
  if (!/Sigmax takes no fee today/.test(await page.locator('[data-testid="fees"]').innerText().catch(() => ""))) h.fail(where, "the trust panel does not state the fees");
}

/** On a phone the trust card comes right after the stats, before the signal list. */
async function checkTrustFirstOnPhones(h: Harness, page: Page) {
  await page.setViewportSize({ width: 390, height: HEIGHT[390] });
  const trust = await page.locator('[data-testid="trust-panel"]').boundingBox();
  const signals = await page.locator('[data-testid="signal-list"]').boundingBox();
  if (!trust || !signals || trust.y > signals.y) h.fail("follow profile 390px", "the trust card is not above the signal list on phones");
  const shownSignals = await page.locator('[data-testid="signal-row"]:visible').count();
  if (shownSignals > 3) h.fail("follow profile 390px", `${shownSignals} signal rows shown before "Show all" (expected at most 3)`);
  await page.setViewportSize({ width: 1280, height: HEIGHT[1280] });
}
