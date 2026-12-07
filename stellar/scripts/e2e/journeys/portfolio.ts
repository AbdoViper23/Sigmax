/**
 * The follower's home and vault management, live on Testnet, signed by the test wallet bridge
 * (`E2E_WALLET_SECRET`, a funded Testnet account with USDC and some XLM; skipped without it).
 * `E2E_VAULT` picks the vault to use when the wallet owns it.
 *
 * Setup (Node, through the client, not the UI): find a vault the wallet owns on-chain, or create one
 * that follows the e2e leader and deposit 20 USDC; then clear leftovers of an earlier run (pause,
 * pending owner). Then, in the UI: portfolio -> vault -> deposit 5 USDC (net deposited follows) ->
 * pause -> resume -> edit limits (max per trade) -> renew (old and new end shown, new end = chain) ->
 * withdraw 5 USDC -> propose a new owner (confirmation dialog: full address and scam warning;
 * cancelled once with nothing sent, then confirmed) -> cancel the proposal -> Exit now: 5 XLM are
 * deposited in Node (no enclave runs, so no trade can buy any), shown first beside a mocked open
 * position (`page.route`; the portfolio's "Your open trades" row, its link to the vault, and the card's figures), then withdrawn
 * and sold through the UI with "Also pause copying" (pause first, then two signatures); the vault's
 * XLM must be 0 and the wallet's USDC must grow by at least the minimum shown. The exit is then
 * posted to the relay (`POST /vaults/:vault/exits`); the deposited XLM is no copied trade, so the
 * relay refuses it, and the page must say so honestly. The accepted path runs once more for real
 * on 2 XLM with the relay's answer and History mocked: "Exited: sold from your wallet". Open
 * trades are the owner's (round 3): the portfolio and the vault page start locked and the owner
 * unlocks them with one real session signature. Then the same vault as a guest: one callout, a
 * read-only summary, no controls, no open trades. Each write is asserted on-chain through
 * the client, and each step is screenshot at 1280 and 390.
 */

import {
  Chain,
  keypairSigner,
  policyToScVal,
  type AssetConfig,
  type Policy,
} from "@sigmax/stellar-client";
import { Address, nativeToScVal, scValToNative } from "@stellar/stellar-sdk";
import type { Page } from "playwright-core";

import { loadDeployment } from "../../lib.js";
import { expandSection, type Journey } from "../harness.js";

/** The e2e leader the setup vault follows. */
const E2E_LEADER = "GAWDI7743MHYYHXL3NXTQWQ76WZJOLQZXPC7DU4MORMRZT6TMK75JV4P";
/** Accounts to propose as the new owner (the first that is not the test wallet): `follower`, then `follower2`. */
const PROPOSAL_CANDIDATES = ["GARF2DXKJUZCGWJ4PFHV6MSS2VOMMUIHPONN3AEIXU2B2KHJFL7TRALE", "GDZXIGLZRIHW5OEHHLYKKLLJ6XRFIHRMNSKEOFRUSWMBERXQRCFJYZYT"];

const UNIT = 10_000_000n;
const DAY = 86_400;
const TX_TIMEOUT = 150_000;

const short = (s: string) => `${s.slice(0, 4)}…${s.slice(-4)}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const portfolioJourney: Journey = {
  name: "portfolio",
  description: "follower portfolio and vault management (deposit, pause, resume, limits, renew, withdraw, handover), live Testnet",
  async run(h) {
    if (!process.env.E2E_WALLET_SECRET) {
      console.log("  skipped: needs E2E_WALLET_SECRET (a funded Testnet account with USDC)");
      return;
    }
    const deployment = loadDeployment();
    const chain = new Chain(deployment);
    const me = h.wallet.publicKey();
    const signer = keypairSigner(h.wallet);
    const usdc = deployment.assets.USDC!.token;
    const other = PROPOSAL_CANDIDATES.find((a) => a !== me)!;

    // -- setup, in Node --------------------------------------------------------------------------
    // E2E_VAULT picks the vault when the wallet owns it (for example follower2's); else the newest owned, else a new one.
    const pinned = process.env.E2E_VAULT;
    const pinnedOwned = pinned ? await chain.read(pinned, "owner").then((o) => scValToNative(o) === me, () => false) : false;
    const vault = (pinnedOwned ? pinned! : null) ?? (await ownedVault(chain, me)) ?? (await createVault(chain, me, signer, deployment));
    console.log(`  vault ${vault} (owner ${short(me)})`);
    if (scValToNative(await chain.read(vault, "paused"))) await chain.invoke(me, signer, vault, "unpause");
    if (await chain.pendingOwner(vault)) await chain.cancelOwner(me, signer, vault);
    const policy0 = await chain.vaultPolicy(vault);
    const nowS = Math.floor(Date.now() / 1000);
    if (policy0.expiresAt <= BigInt(nowS + 8 * DAY) || policy0.expiresAt >= BigInt(nowS + 29 * DAY)) {
      // Expired, ending, or renewed by an earlier run: give it 20 days so "Renew" (30 days) is a
      // strict extension and enabled.
      await chain.setPolicy(me, signer, vault, { ...policy0, expiresAt: BigInt(Math.floor(Date.now() / 1000) + 20 * DAY) });
    }

    const ctx = await h.context(1280, { wallet: true });
    let where = "portfolio 1280px";
    const page = await h.page(ctx, () => where);
    const step = async (name: string) => {
      where = `portfolio 1280px ${name}`;
      // Screenshots and contrast checks show the page at rest, from its top, not a hovered button.
      await page.mouse.move(0, 0);
      await page.evaluate(() => window.scrollTo(0, 0));
      await h.checkA11y(page, where);
      await h.shot(page, `portfolio-1280-${name}`);
      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForTimeout(300);
      where = `portfolio 390px ${name}`;
      await h.checkNoSideScroll(page, where);
      await h.checkA11y(page, where);
      await h.shot(page, `portfolio-390-${name}`);
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.waitForTimeout(200);
    };
    const expect = (ok: boolean, what: string) => {
      if (!ok) h.fail(where, what);
    };

    try {
      // 1. The portfolio lists the vault (the relay picks up a new vault within a poll or two).
      where = "portfolio 1280px list";
      await page.goto(`${h.baseUrl}/portfolio`, { waitUntil: "domcontentloaded" });
      await h.checkTitle(page, where, "Portfolio – Sigmax");
      const row = page.locator(`[data-testid="vault-row"][data-vault="${vault}"]`);
      const listed = () => row.waitFor({ timeout: 25_000 }).then(
        () => true,
        () => false,
      );
      if (!(await listed())) {
        await page.reload({ waitUntil: "domcontentloaded" });
        if (!(await listed())) {
          // The relay has not indexed it yet: read every vault's owner on-chain instead.
          await page.locator('[data-testid="missing-vault-toggle"]').click();
          await page.locator('[data-testid="scan-vaults"]').click();
          await row.waitFor({ timeout: 120_000 });
        }
      }
      // Wait for the row's figures (value and status) to settle.
      await page.waitForFunction(() => document.querySelectorAll('[data-testid="vault-row"] [data-slot="skeleton"]').length === 0, undefined, { timeout: 60_000 }).catch(() => undefined);
      await page.locator('[data-testid="portfolio-summary"]').waitFor();
      // Net deposited reads in the asset deposited ("20.00 USDC"), a dollar figure second if at all.
      const rowNet = row.locator('[data-testid="row-net-deposited"] dd');
      if (await rowNet.count()) {
        const t = (await rowNet.innerText()).replace(/\s+/g, " ").trim();
        expect(/^-?[\d,]+\.\d+ USDC/.test(t), `the row's net deposited reads "${t}", not an amount in USDC first`);
      }
      // Open trades come first, in one section, private until the owner unlocks them.
      const openSection = page.locator('[data-testid="portfolio-open-trades"]');
      expect((await openSection.count()) === 1, "the portfolio has no \"Your open trades\" section");
      const box = { open: await openSection.boundingBox(), vaults: await page.locator('[data-testid="vault-list"]').boundingBox() };
      expect(!!box.open && !!box.vaults && box.open.y < box.vaults.y, "\"Your open trades\" is not above the vaults");
      expect((await page.locator('[data-testid="portfolio-private-off"]').count()) === 1, "the portfolio does not offer to show the owner's open trades");
      // One home for open trades: the vault rows no longer count them.
      expect((await page.locator('[data-testid="row-open-figure"], [data-testid="row-open-trades"]').count()) === 0, "a vault row still counts its open trades");
      await step("list");

      // 2. The vault page: verified, balances read.
      await row.locator('[data-testid="open-vault"]').click();
      where = "portfolio 1280px vault";
      await page.locator("main h1", { hasText: "Vault" }).waitFor();
      await h.checkTitle(page, where, `Vault ${short(vault)} – Sigmax`);
      await page.locator('[data-testid="verified-badge"]').waitFor({ timeout: 60_000 }).catch(() => h.fail(where, "the vault did not show as verified"));
      // The results sentence sits in the hint beside Total value.
      await page.locator('#balances [data-testid="total-value-hint"] [data-testid="hint"]').click();
      await page
        .locator('[data-testid="results-note"]')
        .waitFor({ state: "visible", timeout: 10_000 })
        .catch(() => h.fail(where, "the results sentence is missing from the Total value hint"));
      await page.keyboard.press("Escape");
      expect((await page.locator('[data-testid="getting-back"]').count()) === 1, "the getting-back explanation is missing");
      const endsAt = await page.locator('[data-testid="copying-ends"]').getAttribute("datetime");
      const p0 = await chain.vaultPolicy(vault);
      expect(endsAt === new Date(Number(p0.expiresAt) * 1000).toISOString(), `the copying card shows ${endsAt}, the chain ${p0.expiresAt}`);
      expect(/[A-Z]{2,5}([+-]\d{1,2}(:\d\d)?)?$/.test((await page.locator('[data-testid="copying-ends"]').innerText()).trim()), "the end date names no time zone");
      // Net deposited: shown when the relay serves /vaults/:vault/summary (wait for it to settle).
      const net = page.locator('[data-testid="net-deposited"]');
      await page.waitForFunction(() => !document.querySelector('[data-testid="net-deposited"] [data-slot="skeleton"]'), undefined, { timeout: 30_000 }).catch(() => undefined);
      const hasNet = (await net.count()) > 0;
      console.log(`  net deposited: ${hasNet ? (await net.innerText()).replace(/\s+/g, " ") : "not served by this relay"}`);
      if (hasNet) {
        const figure = ((await page.locator('[data-testid="net-figure"]').textContent()) ?? "").trim();
        expect(/USDC/.test(figure) && !figure.startsWith("$"), `the vault's net deposited reads "${figure}", not an amount in USDC`);
      }
      // Open trades and History have answered (cards, a table or their empty states).
      await page.locator("#open-trades").waitFor();
      await page.locator("#history").waitFor();
      await page
        .waitForFunction(() => !document.querySelector('#open-trades [role="status"] [data-slot="skeleton"], #history [role="status"] [data-slot="skeleton"]'), undefined, { timeout: 30_000 })
        .catch(() => h.fail(where, "open trades or history did not load"));
      expect((await page.locator('#activity [data-testid="activity-table"]').count()) === 0, "the copied-trades list is still shown beside the positions");
      // The owner, locked: one signature shows the open trades.
      await page.locator('#open-trades [data-testid="open-trades-locked"]').waitFor({ timeout: 10_000 }).catch(() => h.fail(where, "the owner is not offered the unlock"));
      await step("vault-locked");
      const signedBefore = h.signedMessages.length;
      await page.locator('#open-trades [data-testid="unlock-open-trades"]').click();
      await page.locator('#open-trades [data-testid="open-trades-locked"]').waitFor({ state: "detached", timeout: 30_000 }).catch(() => h.fail(where, "the open trades did not unlock"));
      const signed = h.signedMessages.slice(signedBefore);
      expect(signed.length === 1 && /^Sigmax (leader )?session$/.test(signed[0] ?? ""), `the unlock signed ${JSON.stringify(signed)}, not one session challenge`);
      await page.locator('#open-trades [data-testid="vault-position"], #open-trades [data-testid="held-asset"], #open-trades [data-slot="empty"]').first().waitFor({ timeout: 30_000 }).catch(() => h.fail(where, "the unlocked open trades did not load"));
      await page.waitForFunction(() => !document.querySelector('#open-trades [role="status"] [data-slot="skeleton"]'), undefined, { timeout: 30_000 }).catch(() => undefined);
      await step("vault");
      // One Funds card at any width: the rail's from 1024 px, the sheet's (Deposit, Withdraw in the dock) on phones.
      expect((await page.locator("#funds").count()) === 1 && (await page.locator('[data-testid="deposit-open"]').count()) === 0, "at 1280 px the Funds card is not the rail's one card");
      expect((await page.locator("#deposit-balance").count()) <= 1, "at 1280 px the Funds form is mounted twice");
      await page.setViewportSize({ width: 390, height: 844 });
      where = "portfolio 390px funds sheet";
      await page.locator('[data-testid="deposit-open"]').waitFor({ timeout: 10_000 });
      expect((await page.locator("#funds").count()) === 0, "at 390 px a Funds card is mounted before Deposit is pressed");
      for (const t of ["deposit", "withdraw"] as const) {
        await page.locator(`[data-testid="${t}-open"]`).click();
        await page.locator(`[data-testid="${t}-form"]`).waitFor({ timeout: 10_000 });
        expect((await page.locator("#funds").count()) === 1, `at 390 px ${t} does not open one Funds card`);
        expect((await page.locator("#deposit-balance").count()) <= 1, "at 390 px the Funds form is mounted twice");
        if (t === "deposit") {
          await h.checkA11y(page, where);
          await h.shot(page, "portfolio-390-funds-sheet", { fullPage: false });
        }
        await page.keyboard.press("Escape");
        await page.locator("#funds").waitFor({ state: "detached", timeout: 10_000 }).catch(() => h.fail(where, "the Funds sheet did not close"));
      }
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.locator('[data-testid="deposit-form"]').waitFor({ timeout: 10_000 });
      where = "portfolio 1280px vault";

      // "Signals not copied", the owner's alone: the relay's outcomes (stubbed, this relay ran none for the vault) in words.
      where = "portfolio 1280px not copied";
      const outcomesRe = new RegExp(`/vaults/${vault}/outcomes$`);
      let outcomesAuth = "";
      await page.route(outcomesRe, (route) => {
        outcomesAuth = route.request().headers().authorization ?? "";
        return route.fulfill({ status: 200, json: STUB_OUTCOMES() });
      });
      await page.reload({ waitUntil: "domcontentloaded" });
      const missed = page.locator('[data-testid="activity-missed"]');
      await expandSection(page, "not-copied").catch(() => h.fail(where, '"Signals not copied" did not unfold'));
      await missed.waitFor({ timeout: 30_000 }).catch(() => h.fail(where, "the skipped and failed signals are not listed for the owner"));
      const missedText = (await missed.locator('[data-testid="missed-outcome"]').allInnerTexts()).map((r) => r.replace(/\s+/g, " ")).join(" | ");
      expect(/^Bearer \S+/.test(outcomesAuth), "the outcomes were asked for without the owner's session");
      expect(missedText.includes("Signal 28 skipped: this vault had reached its buys per 24 hours."), `no buys-per-24-hours wording: ${missedText}`);
      expect(missedText.includes("Signal 29 failed: the copy did not go through. Nothing left your vault."), `no reassurance on the failure: ${missedText}`);
      expect(!/trades per 24 hours/.test(missedText), "the old trades-per-24-hours wording is back");
      await missed.scrollIntoViewIfNeeded();
      await h.checkA11y(page, where);
      await h.shot(page, "portfolio-1280-not-copied", { fullPage: false });
      await page.unroute(outcomesRe);
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.locator('[data-testid="deposit-form"]').waitFor({ timeout: 60_000 });

      // 3. Deposit 5 USDC.
      where = "portfolio 1280px deposit";
      const before = await chain.tokenBalance(usdc, vault);
      const netFigure = page.locator('[data-testid="net-figure"]');
      const netUsdc = hasNet ? await netFigure.textContent() : null;
      await page.locator('[data-testid="deposit-form"] input[name="deposit-amount"]').fill("5");
      await page.locator('[data-testid="deposit-submit"]').click();
      await waitTx(page, "deposit");
      const afterDeposit = await chain.tokenBalance(usdc, vault);
      expect(afterDeposit === before + 5n * UNIT, `vault USDC ${afterDeposit}, expected ${before + 5n * UNIT}`);
      await page.locator('[data-testid="balance-USDC"]', { hasText: fmt(afterDeposit) }).waitFor({ timeout: 30_000 }).catch(() => h.fail(where, "the page did not show the new balance"));
      if (hasNet) {
        // The relay trails the chain: the figure moves within a few polls.
        await waitNet(page, "changed", netUsdc).catch(() => h.fail(where, "net deposited did not change after the deposit"));
      }
      await step("deposited");

      // 4. Pause, 5. resume.
      where = "portfolio 1280px pause";
      await page.locator('[data-testid="pause-toggle"]').click();
      await waitTx(page, "pause");
      expect(scValToNative(await chain.read(vault, "paused")) === true, "the vault is not paused on-chain");
      await page.locator('[data-testid="pause-toggle"]', { hasText: "Resume" }).waitFor({ timeout: 30_000 });
      await step("paused");

      where = "portfolio 1280px resume";
      await page.locator('[data-testid="pause-toggle"]').click();
      await waitTx(page, "resume");
      expect(scValToNative(await chain.read(vault, "paused")) === false, "the vault is still paused on-chain");
      await page.locator('[data-testid="pause-toggle"]', { hasText: "Pause" }).waitFor({ timeout: 30_000 });
      await step("resumed");

      // 6. Edit limits: change the largest entry in dollars (alternates between runs).
      where = "portfolio 1280px limits";
      const p6 = await chain.vaultPolicy(vault);
      const nextUsd = p6.maxTradeUsd === 40n * UNIT ? 45n : 40n;
      await page.locator('[data-testid="edit-limits"]').click();
      const field = page.locator('[data-testid="limits-form"] input[name="maxTradeUsd"]');
      await field.fill(String(nextUsd));
      await step("limits-editing");
      await page.locator('[data-testid="save-limits"]').click();
      await waitTx(page, "limits");
      const p7 = await chain.vaultPolicy(vault);
      expect(p7.maxTradeUsd === nextUsd * UNIT, `maxTradeUsd is ${p7.maxTradeUsd}, expected ${nextUsd * UNIT}`);
      expect(p7.expiresAt === p6.expiresAt && p7.maxDailyUsd === p6.maxDailyUsd, "saving the limits changed other fields");
      await page.locator('[data-testid="limit-max-trade"]', { hasText: `$${nextUsd}.00` }).waitFor({ timeout: 30_000 }).catch(() => h.fail(where, "the page did not show the new limit"));
      await step("limits-saved");

      // 7. Renew: the end date moves strictly later.
      where = "portfolio 1280px renew";
      await page.locator('[data-testid="renew"]').click();
      await waitTx(page, "renew");
      const p8 = await chain.vaultPolicy(vault);
      expect(p8.expiresAt > p7.expiresAt, `expiresAt did not move later (${p7.expiresAt} -> ${p8.expiresAt})`);
      const iso = (s: bigint) => new Date(Number(s) * 1000).toISOString();
      const receipt = page.locator('[data-testid="renew-receipt"]');
      await receipt.waitFor().catch(() => h.fail(where, "no old and new end dates after renewing"));
      expect((await page.locator('[data-testid="renew-new-end"]').getAttribute("datetime")) === iso(p8.expiresAt), "the receipt's new end is not the chain's");
      expect((await receipt.locator("time").first().getAttribute("datetime")) === iso(p7.expiresAt), "the receipt's old end is not the chain's");
      await page
        .locator(`[data-testid="copying-ends"][datetime="${iso(p8.expiresAt)}"]`)
        .waitFor({ timeout: 30_000 })
        .catch(() => h.fail(where, "the copying card does not show the new end"));
      await step("renewed");

      // 8. Withdraw 5 USDC.
      where = "portfolio 1280px withdraw";
      await page.getByRole("tab", { name: "Withdraw" }).click();
      await page.locator('[data-testid="withdraw-form"] input[name="withdraw-amount"]').fill("5");
      await page.locator('[data-testid="withdraw-submit"]').click();
      await waitTx(page, "withdraw");
      const afterWithdraw = await chain.tokenBalance(usdc, vault);
      expect(afterWithdraw === afterDeposit - 5n * UNIT, `vault USDC ${afterWithdraw}, expected ${afterDeposit - 5n * UNIT}`);
      if (hasNet) {
        // Back to where it was before the deposit, and never shown stale beside the new balance.
        await waitNet(page, "same", netUsdc).catch(() => h.fail(where, "net deposited did not return after the withdrawal"));
      }
      await step("withdrawn");

      // 9. Propose a new owner behind the confirmation dialog, 10. cancel the proposal.
      where = "portfolio 1280px propose";
      await expandSection(page, "ownership");
      await page.locator('[data-testid="transfer-toggle"]').click();
      await page.locator('[data-testid="propose-form"] input[name="new-owner"]').fill(other);
      await page.locator('[data-testid="propose-submit"]').click();
      const dialog = page.locator('[data-testid="propose-dialog"]');
      await dialog.waitFor({ timeout: 10_000 });
      expect(((await page.locator('[data-testid="propose-dialog-address"]').textContent()) ?? "").trim() === other, "the dialog does not repeat the full address");
      expect((await dialog.getByText("Sigmax will never ask you to change owner").count()) > 0, "the dialog has no scam warning");
      expect((await page.locator('[data-testid="tx-status"][data-action="propose"]').count()) === 0, "a proposal started before confirming");
      await step("propose-dialog");
      // Backing out sends nothing.
      await page.locator('[data-testid="propose-dialog-cancel"]').click();
      await dialog.waitFor({ state: "hidden" });
      await sleep(1_500);
      expect((await page.locator('[data-testid="tx-status"][data-action="propose"]').count()) === 0, "cancelling the dialog started a transaction");
      expect((await chain.pendingOwner(vault)) === null, "cancelling the dialog proposed an owner on-chain");
      // Keyboard: Enter in the field opens the dialog, Escape closes it, nothing is sent.
      await page.locator('[data-testid="propose-form"] input[name="new-owner"]').press("Enter");
      await dialog.waitFor();
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      expect((await chain.pendingOwner(vault)) === null, "escaping the dialog proposed an owner on-chain");
      // Confirm for real.
      await page.locator('[data-testid="propose-submit"]').click();
      await dialog.waitFor();
      await page.locator('[data-testid="propose-confirm"]').click();
      await waitTx(page, "propose");
      expect((await chain.pendingOwner(vault)) === other, "the proposed owner on-chain is not the one entered");
      await page.locator('[data-testid="cancel-handover"]').waitFor({ timeout: 30_000 });
      await step("proposed");

      where = "portfolio 1280px cancel";
      await page.locator('[data-testid="cancel-handover"]').click();
      await waitTx(page, "cancel");
      expect((await chain.pendingOwner(vault)) === null, "a proposed owner is still pending on-chain");
      expect((scValToNative(await chain.read(vault, "owner")) as string) === me, "the owner changed");
      await page.locator('[data-testid="pending-owner"]', { hasText: "None" }).waitFor({ timeout: 30_000 }).catch(() => h.fail(where, "the page still shows a pending owner"));
      await step("cancelled");

      // 11. Exit now, for real: a holding made in Node (a vault deposit of XLM, since no enclave runs
      // here), first shown beside a mocked open position (card visuals), then withdrawn and sold
      // through the UI. On-chain: the vault's XLM is 0 and the wallet got at least the minimum shown.
      await exitNow(h, page, chain, signer, vault, step, (w) => (where = w));

      // 12. The same vault as a guest: one callout, a read-only summary, no controls.
      const guestCtx = await h.context(1280, { wallet: false });
      try {
        let gwhere = "portfolio 1280px guest vault";
        const guest = await h.page(guestCtx, () => gwhere);
        await guest.goto(`${h.baseUrl}/portfolio/${vault}`, { waitUntil: "domcontentloaded" });
        await guest.locator('[data-testid="read-only-summary"]').waitFor({ timeout: 60_000 });
        await guest.locator('[data-testid="verified-badge"]').waitFor({ timeout: 60_000 }).catch(() => h.fail(gwhere, "the vault did not show as verified"));
        const gexpect = (ok: boolean, what: string) => ok || h.fail(gwhere, what);
        gexpect((await guest.locator('[data-testid="guest-callout"]').count()) === 1, "no guest callout");
        gexpect((await guest.locator('main [data-slot="alert"]').count()) === 1, `expected one callout, saw ${await guest.locator('main [data-slot="alert"]').count()}`);
        for (const id of ["deposit-form", "withdraw-form", "pause-toggle", "renew", "edit-limits", "propose-form", "transfer-toggle", "delegation-ending"]) {
          gexpect((await guest.locator(`[data-testid="${id}"]`).count()) === 0, `a guest sees ${id}`);
        }
        gexpect((await guest.getByText("Connect the owner's wallet").count()) <= 1, "the owner note repeats");
        gexpect((await guest.locator('[data-testid="usage-buys"] [role="meter"]').count()) === 1, "Limits has no buys meter");
        await guest.mouse.move(0, 0);
        await h.checkA11y(guest, gwhere);
        await h.shot(guest, "portfolio-1280-guest-vault");
        await guest.setViewportSize({ width: 390, height: 844 });
        await guest.waitForTimeout(300);
        gwhere = "portfolio 390px guest vault";
        gexpect((await guest.locator('[data-testid="deposit-open"], [data-testid="withdraw-open"], #funds').count()) === 0, "a guest sees the Funds buttons or card");
        await h.checkNoSideScroll(guest, gwhere);
        await h.checkA11y(guest, gwhere);
        await h.shot(guest, "portfolio-390-guest-vault");
      } finally {
        await guestCtx.close();
      }
    } finally {
      // Leave the vault as found: not paused, no pending owner.
      if (scValToNative(await chain.read(vault, "paused"))) await chain.invoke(me, signer, vault, "unpause").catch(() => undefined);
      if (await chain.pendingOwner(vault).catch(() => null)) await chain.cancelOwner(me, signer, vault).catch(() => undefined);
      await ctx.close();
    }
  },
};

const XLM_DEPOSIT = 5n * UNIT;

/** An open XLM position as the relay serves it (`GET /vaults/:vault/positions?state=open`), for the card's visuals. */
function mockOpenPosition(vault: string, deployment: ReturnType<typeof loadDeployment>, held: bigint) {
  const at = (minsAgo: number) => new Date(Date.now() - minsAgo * 60_000).toISOString().replace(/\.\d+Z$/, "Z");
  return {
    vault,
    state: "open",
    positions: [
      {
        id: "e2e-mock-open-xlm",
        vault,
        leader: E2E_LEADER,
        asset: deployment.assets.XLM!.token,
        fundingAsset: deployment.assets.USDC!.token,
        assetDecimals: 7,
        fundingDecimals: 7,
        state: "open",
        openedAt: at(95),
        complete: true,
        priced: true,
        entries: [
          { signalSeq: 41, tx: "a1".repeat(32), at: at(95), spent: "3540000", bought: "30000000", exact: true },
          { signalSeq: 43, tx: "b2".repeat(32), at: at(40), spent: "2352000", bought: "20000000", exact: true },
        ],
        exits: [],
        deposited: "0",
        withdrawn: "0",
        spent: "5892000",
        bought: String(held),
        sold: "0",
        received: "0",
        avgEntryPrice: "0.1178400",
        avgExitPrice: null,
        holding: String(held),
        currentPrice: "0.1201000",
        currentValue: "6005000",
        resultPct: "1.92",
      },
    ],
  };
}

/** The relay's per-vault outcomes, as `GET /vaults/:vault/outcomes` serves them to the owner. */
function STUB_OUTCOMES() {
  const hoursAgo = (n: number) => new Date(Date.now() - n * 3_600_000).toISOString();
  return [
    { signal: "a".repeat(64), signalSeq: 31, status: "copied", reason: null, at: hoursAgo(1) },
    { signal: "b".repeat(64), signalSeq: 30, status: "skipped", reason: "price_band", at: hoursAgo(2) },
    { signal: "c".repeat(64), signalSeq: 29, status: "failed", reason: "other", at: hoursAgo(3) },
    { signal: "d".repeat(64), signalSeq: 28, status: "skipped", reason: "limit_buys_per_day", at: hoursAgo(4) },
  ];
}

/** A closed XLM position ended by the owner's Exit now, as the relay serves it once it has recorded the exit. */
function mockOwnerExitPosition(vault: string, deployment: ReturnType<typeof loadDeployment>, exit: { withdrawTx: string; saleTx: string }, sold: bigint, received: bigint) {
  const at = (minsAgo: number) => new Date(Date.now() - minsAgo * 60_000).toISOString().replace(/\.\d+Z$/, "Z");
  return {
    id: "e2e-mock-owner-exit",
    vault,
    leader: E2E_LEADER,
    asset: deployment.assets.XLM!.token,
    fundingAsset: deployment.assets.USDC!.token,
    assetDecimals: 7,
    fundingDecimals: 7,
    state: "closed",
    closedBy: "owner_exit",
    openedAt: at(30),
    closedAt: at(0),
    complete: true,
    priced: true,
    poolFeeBps: 100,
    entries: [{ signalSeq: 44, tx: "c3".repeat(32), at: at(30), spent: String((sold * 1200n) / 10_000n), bought: String(sold), exact: true }],
    exits: [{ signalSeq: null, via: "wallet", tx: exit.saleTx, withdrawTx: exit.withdrawTx, at: at(0), sold: String(sold), received: String(received), exact: true }],
    deposited: "0",
    withdrawn: String(sold),
    spent: String((sold * 1200n) / 10_000n),
    bought: String(sold),
    sold: String(sold),
    received: String(received),
    avgEntryPrice: "0.1200000",
    avgExitPrice: ((Number(received) / Number(sold)).toFixed(7)),
    holding: "0",
    currentPrice: null,
    currentValue: null,
    resultPct: (((Number(received) / Number(sold)) / 0.12 - 1) * 100).toFixed(2),
  };
}

/**
 * In the open exit dialog: wait for the pool's quote and the minimum, then check the dialog's own
 * choice (round 4, decision 1): the slippage it preselected is the smallest one whose minimum the
 * quote meets, and it says why. Returns the minimum shown.
 */
async function readyToSell(page: Page, fail: (what: string) => void): Promise<bigint> {
  const minLine = page.locator('[data-testid="exit-min-out"]');
  await page.waitForFunction(() => !!document.querySelector('[data-testid="exit-min-out"]')?.getAttribute("data-min-out"), undefined, { timeout: 30_000 });
  await page.locator('[data-testid="exit-quote"]').waitFor({ timeout: 30_000 });
  const min = BigInt((await minLine.getAttribute("data-min-out")) || "0");
  const quote = BigInt((await page.locator('[data-testid="exit-quote"]').getAttribute("data-quote")) || "0");
  const pressed = await page.locator('[data-testid^="exit-slippage-"][aria-pressed="true"], [data-testid^="exit-slippage-"][data-pressed]').first().getAttribute("data-testid").catch(() => null);
  const bps = Number((pressed ?? "").replace("exit-slippage-", ""));
  const why = ((await page.locator('[data-testid="exit-slippage-why"]').innerText().catch(() => "")) ?? "").replace(/\s+/g, " ");
  console.log(`  exit: pool quote ${quote}, minimum ${min} at ${bps / 100}% preselected: "${why}"`);
  if (await page.locator('[data-testid="exit-none-clears"]').count()) throw new Error("the pool quotes under the minimum even at 5% slippage; not selling");
  if (quote < min) fail(`the preselected ${bps / 100}% asks ${min}, more than the pool's quote ${quote}`);
  if (await page.locator('[data-testid="exit-quote-short"]').count()) fail("the dialog opens on 'The pool pays less than your minimum'");
  if (!/The pool pays about (.* )?the Reflector price right now/.test(why)) fail(`the dialog does not say why it chose ${bps / 100}%: "${why}"`);
  // The next smaller option would not clear: min(b) = fair * (1 - (fee + b) / 10000), fee 1%.
  const smaller = [50, 100, 200, 300, 500].filter((b) => b < bps).pop();
  if (smaller !== undefined && Number.isFinite(bps)) {
    const fair = (min * 10_000n) / BigInt(10_000 - (100 + bps));
    const minSmaller = (fair * BigInt(10_000 - (100 + smaller))) / 10_000n;
    if (quote >= minSmaller + 2n) fail(`${smaller / 100}% (minimum about ${minSmaller}) would also clear the quote ${quote}; the dialog chose ${bps / 100}%`);
  }
  return min;
}

/** The kept exits in this browser's localStorage (decision 2). */
async function keptExits(page: Page): Promise<{ withdrawTx: string; saleTx: string | null; vault: string; symbol: string }[]> {
  return page.evaluate(() => JSON.parse(localStorage.getItem("sigmax.exits.pending") ?? "[]"));
}

/** Remove the one console line a refused `POST /exits` leaves (the browser logs every 4xx), among the issues since `from`. */
function dropExpectedRefusal(h: Parameters<Journey["run"]>[0], from: number, status: number) {
  for (let i = h.issues.length - 1; i >= from; i--) {
    const x = h.issues[i]!;
    if (x.kind === "console" && x.detail.includes(`status of ${status}`)) {
      h.issues.splice(i, 1);
      return;
    }
  }
}

async function exitNow(
  h: Parameters<Journey["run"]>[0],
  page: Page,
  chain: Chain,
  signer: ReturnType<typeof keypairSigner>,
  vault: string,
  step: (name: string) => Promise<void>,
  setWhere: (w: string) => void,
) {
  const deployment = loadDeployment();
  const me = h.wallet.publicKey();
  const xlm = deployment.assets.XLM!.token;
  const usdc = deployment.assets.USDC!.token;
  let where = "portfolio 1280px exit setup";
  setWhere(where);
  const fail = (what: string) => h.fail(where, what);

  // A holding: deposit 5 XLM from the wallet into the vault (Node, not the UI).
  const dep = await chain.invoke(me, signer, vault, "deposit", [new Address(me).toScVal(), new Address(xlm).toScVal(), nativeToScVal(XLM_DEPOSIT, { type: "i128" })]);
  const held = await chain.tokenBalance(xlm, vault);
  console.log(`  exit setup: deposited 5 XLM into the vault (${dep.hash}); it holds ${held} stroops of XLM`);

  // Card visuals: the relay's open positions mocked with an XLM trade (the portfolio row counts it).
  const openRe = new RegExp(`/vaults/${vault}/positions\\?state=open$`);
  let openAuth = "";
  await page.route(openRe, (route) => {
    openAuth = route.request().headers().authorization ?? "";
    return route.fulfill({ status: 200, json: mockOpenPosition(vault, deployment, held) });
  });
  where = "portfolio 1280px open trade (mocked)";
  setWhere(where);
  await page.goto(`${h.baseUrl}/portfolio`, { waitUntil: "domcontentloaded" });
  // The session from the vault page is still open in this tab: "Your open trades" lists the trade,
  // and its row links to its vault (where Exit now lives).
  const openRow = page.locator(`[data-testid="portfolio-open-trades"] [data-testid="portfolio-open-trade"][data-vault="${vault}"][data-asset="XLM"]`);
  await openRow.waitFor({ timeout: 30_000 }).catch(() => fail("\"Your open trades\" does not list the XLM trade"));
  if ((await page.locator('[data-testid="portfolio-open-trade"]').count()) !== 1) fail(`"Your open trades" lists ${await page.locator('[data-testid="portfolio-open-trade"]').count()} trades, expected 1`);
  if (await page.locator('[data-testid="portfolio-open-trades"] [data-testid="exit-now"]').count()) fail("\"Your open trades\" offers Exit now (the vault page is its one home)");
  const rowText = ((await openRow.innerText().catch(() => "")) ?? "").replace(/\s+/g, " ");
  for (const want of ["XLM", "Avg entry", "Now", "Change"]) if (!rowText.includes(want)) fail(`the open trade row lacks "${want}": ${rowText.slice(0, 200)}`);
  if (!/^Bearer \S+/.test(openAuth)) fail("open positions were asked for without the owner's session");
  await step("portfolio-open-trades");
  const vaultLink = openRow.locator('[data-testid="portfolio-open-trade-vault"]');
  if (!(await vaultLink.getAttribute("href"))?.endsWith(`/portfolio/${vault}`)) fail("the open trade row does not link to its vault");
  await vaultLink.click();
  await page.waitForURL(`**/portfolio/${vault}`, { timeout: 15_000 }).catch(() => fail(`the open trade's vault link went to ${page.url()}`));
  const card = page.locator('[data-testid="vault-position"][data-asset="XLM"]');
  await card.waitFor({ timeout: 60_000 }).catch(() => fail("the mocked open trade has no card"));
  await page.waitForFunction(() => !document.querySelector('main [data-slot="skeleton"]'), undefined, { timeout: 30_000 }).catch(() => undefined);
  const cardText = (await card.innerText()).replace(/\s+/g, " ");
  for (const want of ["Signal 41", "Signal 43", "Average entry", "0.1178 USDC per XLM", "Current price", "0.1201 USDC per XLM", "+1.92%", "Value now", "Exit now", "Before the pool's fee an exit pays"]) {
    if (!cardText.includes(want)) fail(`the open trade card lacks "${want}": ${cardText.slice(0, 300)}`);
  }
  await card.scrollIntoViewIfNeeded();
  await step("open-trade-mocked");
  await page.unroute(openRe);

  // The real page: no open position on the relay, so the XLM shows as held outside a trade, with Exit now.
  where = "portfolio 1280px exit";
  setWhere(where);
  await page.goto(`${h.baseUrl}/portfolio/${vault}`, { waitUntil: "domcontentloaded" });
  const exitButton = page.locator('#open-trades [data-testid="exit-now"][data-asset="XLM"]');
  await exitButton.waitFor({ timeout: 60_000 });
  await exitButton.click();
  const dialog = page.locator('[data-testid="exit-dialog"]');
  await dialog.waitFor();
  const dtext = (await dialog.innerText()).replace(/\s+/g, " ");
  if (!/Copying keeps running after the exit/.test(dtext)) fail("the dialog does not say copying keeps running");
  if (!/Turn this off to keep the XLM in your wallet/.test(dtext)) fail("the dialog does not say the sale can be skipped");
  if (!/Withdraw all of the vault's XLM \(5\.00 XLM\)/.test(dtext)) fail(`the dialog does not name the full holding: ${dtext.slice(0, 200)}`);
  const titleSize = await dialog.locator('[data-slot="dialog-title"]').evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  if (titleSize < 18) fail(`the dialog title is ${titleSize}px, smaller than the other dialogs' 18px`);
  await readyToSell(page, fail);
  await step("exit-dialog-preselected");
  await page.locator('[data-testid="exit-pause"]').click();
  const minLine = page.locator('[data-testid="exit-min-out"]');
  const shownMin = BigInt((await minLine.getAttribute("data-min-out")) || "0");
  const shownText = ((await minLine.innerText()) ?? "").replace(/\s+/g, " ");
  if (!/You receive at least [\d,.]+ USDC/.test(shownText)) fail(`the minimum reads "${shownText}"`);
  await step("exit-dialog");

  const usdcBefore = await chain.tokenBalance(usdc, me);
  const issuesBefore = h.issues.length;
  // Decision 2: the relay is down when the sale is posted (503 once), so the pair must be kept in
  // this browser and posted again on the next visit.
  const exitsRe1 = new RegExp(`/vaults/${vault}/exits$`);
  let downOnce = 0;
  await page.route(exitsRe1, (route) => (downOnce++ === 0 ? route.fulfill({ status: 503, json: { error: "relay down (e2e)", code: "indexing" } }) : route.continue()));
  await page.locator('[data-testid="exit-start"]').click();
  // Pause runs first, so no signal can buy the asset back while the owner signs.
  const firstStep = await dialog.locator('[data-testid="exit-steps"] [data-testid^="tx-"]').first().getAttribute("data-testid").catch(() => null);
  if (firstStep !== "tx-pause") fail(`the first exit step is ${firstStep}, not the pause`);
  const done = page.locator('[data-testid="exit-done"]');
  await page.locator('[data-testid="exit-done"], [data-testid="exit-steps"] [data-testid="tx-failure"]').first().waitFor({ timeout: 4 * TX_TIMEOUT });
  if (!(await done.count())) throw new Error(`exit failed in the UI: ${(await dialog.innerText()).replace(/\s+/g, " ").slice(0, 400)}`);
  for (const s of ["pause", "withdraw", "sell"]) {
    const hash = (await dialog.locator(`[data-testid="tx-${s}"] a[href*="/tx/"]`).first().getAttribute("title").catch(() => null)) ?? "?";
    console.log(`  exit ${s}: confirmed ${hash}`);
  }
  const received = BigInt((await done.getAttribute("data-received")) || "0");
  const minSent = BigInt((await done.getAttribute("data-min-sent")) || "0");
  const vaultXlm = await chain.tokenBalance(xlm, vault);
  const usdcAfter = await chain.tokenBalance(usdc, me);
  console.log(`  exit: vault XLM ${vaultXlm}; wallet USDC +${usdcAfter - usdcBefore} (pool said ${received}; minimum shown ${shownMin}, sent ${minSent})`);
  if (vaultXlm !== 0n) fail(`the vault still holds ${vaultXlm} stroops of XLM`);
  if (usdcAfter - usdcBefore < shownMin) fail(`the wallet received ${usdcAfter - usdcBefore} USDC base units, under the minimum shown (${shownMin})`);
  if (minSent !== shownMin) fail(`the sale asked for ${minSent}, not the minimum shown (${shownMin})`);
  if (received !== usdcAfter - usdcBefore) fail(`the dialog says ${received}, the wallet moved ${usdcAfter - usdcBefore}`);
  if (!(scValToNative(await chain.read(vault, "paused")) as boolean)) fail("the vault is not paused after 'Also pause copying'");
  // The receipt says where the money is and what the vault still holds.
  const left = page.locator('[data-testid="exit-left"]');
  await left.waitFor({ timeout: 30_000 }).catch(() => fail("the receipt does not say what is left in the vault"));
  const leftText = ((await left.innerText().catch(() => "")) ?? "").replace(/\s+/g, " ");
  const vaultUsdc = await chain.tokenBalance(usdc, vault);
  if (vaultUsdc > 0n && !/Your vault still holds [\d,.]+ USDC: resume copying under Copying, or withdraw it under Funds\./.test(leftText)) fail(`the receipt reads "${leftText}"`);
  if (!/into your wallet, not the vault/.test((await done.innerText()).replace(/\s+/g, " "))) fail("the receipt does not say the USDC is in the wallet, not the vault");
  // The exit is posted to the relay, which is down this once: the page says so and keeps the pair.
  const record = page.locator('[data-testid="exit-record"]');
  await page.locator('[data-testid="exit-record"]:not([data-state="recording"])').waitFor({ timeout: 60_000 }).catch(() => fail("the exit was not posted to the relay"));
  const recState = await record.getAttribute("data-state").catch(() => null);
  const recText = ((await record.innerText().catch(() => "")) ?? "").replace(/\s+/g, " ");
  console.log(`  exit record (relay down): ${recState}: ${recText}`);
  if (recState !== "failed") fail(`with the relay down, recording ended "${recState}": ${recText}`);
  if (/relay down \(e2e\)|HTTP \d/.test(recText)) fail(`the record shows the relay's raw text: ${recText}`);
  dropExpectedRefusal(h, issuesBefore, 503);
  const saleHash = (await dialog.locator('[data-testid="tx-sell"] a[href*="/tx/"]').first().getAttribute("href").catch(() => null))?.split("/tx/")[1] ?? "";
  const keptNow = await keptExits(page);
  console.log(`  exit: kept in this browser: ${JSON.stringify(keptNow.map((e) => ({ withdrawTx: e.withdrawTx.slice(0, 8), saleTx: e.saleTx?.slice(0, 8) ?? null })))}`);
  if (!keptNow.some((e) => e.vault === vault && e.saleTx === saleHash)) fail(`the unrecorded sale ${saleHash} is not kept in localStorage`);
  await step("exit-done");
  await page.locator('[data-testid="exit-close"]').click();
  await dialog.waitFor({ state: "hidden" });
  await page.locator('#open-trades [data-testid="exit-now"]').waitFor({ state: "detached", timeout: 30_000 }).catch(() => fail("Exit now is still offered after the exit"));
  // Focus lands on the section's heading (the button it came from is gone), never on <body>.
  const focused = await page.evaluate(() => document.activeElement?.id ?? document.activeElement?.tagName ?? "");
  if (focused !== "open-trades-title") fail(`after Done, focus is on ${focused}, not the Open trades heading`);
  const banner = page.locator('[data-testid="exit-banner"]');
  await banner.waitFor({ timeout: 10_000 }).catch(() => fail("no exit result stays on the page after Done"));
  if (!/You exited XLM: sold for [\d,.]+ USDC/.test(((await banner.innerText().catch(() => "")) ?? "").replace(/\s+/g, " "))) fail("the exit banner does not say what the sale paid");
  await page.unroute(exitsRe1);

  // A reload between the sale and its record: the next (unlocked) visit posts the kept pair again,
  // without asking the wallet. The deposited XLM is no copied trade, so the real relay refuses it for
  // good (422): the page says so in words and this browser forgets it.
  where = "portfolio 1280px exit retried after a reload";
  setWhere(where);
  const issuesReload = h.issues.length;
  const posted: string[] = [];
  const onReq = (r: { url(): string; method(): string }) => r.method() === "POST" && exitsRe1.test(r.url()) && posted.push(r.url());
  page.on("request", onReq);
  await page.reload({ waitUntil: "domcontentloaded" });
  const pendingRow = page.locator(`[data-testid="pending-record"][data-withdraw]`).first();
  await page.locator('[data-testid="pending-record"]:not([data-state=""]):not([data-state="recording"])').first().waitFor({ timeout: 60_000 }).catch(() => fail("the kept exit is not posted again on the next visit"));
  const retryState = await pendingRow.getAttribute("data-state").catch(() => null);
  const retryText = ((await page.locator('[data-testid="pending-records"]').innerText().catch(() => "")) ?? "").replace(/\s+/g, " ");
  console.log(`  exit retry after reload: ${retryState} (${posted.length} POST): ${retryText}`);
  page.off("request", onReq);
  if (posted.length < 1) fail("no POST /exits after the reload");
  if (retryState === "rejected") {
    if (!/This XLM was not bought by a copied trade, so History does not list the sale\. Your sale is done either way\./.test(retryText)) fail(`the refusal reads "${retryText}"`);
    if (/relay:|open position in that asset|not sold/i.test(retryText)) fail(`the refusal shows raw relay text: ${retryText}`);
    dropExpectedRefusal(h, issuesReload, 422);
  } else if (retryState !== "recorded") fail(`the retry ended "${retryState}": ${retryText}`);
  await page.waitForFunction((v) => !JSON.parse(localStorage.getItem("sigmax.exits.pending") ?? "[]").some((e: { vault: string }) => e.vault === v), vault, { timeout: 10_000 }).catch(() =>
    fail("the settled exit is still kept in localStorage"),
  );
  await page.locator('[data-testid="pending-records"]').scrollIntoViewIfNeeded();
  await step("exit-retried");
  await chain.invoke(me, signer, vault, "unpause");

  // The accepted path, for real on 2 XLM, with the relay's answer and History mocked: the relay
  // here cannot accept a deposit as a copied trade.
  where = "portfolio 1280px exit recorded (relay mocked)";
  setWhere(where);
  const dep2 = await chain.invoke(me, signer, vault, "deposit", [new Address(me).toScVal(), new Address(xlm).toScVal(), nativeToScVal(2n * UNIT, { type: "i128" })]);
  console.log(`  exit 2 setup: deposited 2 XLM (${dep2.hash})`);
  const exitsRe = new RegExp(`/vaults/${vault}/exits$`);
  const closedRe = new RegExp(`/vaults/${vault}/positions\\?state=closed$`);
  const rec: { posted: { withdrawTx: string; saleTx: string } | null; auth: string } = { posted: null, auth: "" };
  let soldAmt = 0n;
  let usdc2 = 0n;
  /** What the sale paid into the wallet, read from the chain when the mocks need it. */
  const got = async () => (await chain.tokenBalance(usdc, me)) - usdc2;
  await page.route(exitsRe, async (route) => {
    const posted = route.request().postDataJSON() as { withdrawTx: string; saleTx: string };
    rec.posted = posted;
    rec.auth = route.request().headers().authorization ?? "";
    return route.fulfill({ status: 201, json: { exit: { ...posted }, position: mockOwnerExitPosition(vault, deployment, posted, soldAmt, await got()), pending: false } });
  });
  await page.route(closedRe, async (route) => {
    const res = await route.fetch();
    const json = (await res.json().catch(() => ({ vault, state: "closed", positions: [] }))) as { positions: unknown[] };
    if (rec.posted) json.positions = [mockOwnerExitPosition(vault, deployment, rec.posted, soldAmt, await got()), ...(json.positions ?? [])];
    return route.fulfill({ response: res, json });
  });
  await page.goto(`${h.baseUrl}/portfolio/${vault}`, { waitUntil: "domcontentloaded" });
  await exitButton.waitFor({ timeout: 60_000 });
  // Withdraw only (the sale turned off), then "Sell XLM from your wallet" from the vault page (decision 1).
  soldAmt = await chain.tokenBalance(xlm, vault);
  await exitButton.click();
  await dialog.waitFor();
  await page.locator('[data-testid="exit-sell"]').click();
  await page.locator('[data-testid="exit-start"]').click();
  await page.locator('[data-testid="exit-done"], [data-testid="exit-steps"] [data-testid="tx-failure"]').first().waitFor({ timeout: 2 * TX_TIMEOUT });
  if (!(await done.count())) throw new Error(`withdraw only failed in the UI: ${(await dialog.innerText()).replace(/\s+/g, " ").slice(0, 400)}`);
  await page.locator('[data-testid="exit-close"]').click();
  await dialog.waitFor({ state: "hidden" });
  const sellLater = page.locator('[data-testid="sell-later"][data-asset="XLM"]');
  await sellLater.waitFor({ timeout: 10_000 }).catch(() => fail('no "Sell XLM from your wallet" after a withdrawal without a sale'));
  if (!(await keptExits(page)).some((e) => e.vault === vault && e.saleTx === null)) fail("the withdrawal without a sale is not kept in localStorage");
  // It survives a reload: the asset is in the wallet, the offer stays. Meanwhile the relay ends the
  // owner's session: the next two open-trades reads answer 401 (the app signs in again once without
  // asking, then gives up and locks). The sale must still be offered and go through, and its record
  // must ask for one more signature.
  let refusals = 0;
  await page.route(openRe, (route) =>
    refusals++ < 2 ? route.fulfill({ status: 401, json: { error: "open positions are served only to the vault's owner" } }) : route.continue(),
  );
  const issues2 = h.issues.length;
  await page.reload({ waitUntil: "domcontentloaded" });
  await sellLater.waitFor({ timeout: 30_000 }).catch(() => fail('"Sell XLM from your wallet" is gone after a reload'));
  const laterText = ((await sellLater.innerText().catch(() => "")) ?? "").replace(/\s+/g, " ");
  if (!/an hour after the withdrawal|not bought by a copied trade/.test(laterText)) fail(`the sell-later card does not say the one-hour link: ${laterText}`);
  await sellLater.scrollIntoViewIfNeeded();
  await step("sell-later");
  await page.locator('[data-testid="sell-from-wallet"]').click();
  await dialog.waitFor();
  if ((await dialog.getAttribute("data-mode")) !== "sell") fail("the sell-later dialog is not in sell-only mode");
  await readyToSell(page, fail);
  usdc2 = await chain.tokenBalance(usdc, me);
  if (refusals < 2) fail(`the session was not ended before the sale (${refusals} refused reads)`);
  await page.locator('[data-testid="exit-start"]').click();
  await page.locator('[data-testid="exit-done"], [data-testid="exit-steps"] [data-testid="tx-failure"]').first().waitFor({ timeout: 4 * TX_TIMEOUT });
  if (!(await done.count())) throw new Error(`exit 2 failed in the UI: ${(await dialog.innerText()).replace(/\s+/g, " ").slice(0, 400)}`);
  await page.locator('[data-testid="exit-record"]:not([data-state="recording"])').waitFor({ timeout: 30_000 }).catch(() => undefined);
  const state2 = await page.locator('[data-testid="exit-record"]').getAttribute("data-state").catch(() => null);
  console.log(`  exit 2: record after the session was refused twice (${refusals} refused reads): ${state2}`);
  if (state2 === "locked") await page.locator('[data-testid="exit-record-again"]').click();
  await page.locator('[data-testid="exit-record"][data-state="recorded"]').waitFor({ timeout: 30_000 }).catch(() => fail("the accepted exit is not said as recorded"));
  await page.unroute(openRe);
  // The 401s were asked for: drop their console lines (one per refused read).
  for (let i = h.issues.length - 1; i >= issues2; i--) if (h.issues[i]!.kind === "console" && h.issues[i]!.detail.includes("status of 401")) h.issues.splice(i, 1);
  const sent = rec.posted;
  if (!sent || !/^[0-9a-f]{64}$/.test(sent.withdrawTx) || !/^[0-9a-f]{64}$/.test(sent.saleTx)) fail(`the exit posted ${JSON.stringify(sent)}`);
  if (!/^Bearer \S+/.test(rec.auth)) fail("the exit was posted without the owner's session");
  console.log(`  exit 2: sold ${soldAmt} stroops of XLM for ${await got()} USDC base units; posted ${JSON.stringify(sent)}`);
  await page.locator('[data-testid="exit-close"]').click();
  await dialog.waitFor({ state: "hidden" });
  await banner.waitFor({ timeout: 10_000 }).catch(() => fail("no exit result after the recorded exit"));
  if (!/History lists it as exited/.test(((await banner.innerText().catch(() => "")) ?? "").replace(/\s+/g, " "))) fail("the banner does not say History lists the exit");
  const histRow = page.locator('#history [data-testid="finished-row"][data-asset="XLM"]').first();
  await histRow.waitFor({ timeout: 30_000 }).catch(() => fail("History has no table row for the exit at 1280 px (the table should show on desktop)"));
  const histText = ((await histRow.innerText().catch(() => "")) ?? "").replace(/\s+/g, " ");
  if (!/Exited: sold from your wallet/.test(histText)) fail(`History reads "${histText}"`);
  if (/not sold/i.test(histText)) fail(`History says "not sold" after a sale: ${histText}`);
  if (!/Sold from wallet/.test(histText)) fail(`History does not link the wallet sale: ${histText}`);
  if (!/[+-]\d+\.\d\d%/.test(histText)) fail(`History shows no realized result: ${histText}`);
  const histDesc = ((await page.locator("#history").innerText()) ?? "").replace(/\s+/g, " ");
  if (!/Results include the pool's 1% fee on each buy and each sell/.test(histDesc)) fail("History does not say results include the pool fee");
  await histRow.scrollIntoViewIfNeeded();
  await step("exit-recorded");
  await page.unroute(exitsRe);
  await page.unroute(closedRe);
}

/**
 * Wait until net deposited has settled (not "Updating…") and its figure has `changed` from, or is
 * the `same` as, `before`; the relay trails the chain by a few ledgers.
 */
async function waitNet(page: Page, want: "changed" | "same", before: string | null) {
  await page.waitForFunction(
    ({ want, b }) => {
      const box = document.querySelector('[data-testid="net-deposited"]');
      const now = document.querySelector('[data-testid="net-figure"]')?.textContent ?? "";
      return !!box && !box.hasAttribute("data-updating") && (want === "changed" ? now !== b : now === b);
    },
    { want, b: before ?? "" },
    { timeout: 90_000 },
  );
}

/** Wait for the page's transaction stepper to settle for `action`; throw the page's message if it failed. */
async function waitTx(page: Page, action: string) {
  const sel = (state: string) => `[data-testid="tx-status"][data-action="${action}"][data-state="${state}"]`;
  await page.locator(`${sel("confirmed")}, ${sel("failed")}`).first().waitFor({ timeout: TX_TIMEOUT });
  if (await page.locator(sel("failed")).count()) {
    throw new Error(`${action} failed in the UI: ${(await page.locator(sel("failed")).innerText()).replace(/\s+/g, " ").slice(0, 400)}`);
  }
  const hash = await page.locator(sel("confirmed")).getAttribute("data-hash");
  console.log(`  ${action}: confirmed ${hash}`);
}

/** 7-decimal base units as the balances table shows them (list precision: 2 to 4 decimals, cut). */
function fmt(v: bigint): string {
  const whole = v / UNIT;
  const frac = (v % UNIT).toString().padStart(7, "0").slice(0, 4).replace(/(\d\d)0+$/, "$1");
  return `${new Intl.NumberFormat("en-US").format(whole)}.${frac}`;
}

/** The newest factory vault `owner` owns whose policy decodes, read on-chain. */
async function ownedVault(chain: Chain, owner: string): Promise<string | null> {
  const all = await chain.vaults();
  const mine: string[] = [];
  for (let i = 0; i < all.length; i += 8) {
    const batch = all.slice(i, i + 8);
    const owners = await Promise.all(batch.map((v) => chain.read(v, "owner").then((o) => scValToNative(o) as string).catch(() => null)));
    batch.forEach((v, j) => owners[j] === owner && mine.push(v));
  }
  for (const v of mine.reverse()) {
    if (await chain.vaultPolicy(v).then(() => true, () => false)) return v;
  }
  return null;
}

/** Create a vault for `owner` that follows the e2e leader, and fund it with 20 USDC. */
async function createVault(chain: Chain, owner: string, signer: ReturnType<typeof keypairSigner>, deployment: ReturnType<typeof loadDeployment>): Promise<string> {
  const assets: AssetConfig[] = Object.entries(deployment.assets).map(([symbol, a]) => ({ token: a.token, symbol, decimals: a.decimals }));
  const policy: Policy = {
    leader: E2E_LEADER,
    assets,
    venues: deployment.venues.map((v) => ({ pool: v.pool, tokens: v.tokens })),
    fundingAsset: deployment.assets.USDC!.token,
    maxTradeBps: 2_500,
    maxTradeUsd: 40n * UNIT,
    maxDailyUsd: 200n * UNIT,
    maxDailyTrades: 5,
    maxSlippageBps: 500,
    maxSignalAgeSecs: 3_600n,
    maxOracleAgeSecs: 900n,
    expiresAt: BigInt(Math.floor(Date.now() / 1000) + 20 * DAY),
  };
  const created = await chain.invoke(owner, signer, deployment.contracts.vaultFactory, "create_vault", [new Address(owner).toScVal(), policyToScVal(policy)]);
  const vault = scValToNative(created.returnValue!) as string;
  console.log(`  setup: created ${vault} (${created.hash})`);
  const dep = await chain.invoke(owner, signer, vault, "deposit", [
    new Address(owner).toScVal(),
    new Address(deployment.assets.USDC!.token).toScVal(),
    nativeToScVal(20n * UNIT, { type: "i128" }),
  ]);
  console.log(`  setup: deposited 20 USDC (${dep.hash})`);
  await sleep(2_000);
  return vault;
}
