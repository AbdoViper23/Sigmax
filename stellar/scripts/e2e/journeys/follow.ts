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
 *
 * Also, for a newcomer from X: a visitor with no wallet on a phone is told which wallets work and
 * gets the wallet picker with every wallet's state (390 px); and a brand-new random Testnet account goes through "Get
 * test funds" on the amount step (Friendbot, then a USDC trustline signed through the bridge) until
 * the card explains where test USDC comes from. `E2E_FOLLOW_NEWCOMER=0` skips the newcomer part.
 */

import { Chain } from "@sigmax/stellar-client";
import { Keypair } from "@stellar/stellar-sdk";
import type { Page } from "playwright-core";

import { loadDeployment } from "../../lib.js";
import { installWalletBridge, openTab, type Harness, type Journey, type Width } from "../harness.js";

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

    // 3. The leader's profile (opened by a click far from the address: the whole card is the link).
    await clickCentre(page, row.locator("dl"));
    await h.checkTitle(page, "follow profile", `Leader ${short(LEADER)} – Sigmax`);
    await page.locator('[data-testid="tab-signals"]').waitFor({ timeout: 60_000 });
    await checkProfile(h, page, "follow profile");
    await both("leader");
    await checkProfileOnPhones(h, page);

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
    // The amount field's balance line exists once at either width.
    for (const width of [1280, 390] as const) {
      await page.setViewportSize({ width, height: HEIGHT[width] });
      if ((await page.locator("#deposit-balance").count()) > 1) h.fail(`follow ${width}px amount`, "the deposit form is mounted twice");
    }
    await page.setViewportSize({ width: 1280, height: HEIGHT[1280] });

    // 6. Review.
    await page.locator('[data-testid="follow-continue"]').click();
    await page.locator('[data-testid="follow-step-2"]').waitFor();
    const reviewed = (await page.locator('[data-testid="review-deposit"]').innerText()).trim();
    if (reviewed !== `${DEPOSIT} USDC`) h.fail(where, `review shows a deposit of "${reviewed}"`);
    if (!/Sigmax takes no fee today/.test(await page.locator('[data-testid="review-fees"]').innerText().catch(() => ""))) h.fail(where, "review does not state the fees");
    // Decision 8: how to leave a trade is said before signing (risk list).
    const reviewText = (await page.locator("main").innerText()).replace(/\s+/g, " ");
    if (!/To leave a trade, use Exit now on your vault page/.test(reviewText)) h.fail(where, "review does not say how to leave a trade (Exit now: withdraw, then sell from your wallet)");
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

    // 10. Newcomers: no wallet at all, then a brand-new account with nothing in it.
    await noWallet(h);
    if (process.env.E2E_FOLLOW_NEWCOMER !== "0") await newcomer(h, chain, usdc);
  },
};

/**
 * A visitor with no wallet extension, on a phone: the step panel says first which wallets work
 * (and, on a phone, which work there), and Connect opens the wallet picker listing every wallet
 * with its state: extensions not installed (with a link to get them), web wallets ready.
 */
async function noWallet(h: Harness) {
  const where = "follow no wallet 390px";
  const ctx = await h.context(390, { wallet: false });
  const page = await h.page(ctx, () => where);
  await page.goto(`${h.baseUrl}/leaders/${LEADER}/follow`, { waitUntil: "domcontentloaded" });
  await page.locator('[data-testid="follow-step-0"]').waitFor();
  if (!(await page.locator('[data-testid="follow-needs"]').count())) h.fail(where, 'no "What you need" note for a visitor without a wallet');
  await page.locator('[data-testid="follow-continue"]').click();
  await page.locator('[data-testid="wallet-needed"]').waitFor({ timeout: 10_000 }).catch(() => h.fail(where, "the connect panel does not say a Stellar wallet is needed"));
  const needed = (await page.locator('[data-testid="wallet-needed"]').innerText().catch(() => "")).replace(/\s+/g, " ");
  if (!/Varial/.test(needed) || !/LOBSTR/.test(needed) || !/Albedo/.test(needed)) h.fail(where, `the wallet line does not name the wallets: "${needed}"`);
  const phoneLine = (await page.locator('[data-testid="phone-wallet-line"]').innerText().catch(() => "")).replace(/\s+/g, " ");
  if (!/try Albedo or the xBull web wallet/.test(phoneLine) || !/extensions .* need a computer/.test(phoneLine)) h.fail(where, `the phone line reads "${phoneLine}"`);
  if (/Varial mobile app (works|is supported)/i.test(phoneLine)) h.fail(where, "the phone line claims Varial mobile support");
  if (!(await page.locator('[data-testid="copy-page-link"]').count())) h.fail(where, "no Copy link button to move to a computer");

  const connect = page.locator('[data-testid="follow-step-1"] [data-testid="wallet-connect"]');
  await connect.scrollIntoViewIfNeeded();
  await connect.click();
  const picker = page.locator('[data-testid="wallet-picker"]');
  await picker.waitFor({ timeout: 10_000 }).catch(() => h.fail(where, "Connect did not open the wallet picker"));
  // Every extension answers "not there" within its probe time (LOBSTR's is 2 s).
  await page
    .waitForFunction(() => document.querySelectorAll('[data-testid^="wallet-option-"][data-availability="checking"]').length === 0, undefined, { timeout: 10_000 })
    .catch(() => h.fail(where, "a wallet stayed on 'Checking…'"));
  const states = await page.$$eval('[data-testid^="wallet-option-"]', (els) => els.map((e) => `${e.getAttribute("data-testid")!.slice(14)}=${e.getAttribute("data-availability")}`));
  const want = ["varial=missing", "lobstr=missing", "hana=missing", "xbull=ready", "albedo=ready"];
  for (const w of want) if (!states.includes(w)) h.fail(where, `picker state ${w} missing (got ${states.join(", ")})`);
  if (states.some((s) => s.startsWith("walletconnect")) !== !!process.env.VITE_WALLETCONNECT_PROJECT_ID) h.fail(where, `WalletConnect listed: ${states.join(", ")}`);
  for (const id of ["varial", "lobstr", "hana"]) {
    if (!(await page.locator(`[data-testid="wallet-install-${id}"]`).count())) h.fail(where, `no install link for ${id}`);
  }
  if (!/browser extensions need a computer/.test(await page.locator('[data-testid="picker-notes"]').innerText())) h.fail(where, "the picker does not say extensions need a computer on a phone");
  await h.checkNoSideScroll(page, where);
  await h.checkA11y(page, `${where} picker`);
  await h.shot(page, "follow-390-wallet-picker", { fullPage: false });
  await page.keyboard.press("Escape");
  await picker.waitFor({ state: "detached", timeout: 5_000 }).catch(() => h.fail(where, "Escape did not close the picker"));
  await page.waitForTimeout(300);
  await h.checkNoSideScroll(page, where);
  await h.checkA11y(page, where);
  await h.shot(page, "follow-390-no-wallet", { fullPage: false });
  await h.shot(page, "follow-390-no-wallet-full");
  await ctx.close();
}

/**
 * A brand-new Testnet account (random keypair, never funded) on the amount step: "Get test funds"
 * funds it with Friendbot, adds the USDC trustline (signed through the test-wallet bridge), and
 * ends on where test USDC comes from, with the amount field saying what to do next.
 */
async function newcomer(h: Harness, chain: Chain, usdc: string) {
  let where = "follow newcomer";
  const kp = Keypair.random();
  console.log(`  newcomer account ${kp.publicKey()}`);
  const ctx = await h.browser.newContext({ viewport: { width: 1280, height: HEIGHT[1280] }, reducedMotion: "reduce", deviceScaleFactor: 1 });
  await installWalletBridge(ctx, kp);
  const page = await h.page(ctx, () => where);
  const shotBoth = async (name: string) => {
    for (const width of [1280, 390] as const) {
      where = `follow newcomer ${width}px ${name}`;
      await page.setViewportSize({ width, height: HEIGHT[width] });
      await page.locator('[data-testid="test-funds"]').scrollIntoViewIfNeeded();
      await page.waitForTimeout(150);
      if (width === 390) await h.checkNoSideScroll(page, where);
      await h.checkA11y(page, where);
      await h.shot(page, `follow-${width}-newcomer-${name}`);
    }
    await page.setViewportSize({ width: 1280, height: HEIGHT[1280] });
    where = "follow newcomer";
  };

  await page.goto(`${h.baseUrl}/leaders/${LEADER}/follow`, { waitUntil: "domcontentloaded" });
  await page.locator('[data-testid="wallet-account"]').waitFor({ timeout: 15_000 }).catch(() => h.fail(where, "the newcomer's test wallet did not connect"));
  await page.locator('[data-testid="follow-continue"]').click();
  await page.locator('[data-testid="follow-step-1"]').waitFor();
  const card = page.locator('[data-testid="test-funds"]');
  const stage = () => card.getAttribute("data-stage");
  const waitStage = async (want: string, timeout: number) => {
    await page.waitForFunction((w) => document.querySelector('[data-testid="test-funds"]')?.getAttribute("data-stage") === w, want, { timeout }).catch(() => undefined);
    return (await stage()) === want;
  };

  if (!(await waitStage("fund", 30_000))) {
    h.fail(where, `a new account shows test-funds stage "${await stage()}", expected "fund"`);
    await ctx.close();
    return;
  }
  const hint = await page.locator("#deposit-balance").innerText();
  if (!/Get test USDC with the steps above/.test(hint)) h.fail(where, `the amount hint does not point at the test-funds steps: "${hint}"`);
  await shotBoth("fund");

  // 1. Friendbot.
  await page.locator('[data-testid="test-funds-friendbot"]').click();
  if (!(await waitStage("trust", 60_000))) {
    h.fail(where, `after Friendbot the card shows "${await stage()}", expected "trust" (${await card.innerText().catch(() => "")})`);
    await ctx.close();
    return;
  }
  await shotBoth("trust");

  // 2. The trustline, signed through the bridge.
  await page.locator('[data-testid="test-funds-trust"]').click();
  if (!(await waitStage("get", 90_000))) {
    h.fail(where, `after adding USDC the card shows "${await stage()}", expected "get" (${await card.innerText().catch(() => "")})`);
    await ctx.close();
    return;
  }
  const text = await card.innerText();
  if (!text.includes("Test USDC comes from Circle's faucet (faucet.circle.com), on Stellar Testnet.")) h.fail(where, "the card does not say where test USDC comes from");
  if ((await page.locator('[data-testid="test-funds-faucet"]').getAttribute("href")) !== "https://faucet.circle.com") h.fail(where, "no link to Circle's faucet");
  await page.locator('[data-testid="test-funds-check"]').click();
  await page
    .locator('[data-testid="test-funds-status"]', { hasText: "No USDC in your wallet yet" })
    .waitFor({ timeout: 20_000 })
    .catch(() => h.fail(where, '"Check again" with no USDC does not say so'));
  const after = await page.locator("#deposit-balance").innerText();
  if (!/Get test USDC with the steps above, then enter an amount/.test(after)) h.fail(where, `the amount step does not explain the next step: "${after}"`);
  await shotBoth("get");

  // On-chain: the account exists and trusts USDC (a balance of 0, not "no trustline").
  const held = await chain.tokenBalance(usdc, kp.publicKey()).catch((e: unknown) => `error: ${e instanceof Error ? e.message : String(e)}`);
  if (held !== 0n) h.fail(where, `the new account's USDC balance reads ${String(held)}, expected 0 with a trustline`);
  await ctx.close();
}

/**
 * The e2e leader's profile, whatever it holds by now (the leader journey publishes with it), and a
 * fresh random account's, which is sure to have no signals: it must read as a new leader, not as
 * an error or a blank page.
 */
async function emptyProfile(h: Harness, page: Page, both: (name: string) => Promise<void>) {
  await page.goto(`${h.baseUrl}/leaders/${E2E_LEADER}`, { waitUntil: "domcontentloaded" });
  await h.checkTitle(page, "follow e2e leader profile", `Leader ${short(E2E_LEADER)} – Sigmax`);
  await page
    .locator('[data-testid="leader-new"], [data-testid="tab-signals"]')
    .first()
    .waitFor({ timeout: 60_000 })
    .catch(() => h.fail("follow e2e leader profile", "the profile shows neither signals nor the new-leader state"));
  if (await page.locator('[data-testid="tab-signals"]').count()) await checkProfile(h, page, "follow e2e leader profile");
  await both("leader-e2e");

  const fresh = Keypair.random().publicKey();
  await page.goto(`${h.baseUrl}/leaders/${fresh}`, { waitUntil: "domcontentloaded" });
  await h.checkTitle(page, "follow new leader profile", `Leader ${short(fresh)} – Sigmax`);
  await page
    .locator('[data-testid="leader-new"]')
    .waitFor({ timeout: 60_000 })
    .catch(() => h.fail("follow new leader profile", 'no "New leader" state for an account without signals'));
  if (!(await page.locator('[data-testid="leader-intro"]').count())) h.fail("follow new leader profile", "no visitor intro");
  await checkAddressHint(h, page, "follow new leader profile", fresh);
  await both("leader-new");
}

/**
 * Directory cards are one stretched link: a click on a far part of the card opens that leader (not another one,
 * as it would if the link's overlay escaped its card), and the copy button above it copies without
 * navigating.
 */
async function checkStretchedRows(h: Harness, page: Page) {
  const where = "follow leaders cards";
  const rows = page.locator('ul [data-testid^="leader-G"]');
  const n = Math.min(await rows.count(), 3);
  for (let i = 0; i < n; i++) {
    const r = rows.nth(i);
    const address = (await r.getAttribute("data-testid"))!.slice("leader-".length);
    await clickCentre(page, r.locator("dl"));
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

/**
 * The profile's must-haves, tab by tab: the visitor intro; Finished trades (the default tab) with
 * no open trade, the two notes and signal links that land on the Signals tab; Signals with honest
 * 0-copy rows, the count once (on the tab); What you trust; Costs. Ends back on Finished trades.
 */
async function checkProfile(h: Harness, page: Page, where: string) {
  if (!(await page.locator('[data-testid="leader-intro"]').count())) {
    // Hidden only when the connected wallet already copies this leader.
    console.log(`  ${where}: intro hidden (this wallet already copies the leader)`);
  }
  await checkAddressHint(h, page, where, new URL(page.url()).pathname.split("/")[2]!);
  // Decision 6: finished trades come first, as the default tab (left out of the URL).
  const order = await page.locator('[role="tablist"] [data-testid^="tab-"]').evaluateAll((els) => els.map((e) => e.getAttribute("data-testid")));
  if (order.join(",") !== "tab-trades,tab-signals,tab-trust,tab-costs") h.fail(where, `the tabs read ${order.join(", ")}`);
  if ((await page.locator('[data-testid="tab-trades"]').getAttribute("aria-selected")) !== "true") h.fail(where, "Finished trades is not the tab a profile opens on");
  if (new URL(page.url()).searchParams.has("tab")) h.fail(where, `the default tab is in the URL: ${page.url()}`);

  // Finished trades only: no open trade on the public profile, and the note says why a viewer could still find them.
  await page.locator('[data-testid="finished-trades"], [data-testid="trade-list"] h2').first().waitFor({ timeout: 30_000 }).catch(() => undefined);
  const heading = (await page.locator('[data-testid="finished-trades-heading"]').innerText().catch(() => "")).trim();
  // The tab's badge owns the count: the heading says none.
  if (heading && heading !== "Finished trades") h.fail(where, `finished trades heading reads "${heading}"`);
  const note = await page.locator('[data-testid="open-trades-note"]').innerText().catch(() => "");
  if (!/Open trades are not listed here\. Every copied swap is public on Stellar/.test(note)) h.fail(where, "the profile does not say open trades are left out");
  if (await page.locator('[data-testid="vault-position"][data-state="open"], [data-testid="leader-position"][data-state="open"]').count()) h.fail(where, "an open trade is shown on the public profile");
  if (await page.locator('[data-testid="trade-row"], [data-testid="trade-item"]').count()) h.fail(where, "the copied-trades list is still on the profile");
  const finishedTile = (await page.locator('[data-testid="finished-count"]').innerText().catch(() => "")).trim();
  const finishedN = /^\d[\d,]*\+?$/.test(finishedTile) ? Number(finishedTile.replace(/[,+]/g, "")) : null;
  if (finishedN === null) h.fail(where, `the Finished trades tab has no count ("${finishedTile}")`);
  const rows = (await page.locator('[data-testid="finished-row"]').count()) + (await page.locator('[data-testid="finished-item"]').count());
  if (finishedN !== null && finishedN > 0 && rows === 0) h.fail(where, `the Finished trades tab counts ${finishedTile} with no rows`);
  if (/average return:|ranked #\d|win rate/i.test(await page.locator("main").innerText())) h.fail(where, "the profile shows an average return, a ranking or a win rate");
  // The pool-fee note beside results stays visible.
  const resultsNote = await page.locator('[data-testid="results-note"]:visible').innerText().catch(() => "");
  if (!/after the pool's fees/.test(resultsNote)) h.fail(where, `the results note does not say results are after the pool's fees: "${resultsNote}"`);
  // Decision 9: each finished trade names its signals; the table shows on a desktop; a signal number opens it on the Signals tab.
  const finishedShown = (await page.locator('[data-testid="finished-row"]:visible, [data-testid="finished-item"]:visible').count()) > 0;
  if (finishedShown) {
    if ((page.viewportSize()?.width ?? 0) >= 1280 && (await page.locator('[data-testid="finished-row"]:visible').count()) === 0) h.fail(where, "the finished trades table does not show at 1280 px");
    if ((await page.locator('[data-testid="finished-signals"]:visible').count()) === 0) h.fail(where, "finished trades do not name their signals");
    if (finishedN === null) h.fail(where, "finished trades are listed with no count to check the chart against");
    else if (finishedN >= 2 && (await page.locator('[data-testid="result-chart"]').count()) === 0) h.fail(where, "no running-total chart beside two or more finished trades");
    const link = page.locator('[data-testid="finished-signals"]:visible [data-testid="signal-jump-link"]').first();
    if (await link.count()) {
      const seq = (await link.innerText()).trim();
      await link.click();
      await page.waitForFunction((id) => document.activeElement?.id === id, `signal-${seq}`, { timeout: 10_000 }).catch(() => h.fail(where, `the Signal ${seq} link does not bring its row into focus`));
      if ((await page.locator('[data-testid="tab-signals"]').getAttribute("aria-selected")) !== "true") h.fail(where, `the Signal ${seq} link does not open the Signals tab`);
      if ((await page.locator(`#signal-${seq}`).getAttribute("data-marked")) !== "true") h.fail(where, `the Signal ${seq} row is not marked after the jump`);
      await page.evaluate(() => window.scrollTo(0, 0));
    }
  }

  // Signals.
  await openTab(page, "signals");
  const list = await page.locator('[data-testid="signal-list"]').innerText();
  if (/not known|skips not/i.test(list)) h.fail(where, "a signal row still says 'not known'");
  // Decision 4: no public success rate anywhere on the profile.
  if (/went through|success rate|\d+%/i.test(list)) h.fail(where, "the signal list still shows a success rate");
  const signalsHeading = (await page.locator('[data-testid="signals-heading"]').innerText()).trim();
  // The tab's badge owns the count: the heading says whether the list is all of them.
  if (!/^(Latest signals|All signals)$/.test(signalsHeading)) h.fail(where, `signals heading reads "${signalsHeading}"`);
  const more = (await page.locator('[data-testid="signals-more"]:visible').innerText().catch(() => "")).trim();
  if (signalsHeading.startsWith("Latest") && /Show all/.test(more)) h.fail(where, `"${more}" on a partial signal list ("${signalsHeading}")`);
  const count = Number((await page.locator('[data-testid="signals-count"]').innerText()).replace(/,/g, "").trim());
  const listedRows = await page.locator('[data-testid="signal-row"]').count();
  if (!Number.isInteger(count)) h.fail(where, "the Signals tab has no count");
  else if (signalsHeading === "All signals" ? listedRows !== count : listedRows >= count) h.fail(where, `"${signalsHeading}" lists ${listedRows} while the Signals tab says ${count}`);
  const zero = page.locator('[data-testid="signal-row"][data-copies="0"]');
  if ((await zero.count()) > 0) {
    if (!(await page.locator('[data-testid="zero-copies-note"]').count())) h.fail(where, "0-copy signals without the footnote");
    // No empty bar track on a 0-copy row (a bar showing only skipped or failed vaults is fine).
    const bars = await zero.locator(".rounded-full.bg-muted:not(:has(> div))").count();
    if (bars) h.fail(where, `${bars} empty bar(s) on 0-copy signal rows`);
  }
  for (const label of ["Commitment", "Commit transaction"]) if (!list.includes(label)) h.fail(where, `signal rows lack "${label}"`);

  // What you trust. Decision 8: it says a follower can exit any trade themselves.
  await openTab(page, "trust");
  if (!/exit any trade yourself at any time: withdraw it from the vault and sell it from your own wallet \(two signatures\)/.test((await page.locator('[data-testid="trust-panel"]').innerText().catch(() => "")).replace(/\s+/g, " ")))
    h.fail(where, "the trust card does not say how to exit a trade");

  // Costs.
  await openTab(page, "costs");
  if (!/Sigmax takes no fee today/.test(await page.locator('[data-testid="fees"]').innerText().catch(() => ""))) h.fail(where, "the costs tab does not state the fees");

  await openTab(page, "trades");
}

/** The address check sits in a hint beside the header's address: it names X or Telegram and shows the full address. */
async function checkAddressHint(h: Harness, page: Page, where: string, address: string) {
  const hint = page.locator('[data-testid="leader-address"] [data-testid="hint"]');
  if (!(await hint.count())) return h.fail(where, "no address-check hint beside the header's address");
  await hint.click();
  const content = page.locator('[data-slot="popover-content"]');
  await content.waitFor({ timeout: 5_000 }).catch(() => undefined);
  const text = await content.innerText().catch(() => "");
  const full = ((await content.locator('[data-testid="leader-full-address"]').textContent().catch(() => "")) ?? "").replace(/\s+/g, "");
  if (!/links this exact address from their own X or Telegram/.test(text)) h.fail(where, "the address hint does not tell visitors to check the address");
  if (full !== address) h.fail(where, `the address hint shows "${full}", not the full address`);
  await page.keyboard.press("Escape");
}

/** On a phone: Copy this leader in the dock (once), the stats above the tabs, at most 3 signal rows before "Show all". */
async function checkProfileOnPhones(h: Harness, page: Page) {
  const where = "follow profile 390px";
  await page.setViewportSize({ width: 390, height: HEIGHT[390] });
  await page.locator('[data-testid="bottom-dock"] [data-testid="copy-leader"]').waitFor({ timeout: 10_000 }).catch(() => h.fail(where, "Copy this leader is not in the dock"));
  if ((await page.locator('[data-testid="copy-leader"]').count()) !== 1) h.fail(where, `${await page.locator('[data-testid="copy-leader"]').count()} Copy this leader buttons in the DOM`);
  const stats = await page.locator('[data-testid="leader-stats"]').boundingBox();
  const tabs = await page.locator('[role="tablist"]').boundingBox();
  if (!stats || !tabs || stats.y > tabs.y) h.fail(where, "the stats are not above the tabs on phones");
  await h.checkNoSideScroll(page, where);
  await openTab(page, "signals");
  const shownSignals = await page.locator('[data-testid="signal-row"]:visible').count();
  if (shownSignals > 3) h.fail(where, `${shownSignals} signal rows shown before "Show all" (expected at most 3)`);
  await openTab(page, "trades");
  await page.setViewportSize({ width: 1280, height: HEIGHT[1280] });
}
