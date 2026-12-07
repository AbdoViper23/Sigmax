/**
 * The main exit case, end to end on the live Testnet stack (opt-in: it commits a real signal and
 * moves real Testnet funds). Two wallets, two browsers: the e2e leader and `follower2`, who owns a
 * vault that follows that leader. Nothing is mocked: every answer comes from the running relay,
 * enclave and Testnet.
 *
 * 1. Preconditions, through the UI: the vault is not paused, its copying period has not ended, its
 *    rolling 24-hour buy limit has room for one more buy, and it holds enough USDC for one buy
 *    above the $1 minimum (resume, renew, raise the buy limit or deposit when needed).
 * 2. Leader: in the studio, publish an entry (buy XLM with 25% of USDC) and wait until the run
 *    settles with the vault's copy (checked with the relay's job, read with the leader's session).
 * 3. Leader: the private view is on (the publish itself asks for the notebook key and the session
 *    when it saves the signal's details; otherwise one unlock); the open XLM trade appears without
 *    a reload, its card names the entry (Signal N) and the signal's details.
 * 4. follower2: the vault page, "Show my open trades": the open trade with Signal N, its average
 *    entry and current price. A guest browser on the same page asks for no open positions and
 *    reads "Open trades are shown only to the vault's owner".
 * 5. follower2: Exit now (sell for USDC, the slippage the pool needs, no pause): the receipt, the
 *    relay's answer to `POST /vaults/:vault/exits` (201 or 200, recorded), History's row "Exited:
 *    sold from your wallet" with a result and the sale's link; on-chain, the vault holds no XLM.
 * 6. Leader: the open trade leaves the studio (strict: the studio, open since the publish, must
 *    notice within 60 s without a reload; then it is reloaded and checked again); the relay's
 *    leader position counts the vault as `exitedByOwner` and leaves the wallet sale out of the
 *    leader's result; the public profile shows no open trade. A trade every follower left on their
 *    own (`endedBy: "followers"`) is not among the leader's finished trades: the studio's History
 *    names it in its collapsed "ended when followers exited on their own" line; the public profile
 *    shows each finished trade's result only, so it leaves that line out.
 * 7. The vault is left unpaused with no pending owner.
 *
 * Wallets: `~/.sigmax-loadtest/e2e-wallets.json` (or `E2E_WALLETS`), keys `leader` and
 * `follower2`, read here in Node and never printed nor sent to a page (the pages sign through the
 * harness's wallet bridge). `RELAY_URL` (default http://127.0.0.1:8788) is the relay the app uses;
 * the journey reads it directly for the checks the UI does not show. `E2E_EXIT_VAULT` overrides the
 * vault.
 *
 *   WEB_URL=http://localhost:5174 E2E_JOURNEYS=exit pnpm e2e:web
 */

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { Chain, keypairSigner } from "@sigmax/stellar-client";
import { Keypair, scValToNative } from "@stellar/stellar-sdk";
import type { BrowserContext, Page, Response } from "playwright-core";

import { loadDeployment } from "../../lib.js";
import { expandSection, installWalletBridge, type Harness, type Journey } from "../harness.js";

const VAULT = process.env.E2E_EXIT_VAULT ?? "CA4V3EHSYANKQZ5X54WSHZVCTAATUHQPA2OIHLU4U3GGZG6ZJM7OYI64";
const RELAY = (process.env.RELAY_URL ?? "http://127.0.0.1:8788").replace(/\/$/, "");
const UNIT = 10_000_000n;
const DAY = 86_400;
const TX_TIMEOUT = 150_000;
/** Commit, relay pick-up, enclave, re-posts: generous, the relay polls Testnet. */
const RUN_TIMEOUT = 10 * 60_000;
/** The entry's size, in percent of each vault's USDC. */
const ENTRY_PCT = "25";
/** Below this much USDC in the vault, a 25% entry is too close to the $1 minimum: deposit first. */
const MIN_VAULT_USDC = 8n * UNIT;
const DEPOSIT_USDC = "10";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const flat = (s: string) => s.replace(/\s+/g, " ").trim();

interface Position {
  id: string;
  state: "open" | "closed";
  closedBy?: string;
  entries: { signalSeq: number | null; at: string; tx?: string }[];
  exits: { signalSeq: number | null; via?: string; tx?: string; withdrawTx?: string; sold?: string | null; received?: string | null }[];
  vaults?: number;
  vaultsOpen?: number;
  exitedByOwner?: number;
  exitedByWithdrawal?: number;
  /** Closed leader positions on newer relays: ended by a close signal, or only because every follower left on their own. */
  endedBy?: "signal" | "followers";
  sold: string;
  received: string;
  resultPct: string | null;
  avgEntryPrice: string | null;
  avgExitPrice: string | null;
}

export const exitJourney: Journey = {
  name: "exit",
  description: "live Testnet: leader publishes an entry, the vault copies it, its owner exits from the UI, the relay records the exit",
  optIn: true,
  async run(h) {
    const { leader, follower } = loadWallets();
    const deployment = loadDeployment();
    const chain = new Chain(deployment);
    const usdc = deployment.assets.USDC!.token;
    const xlm = deployment.assets.XLM!.token;
    const owner = follower.publicKey();
    const leaderAddr = leader.publicKey();
    const ownerSigner = keypairSigner(follower);

    // -- setup checks, in Node --------------------------------------------------------------------
    const onChainOwner = scValToNative(await chain.read(VAULT, "owner")) as string;
    if (onChainOwner !== owner) throw new Error(`follower2 does not own ${VAULT} on-chain (owner ${onChainOwner})`);
    const policy0 = await chain.vaultPolicy(VAULT);
    if (policy0.leader !== leaderAddr) throw new Error(`${VAULT} follows ${policy0.leader}, not the leader wallet`);
    const health = await relayJson<{ ok?: boolean; enclave?: { mode?: string } }>("/health");
    console.log(`  vault ${VAULT}, owner ${short(owner)}, leader ${short(leaderAddr)}; relay ok=${health.ok}, enclave ${health.enclave?.mode ?? "none"}`);

    const leaderCtx = await walletContext(h, leader);
    const ownerCtx = await walletContext(h, follower);
    let where = "exit";
    const leaderPage = await h.page(leaderCtx, () => where);
    const ownerPage = await h.page(ownerCtx, () => where);
    const fail = (what: string) => h.fail(where, what);
    const report: string[] = [];
    const note = (s: string) => {
      report.push(s);
      console.log(`  ${s}`);
    };

    try {
      // -- 1. preconditions, through the UI ---------------------------------------------------------
      where = "exit 1 preconditions";
      await ownerPage.goto(`${h.baseUrl}/portfolio/${VAULT}`, { waitUntil: "domcontentloaded" });
      await ownerPage.locator('[data-testid="deposit-form"]').waitFor({ timeout: 60_000 });
      await ownerPage.locator('[data-testid="pause-toggle"]').waitFor({ timeout: 30_000 });
      // One Funds form on the page (the rail's at 1280 px).
      if ((await ownerPage.locator("#deposit-balance").count()) > 1) fail("the Funds form is mounted twice");

      if (scValToNative(await chain.read(VAULT, "paused"))) {
        await ownerPage.locator('[data-testid="pause-toggle"]', { hasText: "Resume" }).click();
        note(`precondition: resumed copying (${await waitTx(ownerPage, "resume")})`);
      }
      if (await chain.pendingOwner(VAULT)) {
        await expandSection(ownerPage, "ownership");
        await ownerPage.locator('[data-testid="cancel-handover"]').click();
        note(`precondition: cancelled a pending owner (${await waitTx(ownerPage, "cancel")})`);
      }
      const p1 = await chain.vaultPolicy(VAULT);
      if (p1.expiresAt < BigInt(Math.floor(Date.now() / 1000) + 2 * DAY)) {
        await ownerPage.locator('[data-testid="renew"]').click();
        note(`precondition: renewed the copying period (${await waitTx(ownerPage, "renew")})`);
      }
      // The vault's rolling 24-hour buy limit: count its buys the relay knows of in the last 24 hours.
      const ownerToken = await nodeSession(follower);
      const buys24h = await recentBuys(ownerToken);
      const p2 = await chain.vaultPolicy(VAULT);
      if (buys24h + 1 > p2.maxDailyTrades) {
        const next = Math.min(50, buys24h + 6);
        await ownerPage.locator('[data-testid="edit-limits"]').click();
        await ownerPage.locator('[data-testid="limits-form"] input[name="maxDailyTrades"]').fill(String(next));
        await ownerPage.locator('[data-testid="save-limits"]').click();
        const hash = await waitTx(ownerPage, "limits");
        const p3 = await chain.vaultPolicy(VAULT);
        if (p3.maxDailyTrades !== next) fail(`buys per 24 hours is ${p3.maxDailyTrades} on-chain, expected ${next}`);
        note(`precondition: ${buys24h} buys in the last 24 h filled the limit of ${p2.maxDailyTrades}; raised it to ${next} through the UI (${hash})`);
      } else console.log(`  precondition: ${buys24h} buys in the last 24 h, limit ${p2.maxDailyTrades}`);
      const vaultUsdc0 = await chain.tokenBalance(usdc, VAULT);
      if (vaultUsdc0 < MIN_VAULT_USDC) {
        const walletUsdc = await chain.tokenBalance(usdc, owner);
        if (walletUsdc < BigInt(DEPOSIT_USDC) * UNIT) throw new Error(`the vault holds ${vaultUsdc0} USDC base units and follower2's wallet only ${walletUsdc}: fund it first`);
        await ownerPage.locator('[data-testid="deposit-form"] input[name="deposit-amount"]').fill(DEPOSIT_USDC);
        await ownerPage.locator('[data-testid="deposit-submit"]').click();
        note(`precondition: deposited ${DEPOSIT_USDC} USDC through the UI (${await waitTx(ownerPage, "deposit")})`);
      }
      const vaultUsdc = await chain.tokenBalance(usdc, VAULT);
      const vaultXlm0 = await chain.tokenBalance(xlm, VAULT);
      note(`vault before: ${fmt(vaultUsdc)} USDC, ${fmt(vaultXlm0)} XLM, not paused, copying until ${new Date(Number((await chain.vaultPolicy(VAULT)).expiresAt) * 1000).toISOString()}`);
      await both(h, ownerPage, where, "exit-1-vault-ready");

      // -- 2. leader publishes an entry -------------------------------------------------------------
      where = "exit 2 publish";
      const signalsBefore = (await relayJson<{ signals: number }>(`/leaders/${leaderAddr}`)).signals;
      await leaderPage.goto(`${h.baseUrl}/studio`, { waitUntil: "domcontentloaded" });
      await leaderPage.locator('[data-testid="publish-form"]').waitFor({ timeout: 30_000 });
      await leaderPage.locator('[data-testid="leader-stats"], [data-testid="first-signal"]').first().waitFor({ timeout: 30_000 }).catch(() => undefined);
      await leaderPage.evaluate(() => ((window as unknown as { __noReload: number }).__noReload = 1));
      await leaderPage.locator('[data-testid="kind-entry"]').click();
      await expectText(h, leaderPage, where, '[data-testid="base-asset"]', /XLM/);
      await expectText(h, leaderPage, where, '[data-testid="quote-asset"]', /USDC/);
      await leaderPage.locator('[data-testid="publish-form"]').getByRole("button", { name: `${ENTRY_PCT}%`, exact: true }).click();
      if ((await leaderPage.locator('[data-testid="size-pct"]').inputValue()) !== ENTRY_PCT) fail(`the ${ENTRY_PCT}% preset did not set the size`);
      await h.shot(leaderPage, "exit-2-entry-form-1280");
      const signedBefore = h.signedMessages.length;
      await leaderPage.locator('[data-testid="publish-submit"]').click();
      const panel = leaderPage.locator('[data-testid="publish-run"]');
      await panel.waitFor({ timeout: 15_000 });
      await leaderPage.locator('[data-testid="publish-run"][data-state="settled"], [data-testid="publish-run"][data-state="error"]').waitFor({ timeout: RUN_TIMEOUT });
      if ((await panel.getAttribute("data-state")) === "error") {
        await h.shot(leaderPage, "exit-2-publish-error-1280");
        throw new Error(`publishing stopped: ${flat(await panel.locator('[role="alert"]').innerText().catch(() => "no message"))}`);
      }
      const commitment = await panel.locator('[data-testid="run-ids"] dd[title]').first().getAttribute("title");
      const commitTx = await panel.locator('[data-testid="run-ids"] a[href*="/tx/"]').first().getAttribute("title").catch(() => null);
      if (!commitment) throw new Error("the run shows no commitment");
      // The job, as the relay serves it to its leader (vaults, amounts, transactions).
      const leaderToken = await nodeSession(leader);
      const job = await relayJson<{ status: string; results: { vault: string; status: string; reason?: string; tx?: string; amountIn?: string; amountOut?: string }[] }>(`/signals/${commitment}`, leaderToken);
      const mine = job.results.find((r) => r.vault === VAULT);
      note(`entry: commitment ${commitment}, commit tx ${commitTx ?? "?"}; job ${job.status}, panel outcome ${await panel.getAttribute("data-outcome")}`);
      note(`entry: vault result ${JSON.stringify(mine ?? null)}`);
      await both(h, leaderPage, where, "exit-2-entry-settled");
      if (!mine || mine.status !== "submitted" || !mine.tx) throw new Error(`the vault did not copy the entry: ${JSON.stringify(mine ?? job.results)}`);
      const seq = await signalSeq(leaderAddr, commitment);
      note(`entry: Signal ${seq}; copy swap ${mine.tx} (paid ${mine.amountIn} USDC units for ${mine.amountOut} XLM units)`);
      const signalsAfterPublish = (await relayJson<{ signals: number }>(`/leaders/${leaderAddr}`)).signals;
      if (signalsAfterPublish !== signalsBefore + 1) note(`warning: the leader's signal count moved ${signalsBefore} -> ${signalsAfterPublish}: something else published meanwhile`);

      // -- 3. leader unlocks the private view; the trade appears without a reload ----------------------
      where = "exit 3 studio open trade";
      // Publishing may already have opened the private view (saving the signal's details to the
      // notebook asks for the session and the notebook key); otherwise, one unlock.
      if ((await leaderPage.locator('[data-testid="open-trades"]').getAttribute("data-view")) !== "on") {
        await leaderPage.locator('[data-testid="unlock-private"]').click();
        await leaderPage.locator('[data-testid="open-trades"][data-view="on"]').waitFor({ timeout: 60_000 }).catch(() => undefined);
        const unlockError = await leaderPage.locator('[data-testid="unlock-error"]').innerText().catch(() => "");
        if (unlockError) throw new Error(`the private view did not open: ${unlockError}`);
      } else note("studio: the private view was already on after publishing (the publish asked for the session and the notebook key)");
      const prompts = h.signedMessages.slice(signedBefore);
      // The unlock button asks for the session, then the key; a publish asks for the key first (to save the details), then the session.
      if (prompts.length !== 2 || !prompts.some((m) => /^Sigmax (leader )?session$/.test(m)) || !prompts.includes("Sigmax notebook key v1")) fail(`publishing and unlocking asked the wallet for ${JSON.stringify(prompts)}, expected one session and one notebook key`);
      else note(`studio: the wallet signed ${JSON.stringify(prompts)} (nothing else)`);
      // The card by its content, not by a marker set from the test: a re-render that replaces the card keeps finding it.
      const leaderCard = leaderPage.locator(`[data-testid="open-trade"][data-asset="XLM"]:has([data-testid="position-leg"][data-signal="${seq}"])`);
      const shown = await markCard(leaderPage, '[data-testid="open-trade"][data-asset="XLM"]', seq, 120_000);
      if (!shown) fail(`no open XLM trade with Signal ${seq} in the studio within 2 min, without a reload`);
      if (shown) {
        const text = flat(await leaderCard.innerText());
        for (const want of ["Average entry", "Current price", "Value in vaults now", "Close now"]) if (!text.includes(want)) fail(`the studio card lacks "${want}": ${text.slice(0, 300)}`);
        // The signal is listed once, its private details on its own row. The row is found by its
        // signal number: its text runs "Signal 79" straight into the amount ("Signal 792.0888 USDC"),
        // so a text match on "Signal 79" not followed by a digit never finds it.
        const legRow = leaderCard.locator(`[data-testid="position-leg"][data-signal="${seq}"]`);
        if ((await legRow.count()) !== 1) fail(`the studio card lists Signal ${seq} ${await legRow.count()} times, expected once`);
        const legNote = legRow.locator('[data-testid="leg-note"]');
        await legNote.first().waitFor({ timeout: 30_000 }).catch(() => undefined);
        const notes = flat(await legNote.first().innerText().catch(() => ""));
        if (!new RegExp(`(^|: )${ENTRY_PCT}% of USDC`).test(notes)) fail(`the studio card's details on Signal ${seq}'s row read "${notes}", expected ${ENTRY_PCT}% of USDC`);
        note(`studio card: ${flat(await leaderCard.locator('[data-testid="position-avg-entry"]').innerText())}; ${flat(await leaderCard.locator('[data-testid="position-current-price"]').innerText())}; ${flat(await leaderCard.locator('[data-testid="position-vaults"]').innerText())}`);
      }
      if (!(await leaderPage.evaluate(() => (window as unknown as { __noReload?: number }).__noReload === 1))) fail("the studio reloaded");
      await leaderCard.scrollIntoViewIfNeeded().catch(() => undefined);
      await both(h, leaderPage, where, "exit-3-studio-open-trade");

      // -- 4. follower2 sees the open trade; a guest does not ---------------------------------------------
      where = "exit 4 vault open trade";
      await ownerPage.goto(`${h.baseUrl}/portfolio/${VAULT}`, { waitUntil: "domcontentloaded" });
      await ownerPage.locator('#open-trades [data-testid="unlock-open-trades"]').click({ timeout: 60_000 });
      await ownerPage.locator('#open-trades [data-testid="open-trades-locked"]').waitFor({ state: "detached", timeout: 30_000 }).catch(() => fail("the open trades did not unlock"));
      const vaultCard = ownerPage.locator('#open-trades [data-testid="vault-position"][data-asset="XLM"]');
      await vaultCard.waitFor({ timeout: 90_000 }).catch(() => fail("no open XLM trade on the vault page"));
      await ownerPage.waitForFunction(() => !document.querySelector('#open-trades [data-slot="skeleton"]'), undefined, { timeout: 30_000 }).catch(() => undefined);
      if (await vaultCard.count()) {
        const legs = flat(await vaultCard.locator('[data-testid="position-legs"]').innerText().catch(() => ""));
        if (!new RegExp(`Buy · Signal ${seq}\\b`).test(legs)) fail(`the vault card's trades read "${legs}", without Buy · Signal ${seq}`);
        const avg = flat(await vaultCard.locator('[data-testid="position-avg-entry"]').innerText());
        const cur = flat(await vaultCard.locator('[data-testid="position-current-price"]').innerText());
        if (!/\d\.\d+ USDC per XLM/.test(avg)) fail(`the average entry reads "${avg}"`);
        if (!/\d\.\d+ USDC per XLM/.test(cur)) fail(`the current price reads "${cur}"`);
        note(`vault card: ${avg}; ${cur}; ${flat(await vaultCard.locator('[data-testid="position-held"]').innerText().catch(() => ""))}`);
      }
      await vaultCard.scrollIntoViewIfNeeded().catch(() => undefined);
      await both(h, ownerPage, where, "exit-4-vault-open-trade");

      where = "exit 4 guest vault";
      await guestPage(h, async (guest, requests) => {
        await guest.goto(`${h.baseUrl}/portfolio/${VAULT}`, { waitUntil: "domcontentloaded" });
        await guest.locator('[data-testid="read-only-summary"]').waitFor({ timeout: 60_000 });
        await guest.locator('[data-testid="open-trades-private"]').waitFor({ timeout: 30_000 }).catch(() => fail("the guest does not read the owner-only note"));
        await guest.locator("#history").waitFor({ timeout: 30_000 }).catch(() => undefined);
        await guest.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => undefined);
        await sleep(3_000);
        const noteText = flat(await guest.locator('[data-testid="open-trades-private"]').innerText().catch(() => ""));
        if (!noteText.includes("Open trades are shown only to the vault's owner")) fail(`the guest's note reads "${noteText}"`);
        if (await guest.locator('[data-testid="vault-position"][data-state="open"], [data-testid="exit-now"], [data-testid="unlock-open-trades"]').count()) fail("a guest sees an open trade, Exit now or the owner's unlock");
        const asked = requests.filter((u) => u.includes("positions?state=open"));
        if (asked.length) fail(`the guest page asked for open positions: ${asked.join(", ")}`);
        await guest.setViewportSize({ width: 390, height: 844 });
        await guest.waitForTimeout(300);
        if (await guest.locator('[data-testid="deposit-open"], [data-testid="withdraw-open"], #funds').count()) fail("a guest sees the Funds buttons or card at 390 px");
        await guest.setViewportSize({ width: 1280, height: 900 });
        note(`guest vault page: no open-positions request (${requests.filter((u) => u.startsWith(RELAY)).length} relay requests seen); note "${noteText.slice(0, 60)}…"`);
        await both(h, guest, where, "exit-4-guest-vault");
      });

      // -- 5. follower2 exits now -------------------------------------------------------------------------
      where = "exit 5 exit now";
      const leaderBefore = await relayJson<{ positions: Position[] }>(`/leaders/${leaderAddr}/positions?state=closed`);
      const finishedBefore = leaderBefore.positions.length;
      await vaultCard.locator('[data-testid="exit-now"]').click();
      const dialog = ownerPage.locator('[data-testid="exit-dialog"]');
      await dialog.waitFor();
      if ((await dialog.locator('[data-testid="exit-sell"]').getAttribute("aria-checked")) !== "true") fail("Sell for USDC is not ticked by default");
      if ((await dialog.locator('[data-testid="exit-pause"]').getAttribute("aria-checked")) === "true") fail("Also pause copying is ticked by default");
      const slippage = await readyToSell(ownerPage, async (n) => void (await h.shot(ownerPage, n, { fullPage: false })));
      const shownMin = BigInt((await ownerPage.locator('[data-testid="exit-min-out"]').getAttribute("data-min-out")) || "0");
      note(`exit: slippage ${slippage}, minimum shown ${shownMin} USDC units: "${flat(await ownerPage.locator('[data-testid="exit-min-out"]').innerText())}"`);
      await h.checkA11y(ownerPage, `${where} dialog`);
      await h.shot(ownerPage, "exit-5-dialog-1280", { fullPage: false });

      const xlmBefore = await chain.tokenBalance(xlm, VAULT);
      const walletUsdcBefore = await chain.tokenBalance(usdc, owner);
      const posted = ownerPage.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname === `/vaults/${VAULT}/exits`, { timeout: 4 * TX_TIMEOUT });
      await ownerPage.locator('[data-testid="exit-start"]').click();
      await ownerPage.locator('[data-testid="exit-done"], [data-testid="exit-steps"] [data-testid="tx-failure"]').first().waitFor({ timeout: 4 * TX_TIMEOUT });
      const done = ownerPage.locator('[data-testid="exit-done"]');
      if (!(await done.count())) {
        await h.shot(ownerPage, "exit-5-failed-1280", { fullPage: false });
        throw new Error(`Exit now failed in the UI: ${flat(await dialog.innerText()).slice(0, 500)}`);
      }
      const steps = await dialog.locator('[data-testid="exit-steps"] [data-testid^="tx-"]').evaluateAll((els) => els.map((e) => e.getAttribute("data-testid")));
      if (steps.includes("tx-pause")) fail(`the exit paused copying although the box was not ticked: ${steps.join(", ")}`);
      const res: Response = await posted;
      const body = (await res.json().catch(() => null)) as { exit?: Record<string, unknown>; position?: Position; pending?: boolean; error?: string; code?: string } | null;
      const withdrawTx = String(body?.exit?.withdrawTx ?? res.request().postDataJSON()?.withdrawTx ?? "");
      const saleTx = String(body?.exit?.saleTx ?? res.request().postDataJSON()?.saleTx ?? "");
      note(`exit: POST ${new URL(res.url()).origin}/vaults/${short(VAULT)}/exits -> ${res.status()} ${JSON.stringify({ pending: body?.pending, closedBy: body?.position?.closedBy, resultPct: body?.position?.resultPct, error: body?.error, code: body?.code, exit: body?.exit })}`);
      if (new URL(res.url()).origin !== new URL(RELAY).origin) fail(`the exit was posted to ${new URL(res.url()).origin}, not the relay ${RELAY}`);
      if (res.status() !== 201 && res.status() !== 200) fail(`the relay answered the exit with ${res.status()}: ${JSON.stringify(body)}`);
      if (!/^[0-9a-f]{64}$/.test(withdrawTx) || !/^[0-9a-f]{64}$/.test(saleTx)) fail(`the exit carried ${withdrawTx} / ${saleTx}`);
      note(`exit: withdraw tx ${withdrawTx}; sale tx ${saleTx}`);

      const received = BigInt((await done.getAttribute("data-received")) || "0");
      const minSent = BigInt((await done.getAttribute("data-min-sent")) || "0");
      const vaultXlm = await chain.tokenBalance(xlm, VAULT);
      const walletGain = (await chain.tokenBalance(usdc, owner)) - walletUsdcBefore;
      note(`exit: vault XLM ${xlmBefore} -> ${vaultXlm}; wallet USDC +${walletGain} units (dialog says ${received}, minimum sent ${minSent})`);
      if (vaultXlm !== 0n) fail(`the vault still holds ${vaultXlm} stroops of XLM`);
      if (walletGain < shownMin) fail(`the wallet received ${walletGain}, under the minimum shown (${shownMin})`);
      if (minSent !== shownMin) fail(`the sale asked for ${minSent}, not the minimum shown (${shownMin})`);
      if (received !== walletGain) fail(`the receipt says ${received}, the wallet moved ${walletGain}`);
      if (scValToNative(await chain.read(VAULT, "paused"))) fail("the vault is paused after an exit without 'Also pause copying'");
      const doneText = flat(await done.innerText());
      if (!/into your wallet, not the vault/.test(doneText)) fail(`the receipt reads "${doneText}"`);
      const record = dialog.locator('[data-testid="exit-record"]');
      await dialog.locator('[data-testid="exit-record"]:not([data-state="recording"])').waitFor({ timeout: 60_000 }).catch(() => fail("the dialog never says how recording went"));
      const recState = await record.getAttribute("data-state").catch(() => null);
      const recText = flat(await record.innerText().catch(() => ""));
      note(`exit: dialog record ${recState}: "${recText}"`);
      if (recState !== "recorded") fail(`the dialog says the exit is ${recState}: ${recText}`);
      await h.shot(ownerPage, "exit-5-receipt-1280", { fullPage: false });
      await ownerPage.setViewportSize({ width: 390, height: 844 });
      await ownerPage.waitForTimeout(250);
      await h.checkA11y(ownerPage, `${where} receipt 390px`);
      await h.shot(ownerPage, "exit-5-receipt-390", { fullPage: false });
      await ownerPage.setViewportSize({ width: 1280, height: 900 });
      await ownerPage.waitForTimeout(250);
      await ownerPage.locator('[data-testid="exit-close"]').click();
      await dialog.waitFor({ state: "hidden" });
      const banner = ownerPage.locator('[data-testid="exit-banner"]');
      await banner.waitFor({ timeout: 10_000 }).catch(() => fail("no exit result stays on the page"));
      note(`exit: banner "${flat(await banner.innerText().catch(() => ""))}"`);

      // History: the row of this exit (its sale linked), without a reload; the app looks again at 20 s and 60 s.
      where = "exit 5 history";
      const histRow = ownerPage.locator(`#history [data-testid="finished-row"][data-asset="XLM"]:has(a[href*="${saleTx}"])`);
      const inTime = await histRow.waitFor({ timeout: 150_000 }).then(
        () => true,
        () => false,
      );
      if (!inTime) {
        fail("History does not list the exit (with its sale link) within 2.5 min without a reload");
        await ownerPage.reload({ waitUntil: "domcontentloaded" });
        await histRow.waitFor({ timeout: 60_000 }).catch(() => fail("History does not list the exit after a reload either"));
      }
      if (await histRow.count()) {
        const t = flat(await histRow.innerText());
        note(`history row: "${t}"`);
        if (!t.includes("Exited: sold from your wallet")) fail(`History reads "${t}"`);
        if (/not sold/i.test(t)) fail(`History says "not sold" after a sale: ${t}`);
        if (!/Sold from wallet/.test(t)) fail(`History does not link the wallet sale: ${t}`);
        if (!/[+-]\d+\.\d\d%/.test(t)) fail(`History shows no realized result: ${t}`);
        if (!new RegExp(`Buy`).test(t)) fail(`History does not link the buy: ${t}`);
        await histRow.scrollIntoViewIfNeeded();
      }
      await ownerPage.locator(`#open-trades [data-testid="exit-now"][data-asset="XLM"]`).waitFor({ state: "detached", timeout: 30_000 }).catch(() => fail("Exit now on XLM is still offered after the exit"));
      await both(h, ownerPage, where, "exit-5-history");
      const vaultClosed = await relayJson<{ positions: Position[] }>(`/vaults/${VAULT}/positions?state=closed`);
      const vp = vaultClosed.positions.find((p) => p.exits.some((x) => x.tx === saleTx));
      note(`relay vault position: ${JSON.stringify(vp ? { closedBy: vp.closedBy, entries: vp.entries.map((e) => e.signalSeq), exits: vp.exits.map((x) => ({ via: x.via, tx: x.tx, withdrawTx: x.withdrawTx, sold: x.sold, received: x.received })), avgEntryPrice: vp.avgEntryPrice, avgExitPrice: vp.avgExitPrice, resultPct: vp.resultPct } : null)}`);
      if (!vp) fail("the relay's closed vault positions have no position ended by this sale");
      else {
        if (vp.closedBy !== "owner_exit") fail(`the vault position is closed by ${vp.closedBy}`);
        if (!vp.entries.some((e) => e.signalSeq === seq)) fail(`the vault position has no entry of Signal ${seq}`);
        if (vp.resultPct === null) fail("the vault position has no realized result");
      }

      // -- 6. leader: the open trade is gone; the owner's exit is not the leader's result ---------------------
      where = "exit 6 studio after exit";
      // The studio has stayed open since the publish: does it notice the owner's exit by itself?
      const stale = async () => {
        if (!(await leaderCard.count())) return null;
        return flat(await leaderCard.locator('[data-testid="position-vaults"]').innerText().catch(() => ""));
      };
      let leftAlone: string | null = null;
      for (let i = 0; i < 12; i++) {
        leftAlone = await stale();
        if (leftAlone === null || /left on their own/.test(leftAlone)) break;
        await sleep(5_000);
      }
      if (leftAlone !== null && !/left on their own/.test(leftAlone)) {
        fail(`the studio, left open, still shows the XLM trade of Signal ${seq} as open ("${leftAlone}") 60 s after the owner's exit, while the relay no longer lists it as open (the studio reads its open trades again only after its own jobs or a reload)`);
        await both(h, leaderPage, where, "exit-6-studio-stale-after-exit");
        await leaderPage.reload({ waitUntil: "domcontentloaded" });
        await leaderPage.locator('[data-testid="open-trades"]').waitFor({ timeout: 30_000 });
        if ((await leaderPage.locator('[data-testid="open-trades"]').getAttribute("data-view")) !== "on" && (await leaderPage.locator('[data-testid="unlock-private"]').count())) {
          await leaderPage.locator('[data-testid="unlock-private"]').click();
          await leaderPage.locator('[data-testid="open-trades"][data-view="on"]').waitFor({ timeout: 60_000 }).catch(() => undefined);
        }
        await leaderPage.locator('[data-testid="open-trades"] [role="status"] [data-slot="skeleton"]').waitFor({ state: "detached", timeout: 30_000 }).catch(() => undefined);
        await leaderPage.waitForTimeout(3_000);
        if (await markCard(leaderPage, '[data-testid="open-trade"][data-asset="XLM"]', seq, 1_000)) {
          const line = flat(await leaderCard.locator('[data-testid="position-vaults"]').innerText().catch(() => ""));
          if (!/left on their own/.test(line)) fail(`after a reload the studio still shows the trade of Signal ${seq} as open: "${line}"`);
        } else note("studio: after a reload the trade is no longer open");
      } else note(`studio: without a reload, the trade of Signal ${seq} ${leftAlone === null ? "left Open trades" : `shows "${leftAlone}"`}`);
      const leaderOpen = await relayJson<{ positions: Position[] }>(`/leaders/${leaderAddr}/positions?state=open`, leaderToken);
      const stillOpen = leaderOpen.positions.find((p) => p.entries.some((e) => e.signalSeq === seq));
      const leaderClosed = await relayJson<{ positions: Position[] }>(`/leaders/${leaderAddr}/positions?state=closed`);
      const lp = leaderClosed.positions.find((p) => p.entries.some((e) => e.signalSeq === seq)) ?? stillOpen;
      note(`relay leader position: ${JSON.stringify(lp ? { state: lp.state, vaults: lp.vaults, vaultsOpen: lp.vaultsOpen, exitedByOwner: lp.exitedByOwner, exitedByWithdrawal: lp.exitedByWithdrawal, exits: lp.exits, sold: lp.sold, received: lp.received, avgExitPrice: lp.avgExitPrice, resultPct: lp.resultPct } : null)}`);
      note(`leader finished trades (public): ${finishedBefore} before the exit, ${leaderClosed.positions.length} after`);
      if (!lp) fail(`the relay has no leader position with Signal ${seq}`);
      else {
        if ((lp.exitedByOwner ?? 0) < 1) fail(`the leader position does not count the vault as exitedByOwner: ${lp.exitedByOwner}`);
        if (lp.exits.some((x) => x.via === "wallet" || x.signalSeq === null)) fail("the owner's wallet sale is among the leader's exits");
        if (stillOpen) {
          if ((lp.vaultsOpen ?? 0) >= (lp.vaults ?? 0)) fail(`the leader position is open with every vault still in it (${lp.vaultsOpen} of ${lp.vaults})`);
        } else {
          if (lp.vaults === lp.exitedByOwner! + (lp.exitedByWithdrawal ?? 0) && lp.resultPct !== null) fail(`every vault left on its own, yet the leader position has a result ${lp.resultPct}%`);
          if (lp.vaults === lp.exitedByOwner && (lp.sold !== "0" || lp.received !== "0")) fail(`the leader's sold/received count the owner's sale: ${lp.sold} / ${lp.received}`);
        }
      }
      // The studio's History: a trade a close ended is a finished row; one every follower left on their own is in the collapsed line.
      const byFollowers = !stillOpen && lp?.endedBy === "followers";
      const studioRow = leaderPage.locator('[data-testid="trade-history"] [data-testid="finished-row"]').filter({ has: leaderPage.locator('[data-testid="finished-signals"]', { hasText: new RegExp(`\\b${seq}\\b`) }) });
      if (byFollowers) {
        await expectEndedByFollowers(leaderPage, '[data-testid="trade-history"]', seq, "the studio's History", fail, note);
        if (await studioRow.count()) fail(`the studio's History lists the trade of Signal ${seq}, which every follower left on their own, among the finished trades`);
      } else if (!stillOpen) {
        await studioRow.first().waitFor({ timeout: 60_000 }).catch(() => fail(`the studio's History does not list the trade of Signal ${seq}`));
        if (await studioRow.count()) note(`studio history row: "${flat(await studioRow.first().innerText())}"`);
      }
      await both(h, leaderPage, where, "exit-6-studio-after-exit");

      where = "exit 6 public profile";
      await guestPage(h, async (guest, requests) => {
        await guest.goto(`${h.baseUrl}/leaders/${leaderAddr}`, { waitUntil: "domcontentloaded" });
        await guest.locator('[data-testid="leader-stats"]').waitFor({ timeout: 60_000 });
        await guest.locator('[data-testid="trade-list"]').waitFor({ timeout: 60_000 });
        await guest.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => undefined);
        await sleep(2_000);
        const asked = requests.filter((u) => u.includes("positions?state=open"));
        if (asked.length) fail(`the public profile asked for open positions: ${asked.join(", ")}`);
        if (await guest.locator('[data-testid="leader-position"][data-state="open"], [data-testid="open-trade"]').count()) fail("the public profile shows an open trade");
        const detail = await relayJson<Record<string, unknown>>(`/leaders/${leaderAddr}`);
        if ("holdings" in detail) fail("the public leader record carries holdings");
        const row = guest.locator('[data-testid="finished-row"]').filter({ has: guest.locator('[data-testid="finished-signals"]', { hasText: new RegExp(`\\b${seq}\\b`) }) });
        if (stillOpen) {
          if (await row.count()) fail(`the public profile lists the trade of Signal ${seq} as finished while it is open`);
        } else if (byFollowers) {
          if (await guest.locator('[data-testid="ended-by-followers"]').count()) fail("the public profile folds the trades followers ended (it shows finished trades' results only)");
          if (await row.count()) fail(`the public profile lists the trade of Signal ${seq}, which every follower left on their own, among the finished trades`);
          const counted = (detail as { finishedTrades?: unknown; endedByFollowers?: unknown });
          note(`relay leader counts: finishedTrades ${String(counted.finishedTrades)}, endedByFollowers ${String(counted.endedByFollowers)}`);
        } else {
          await row.first().waitFor({ timeout: 30_000 }).catch(() => fail(`the public profile does not list the finished trade of Signal ${seq}`));
          if (await row.count()) {
            const t = flat(await row.first().innerText());
            note(`profile row: "${t}"`);
            if (/[+-]\d+\.\d\d%/.test(t)) fail(`the public profile shows a result for a trade every follower left on their own: "${t}"`);
            if (!/Exited by followers/.test(t)) fail(`the public profile row does not say the followers exited: "${t}"`);
            await row.first().scrollIntoViewIfNeeded();
          }
        }
        note(`profile: finished count "${flat(await guest.locator('[data-testid="finished-count"]').innerText().catch(() => "?"))}", ${requests.filter((u) => u.includes("/positions")).length} positions request(s), none open`);
        await both(h, guest, where, "exit-6-public-profile");
      });
    } finally {
      // -- 7. leave the vault unpaused with no pending owner ----------------------------------------------
      where = "exit 7 cleanup";
      if (scValToNative(await retry(() => chain.read(VAULT, "paused")))) {
        await chain.invoke(owner, ownerSigner, VAULT, "unpause").catch((e) => fail(`unpause failed: ${String(e)}`));
        note("cleanup: unpaused the vault (in Node)");
      }
      if (await chain.pendingOwner(VAULT).catch(() => null)) {
        await chain.cancelOwner(owner, ownerSigner, VAULT).catch((e) => fail(`cancelling the pending owner failed: ${String(e)}`));
        note("cleanup: cancelled a pending owner (in Node)");
      }
      const paused = scValToNative(await retry(() => chain.read(VAULT, "paused"))) as boolean;
      const pending = await retry(() => chain.pendingOwner(VAULT)).catch(() => "unknown");
      const xlmLeft = await retry(() => chain.tokenBalance(xlm, VAULT));
      note(`end state: paused ${paused}, pending owner ${pending ?? "none"}, vault XLM ${xlmLeft}, vault USDC ${await retry(() => chain.tokenBalance(usdc, VAULT))}`);
      if (paused || pending) fail("the vault is not left unpaused with no pending owner");
      await leaderCtx.close();
      await ownerCtx.close();
      console.log(`\n  exit journey summary:\n${report.map((s) => `    - ${s}`).join("\n")}`);
    }
  },
};

// -- helpers ------------------------------------------------------------------------------------

/**
 * Under `scope`: the collapsed "N trades ended when followers exited on their own" line (waited for
 * without a reload), opened, with an item naming Signal `seq` and no result.
 */
async function expectEndedByFollowers(page: Page, scope: string, seq: number, what: string, fail: (m: string) => void, note: (m: string) => void) {
  const line = page.locator(`${scope} [data-testid="ended-by-followers"]`);
  if (!(await line.first().waitFor({ timeout: 60_000 }).then(() => true, () => false))) return fail(`${what} has no "ended when followers exited on their own" line`);
  const toggle = line.first().locator('[data-testid="ended-by-followers-toggle"]');
  const text = flat(await toggle.innerText().catch(() => ""));
  if (!/^\d+ trades? ended when followers exited on their own$/.test(text)) fail(`${what}'s followers line reads "${text}"`);
  if ((await toggle.getAttribute("aria-expanded")) !== "false") fail(`${what}'s followers line is not collapsed`);
  await toggle.click();
  const item = line.first().locator('[data-testid="ended-by-followers-item"]').filter({ hasText: new RegExp(`\\b${seq}\\b`) });
  if (!(await item.first().waitFor({ timeout: 10_000 }).then(() => true, () => false))) return fail(`${what}'s followers line does not name Signal ${seq}`);
  const t = flat(await item.first().innerText());
  if (/[+-]\d+\.\d\d%/.test(t)) fail(`${what} shows a result for a trade every follower left on their own: "${t}"`);
  note(`${what}: "${text}"; item "${t}"`);
}

/** Testnet RPC reads fail now and then ("fetch failed"): try three times. */
async function retry<T>(fn: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= 2) throw e;
      await sleep(3_000);
    }
  }
}

/**
 * Wait until a card matching `selector` lists Signal `seq` among its legs (the leg's first span,
 * "Buy · Signal N": the whole leg's `textContent` runs into the amount), and mark it `data-e2e-signal`.
 */
async function markCard(page: Page, selector: string, seq: number, timeout: number): Promise<boolean> {
  // A string, not a function: tsx may add `__name` helpers that do not exist in the page.
  const probe = `(() => {
    for (const card of Array.from(document.querySelectorAll(${JSON.stringify(selector)}))) {
      const firsts = Array.from(card.querySelectorAll('[data-testid="position-leg"]')).map((l) => (l.querySelector("span") || l).textContent || "");
      if (firsts.some((t) => /Signal ${seq}(?![0-9])/.test(t))) {
        card.setAttribute("data-e2e-signal", "${seq}");
        return true;
      }
    }
    return false;
  })()`;
  return page.waitForFunction(probe, undefined, { timeout, polling: 1_000 }).then(
    () => true,
    () => false,
  );
}

/** The two wallets, read from the wallets file. Never printed. */
function loadWallets(): { leader: Keypair; follower: Keypair } {
  const file = process.env.E2E_WALLETS ?? join(homedir(), ".sigmax-loadtest", "e2e-wallets.json");
  try {
    const w = JSON.parse(readFileSync(file, "utf8")) as Record<string, string>;
    return { leader: Keypair.fromSecret(w.leader!), follower: Keypair.fromSecret(w.follower2!) };
  } catch {
    throw new Error(`could not read the "leader" and "follower2" wallets from ${file}`);
  }
}

/** A 1280 px browser whose wallet is `kp` (signed in Node through the harness's bridge). */
async function walletContext(h: Harness, kp: Keypair): Promise<BrowserContext> {
  const ctx = await h.browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce", deviceScaleFactor: 1 });
  await installWalletBridge(ctx, kp, undefined, (m) => h.signedMessages.push(m.split("\n")[0] ?? ""));
  return ctx;
}

/** A guest browser (no wallet), with every request URL it makes; closed afterwards. */
async function guestPage(h: Harness, fn: (page: Page, requests: string[]) => Promise<void>) {
  const ctx = await h.context(1280, { wallet: false });
  const requests: string[] = [];
  try {
    const page = await h.page(ctx, () => "exit guest");
    page.on("request", (r) => requests.push(r.url()));
    await fn(page, requests);
  } finally {
    await ctx.close();
  }
}

async function relayJson<T>(path: string, token?: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const res = await fetch(`${RELAY}${path}`, {
    method: init?.method ?? "GET",
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(init?.body !== undefined ? { "content-type": "application/json" } : {}) },
    body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  if (!res.ok) throw new Error(`relay ${init?.method ?? "GET"} ${path}: ${res.status} ${(await res.text()).slice(0, 200)}`);
  return (await res.json()) as T;
}

/** A relay session for `kp`, signed in Node (SEP-53), for the journey's own reads. */
async function nodeSession(kp: Keypair): Promise<string> {
  const a = kp.publicKey();
  const c = await relayJson<{ message: string }>(`/sessions/${a}/challenge`, undefined, { method: "POST", body: {} });
  if (!c.message.startsWith("Sigmax session")) throw new Error("the relay's challenge does not start with 'Sigmax session'");
  const signature = Buffer.from(kp.signMessage(c.message)).toString("base64");
  return (await relayJson<{ token: string }>(`/sessions/${a}`, undefined, { method: "POST", body: { message: c.message, signature } })).token;
}

/** The vault's buys in the last 24 hours, as the relay knows them (closed and open positions). */
async function recentBuys(ownerToken: string): Promise<number> {
  const since = Date.now() - DAY * 1000 - 5 * 60_000;
  const closed = await relayJson<{ positions: Position[] }>(`/vaults/${VAULT}/positions?state=closed`);
  const open = await relayJson<{ positions: Position[] }>(`/vaults/${VAULT}/positions?state=open`, ownerToken);
  return [...closed.positions, ...open.positions].flatMap((p) => p.entries).filter((e) => Date.parse(e.at) >= since).length;
}

/** The signal number of `commitment`, once the relay has indexed it. */
async function signalSeq(leader: string, commitment: string): Promise<number> {
  for (let i = 0; i < 40; i++) {
    const d = await relayJson<{ recentSignals: { commitment: string; seq: number }[] }>(`/leaders/${leader}`);
    const s = d.recentSignals.find((x) => x.commitment === commitment);
    if (s) return s.seq;
    await sleep(3_000);
  }
  throw new Error(`the relay never listed the signal ${commitment}`);
}

/** In the open exit dialog: wait for the minimum and the quote; widen the slippage while the pool pays less. Returns the slippage chosen. */
async function readyToSell(page: Page, shot: (name: string) => Promise<void>): Promise<string> {
  const minLine = page.locator('[data-testid="exit-min-out"]');
  await page.waitForFunction(() => !!document.querySelector('[data-testid="exit-min-out"]')?.getAttribute("data-min-out"), undefined, { timeout: 30_000 });
  await page.locator('[data-testid="exit-quote"]').waitFor({ timeout: 30_000 });
  let chosen = "1% (default)";
  for (const bps of [200, 300]) {
    if (!(await page.locator('[data-testid="exit-quote-short"]').count())) break;
    const before = await minLine.getAttribute("data-min-out");
    console.log(`  exit: the pool quotes under the minimum; choosing ${bps / 100}%`);
    if (bps === 200) await shot("exit-5-dialog-quote-short-1280");
    await page.locator(`[data-testid="exit-slippage-${bps}"]`).click();
    await page.waitForFunction((d) => document.querySelector('[data-testid="exit-min-out"]')?.getAttribute("data-min-out") !== d, before, { timeout: 10_000 });
    await page.waitForTimeout(1_000);
    chosen = `${bps / 100}%`;
  }
  if (await page.locator('[data-testid="exit-quote-short"]').count()) throw new Error("the pool quotes under the minimum even at 3% slippage; not selling");
  return chosen;
}

/** Wait for the page's transaction stepper to settle for `action`; throw the page's message if it failed. Returns the hash. */
async function waitTx(page: Page, action: string): Promise<string> {
  const sel = (state: string) => `[data-testid="tx-status"][data-action="${action}"][data-state="${state}"]`;
  await page.locator(`${sel("confirmed")}, ${sel("failed")}`).first().waitFor({ timeout: TX_TIMEOUT });
  if (await page.locator(sel("failed")).count()) throw new Error(`${action} failed in the UI: ${flat(await page.locator(sel("failed")).innerText()).slice(0, 400)}`);
  return (await page.locator(sel("confirmed")).getAttribute("data-hash")) ?? "?";
}

/** Screenshot at 1280, then at 390 with the phone checks, then back to 1280. */
async function both(h: Harness, page: Page, where: string, name: string) {
  await page.mouse.move(0, 0);
  await h.checkA11y(page, `${where} 1280px`);
  await h.shot(page, `${name}-1280`);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(300);
  await h.checkNoSideScroll(page, `${where} 390px`);
  await h.checkA11y(page, `${where} 390px`);
  await h.shot(page, `${name}-390`);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.waitForTimeout(250);
}

async function expectText(h: Harness, page: Page, where: string, selector: string, re: RegExp) {
  const text = flat(await page.locator(selector).innerText().catch(() => ""));
  if (!re.test(text)) h.fail(where, `${selector} shows "${text}", expected ${re}`);
}

const short = (s: string) => `${s.slice(0, 4)}…${s.slice(-4)}`;

/** 7-decimal base units, 4 decimals. */
function fmt(v: bigint): string {
  return `${v / UNIT}.${(v % UNIT).toString().padStart(7, "0").slice(0, 4)}`;
}
