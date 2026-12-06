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

    // 3. The leader's profile.
    await row.getByRole("link").first().click();
    await h.checkTitle(page, "follow profile", `Leader ${short(LEADER)} – Sigmax`);
    await page.locator('[data-testid="signal-list"]').waitFor({ timeout: 60_000 });
    await both("leader");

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
    await both("amount");

    // 6. Review.
    await page.locator('[data-testid="follow-continue"]').click();
    await page.locator('[data-testid="follow-step-2"]').waitFor();
    const reviewed = (await page.locator('[data-testid="review-deposit"]').innerText()).trim();
    if (reviewed !== `${DEPOSIT} USDC`) h.fail(where, `review shows a deposit of "${reviewed}"`);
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
  await both("leader-e2e");

  const fresh = Keypair.random().publicKey();
  await page.goto(`${h.baseUrl}/leaders/${fresh}`, { waitUntil: "domcontentloaded" });
  await h.checkTitle(page, "follow new leader profile", `Leader ${short(fresh)} – Sigmax`);
  await page
    .locator('[data-testid="leader-new"]')
    .waitFor({ timeout: 60_000 })
    .catch(() => h.fail("follow new leader profile", 'no "New leader" state for an account without signals'));
  await both("leader-new");
}
