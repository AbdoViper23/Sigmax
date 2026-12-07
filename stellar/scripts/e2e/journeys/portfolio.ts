/**
 * The follower's home and vault management, live on Testnet, signed by the test wallet bridge
 * (`E2E_WALLET_SECRET`, a funded Testnet account with USDC; skipped without it).
 *
 * Setup (Node, through the client, not the UI): find a vault the wallet owns on-chain, or create one
 * that follows the e2e leader and deposit 20 USDC; then clear leftovers of an earlier run (pause,
 * pending owner). Then, in the UI: portfolio -> vault -> deposit 5 USDC (net deposited follows) ->
 * pause -> resume -> edit limits (max per trade) -> renew (old and new end shown, new end = chain) ->
 * withdraw 5 USDC -> propose a new owner (confirmation dialog: full address and scam warning;
 * cancelled once with nothing sent, then confirmed) -> cancel the proposal. Then the same vault as a
 * guest: one callout and a read-only summary, no controls. Each write is asserted on-chain through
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
import type { Journey } from "../harness.js";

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
    const vault = (await ownedVault(chain, me)) ?? (await createVault(chain, me, signer, deployment));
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
      await step("list");

      // 2. The vault page: verified, balances read.
      await row.locator('[data-testid="open-vault"]').click();
      where = "portfolio 1280px vault";
      await page.locator("main h1", { hasText: "Vault" }).waitFor();
      await h.checkTitle(page, where, `Vault ${short(vault)} – Sigmax`);
      await page.locator('[data-testid="verified-badge"]').waitFor({ timeout: 60_000 }).catch(() => h.fail(where, "the vault did not show as verified"));
      expect((await page.locator('[data-testid="results-note"]').count()) === 1, "the results sentence is missing");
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
      await page.locator('[data-testid="activity"], #activity').first().waitFor();
      await page.waitForFunction(() => !document.querySelector('#activity [role="status"] [data-slot="skeleton"]'), undefined, { timeout: 30_000 }).catch(() => undefined);
      await step("vault");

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

      // 11. The same vault as a guest: one callout, a read-only summary, no controls.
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
        await guest.mouse.move(0, 0);
        await h.checkA11y(guest, gwhere);
        await h.shot(guest, "portfolio-1280-guest-vault");
        await guest.setViewportSize({ width: 390, height: 844 });
        await guest.waitForTimeout(300);
        gwhere = "portfolio 390px guest vault";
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
