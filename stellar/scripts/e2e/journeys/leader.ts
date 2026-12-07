/**
 * The leader's journey. Two parts:
 *
 * 1. Mocked record and trades (`page.route`), real session and notebook, with a fresh throwaway
 *    leader: a new Testnet account, funded by Friendbot on every run, that commits one signal from
 *    Node first (the relay keeps a notebook only for an address with a signal on-chain) and is
 *    known to the relay before any browser opens. The demo leader is never used here, so its
 *    public record gets no signal from this part (checked against the relay when
 *    `E2E_WALLET_SECRET` names it). The studio in a browser with no stored signals, against a
 *    mocked record of 250 signals, 2 vaults following, both holding XLM, a verified domain, and one
 *    open XLM trade. The relay's access rules are mirrored: the record's `holdings`, the job's
 *    amounts and the open trades are served only with the leader's `Authorization`. Checks the
 *    locked view, then unlocks with a real session against the relay: the open trade's card
 *    ("If closed now" from the real pool's quote, checked against the pool from Node; the change at
 *    the Reflector price; average entry, current price, value, vaults), "Partial close", and "Close
 *    now": the dialog; cancelling publishes nothing; confirming publishes a full close (a real
 *    commit; the job mocked: one vault sold, one held nothing, shown neutral) and the card reads
 *    "Closing" with no action until the mocked index has read the sell, then leaves without a
 *    reload. Then the record layout, two closes from the form (real commits): one leaves a paused
 *    vault holding XLM (no "Close again": the follower paused copying), one leaves a vault holding
 *    XLM after the pool's depth ran out ("Close again", its dialog and focus). An entry from the
 *    form appears in Open trades without a reload, with its private details on its row; Lock hides
 *    every detail. A fresh browser: one unlock shows the details from the relay's notebook; then a
 *    follower exits on their own (the mocked index drops the trade) while that page is in the
 *    background: the trade leaves Open trades and History says "1 trade ended when followers
 *    exited on their own", without a reload. Last, a browser holding a note locally: hidden before
 *    the session, shown once the trades open with the notebook key declined.
 * 2. Live Testnet, with the demo leader (`E2E_WALLET_SECRET`): publish an entry (XLM/USDC, 10%),
 *    sign the commit through the bridge, wait for the relay's job to reach a final state with every
 *    vault's outcome shown, then publish a full close from a second browser that never sent
 *    anything, copy the share link, and open /network and its Contracts tab. One screenshot per step
 *    at 1280 and 390 px.
 *
 *   E2E_JOURNEYS=leader RELAY_URL=<the relay the app uses> E2E_WALLET_SECRET=<demo leader> pnpm e2e:web
 *
 * `E2E_LEADER_MOCKED_ONLY=1` runs part 1 only (it needs no secret then, and commits only from the
 * throwaway leader).
 *
 * The outcome per vault in part 2 depends on the relay's enclave (with no enclave every job ends
 * `failed`): the journey asserts that the page reaches a final state and shows each vault's outcome.
 */

import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { Chain, keypairSigner, prepareSignal } from "@sigmax/stellar-client";
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import type { BrowserContext, Page, Request } from "playwright-core";

import { fundWithFriendbot, loadDeployment } from "../../lib.js";
import { expandSection, installWalletBridge, openTab, shareCardCounts, stubLeaderRole, ticketSubmitProblem, type Harness, type Journey, type Width } from "../harness.js";

/** The relay the app reads (its index is asked directly for the leaders' signal counts). */
const RELAY = (process.env.RELAY_URL ?? "http://127.0.0.1:8788").replace(/\/$/, "");

/** Commit, relay pick-up, up to two re-posts: generous, the relay polls Testnet. */
const RUN_TIMEOUT = 10 * 60_000;

/** The XLM token contract of the Testnet deployment (the relay keys `holdings` by contract id). */
const XLM_TOKEN = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
const USDC_TOKEN = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
const MOCK_DOMAIN = "trading-desk.long-domain-name.io";

export const leaderJourney: Journey = {
  name: "leader",
  description: "studio with a throwaway leader: locked and unlocked trades, Close now, the private notebook across browsers, record layout; then publish an entry and a close on Testnet as the demo leader",
  optIn: true,
  async run(h) {
    const mockedOnly = process.env.E2E_LEADER_MOCKED_ONLY === "1";
    if (!mockedOnly && !process.env.E2E_WALLET_SECRET) throw new Error("the live part signs as the demo leader on Testnet: set E2E_WALLET_SECRET to it, or E2E_LEADER_MOCKED_ONLY=1");
    // The demo leader's public record must not change during the mocked part.
    const demo = process.env.E2E_WALLET_SECRET ? h.wallet.publicKey() : null;
    const demoBefore = demo ? await signalCount(demo) : null;
    await mockedStudio(h);
    if (demo && demoBefore !== null) {
      const after = await signalCount(demo);
      if (after !== demoBefore) h.fail("leader mocked", `the demo leader's signal count moved ${demoBefore} -> ${after} during the mocked part (did something else publish as it meanwhile?)`);
      else console.log(`  demo leader ${demo.slice(0, 4)}…${demo.slice(-4)}: ${after} signals before and after the mocked part`);
    }
    if (!mockedOnly) await liveStudio(h);
  },
};

/** A leader's signal count as the relay's index has it; null when the relay does not answer. */
async function signalCount(address: string): Promise<number | null> {
  try {
    const res = await fetch(`${RELAY}/leaders/${address}`);
    if (!res.ok) return null;
    return ((await res.json()) as { signals?: number }).signals ?? null;
  } catch {
    return null;
  }
}

/**
 * A fresh Testnet leader for the mocked part: funded by Friendbot, one sealed entry committed from
 * Node (never posted to the relay, so no vault copies it), and known to the relay's index before
 * any browser opens (the relay keeps a notebook only for an address with a signal on-chain).
 */
async function throwawayLeader(): Promise<Keypair> {
  const leader = Keypair.random();
  await fundWithFriendbot(leader.publicKey());
  const chain = new Chain(loadDeployment());
  const key = await chain.enclaveEncryptionKey();
  if (!key) throw new Error("no enclave key in the Enclave Registry: cannot seal the throwaway leader's first signal");
  const sealed = prepareSignal({ kind: "entry", leader: leader.publicKey(), base: "XLM", quote: "USDC", sizeBps: 1_000 }, key);
  await chain.commitSignal(leader.publicKey(), keypairSigner(leader), sealed);
  const until = Date.now() + 120_000;
  while (Date.now() < until) {
    if (((await signalCount(leader.publicKey())) ?? 0) >= 1) return leader;
    await new Promise((r) => setTimeout(r, 3_000));
  }
  throw new Error(`the relay at ${RELAY} did not index the throwaway leader's first signal within 2 min`);
}

/** A browser context whose wallet is `wallet` (signing in Node, through the harness's bridge). */
async function walletContext(h: Harness, wallet: Keypair, width: Width = 1280): Promise<BrowserContext> {
  const ctx = await h.browser.newContext({ viewport: { width, height: width === 1280 ? 900 : 844 }, reducedMotion: "reduce", deviceScaleFactor: 1 });
  await installWalletBridge(ctx, wallet, undefined, (m) => h.signedMessages.push(m.split("\n")[0] ?? ""));
  return ctx;
}

// -- part 1: mocked record and trades --------------------------------------------------------------

/** A Testnet factory vault that held XLM when this journey was written: the vault that "did not sell" a close, so "Close again" shows. */
const HOLDER_VAULT = "CBCVNXUMFAUKWE76NYQW3GHJ7XY5SE6JHLNN2IHITBM3K7K6A2BTOSB3";

/** How long after a job is done the mocked index counts its swaps (the relay's index lags the job). */
const INDEX_LAG_MS = 8_000;

/** What a posted signal does in the mock: the journey says it before publishing (the signal itself is sealed). */
interface Plan {
  kind: "entry" | "close";
  /** `own`: the request carries the leader's token (amounts and transactions are shown). */
  results: (own: boolean) => Record<string, unknown>[];
  /** Vaults that traded. */
  copied: number;
}

/** What the mocked relay knows, shared by every browser of part 1. */
interface MockState {
  /** Commitments posted, oldest first; signal numbers 251, 252, … */
  committed: string[];
  plans: Map<string, Plan>;
  /** When each job was first answered `done`. */
  doneAt: Map<string, number>;
  /** The plan for the next posted signal. */
  next: Plan | null;
  /** Every follower left the open trade on their own (Exit now): the mocked index ends it, not a close. */
  ownerExited?: boolean;
  /** Signals the mocked index counts that no studio in this journey sent (another device). */
  elsewhere?: number;
}

/** True when the request carries a session token (the mocks only check that one is sent; the relay checks it). */
const authed = (req: Request) => /^Bearer v1\./.test(req.headers()["authorization"] ?? "");

const vaultId = () => StrKey.encodeContract(randomBytes(32));
const SOLD_VAULT = vaultId();
const EMPTY_VAULT = vaultId();
const txHash = () => randomBytes(32).toString("hex");

const PLANS = {
  /** Close now: one vault sells all its XLM, one held none. */
  closeAll: (): Plan => ({
    kind: "close",
    copied: 1,
    results: (own) => [
      own
        ? { vault: SOLD_VAULT, status: "submitted", attempts: 1, tx: txHash(), tokenIn: XLM_TOKEN, tokenOut: USDC_TOKEN, amountIn: "167238000", amountOut: "18911000" }
        : { vault: SOLD_VAULT, status: "submitted", attempts: 1 },
      { vault: EMPTY_VAULT, status: "skipped", reason: "no_balance", attempts: 1 },
    ],
  }),
  /** A close from the form: one vault sells, one is paused and still holds XLM (a real vault, read on-chain). */
  closeLeavesHolder: (): Plan => ({
    kind: "close",
    copied: 1,
    results: (own) => [
      own
        ? { vault: SOLD_VAULT, status: "submitted", attempts: 1, tx: txHash(), tokenIn: XLM_TOKEN, tokenOut: USDC_TOKEN, amountIn: "10000000", amountOut: "1190000" }
        : { vault: SOLD_VAULT, status: "submitted", attempts: 1 },
      { vault: HOLDER_VAULT, status: "skipped", reason: "paused", attempts: 1 },
    ],
  }),
  /** A second close from the form: the pool's depth ran out before the same holder sold (a reason that can change, so "Close again"). */
  closeRetry: (): Plan => ({
    kind: "close",
    copied: 0,
    results: () => [{ vault: HOLDER_VAULT, status: "skipped", reason: "pool_depth", attempts: 1 }],
  }),
  /** An entry from the form: one vault buys XLM. */
  entry: (): Plan => ({
    kind: "entry",
    copied: 1,
    results: (own) => [
      own
        ? { vault: SOLD_VAULT, status: "submitted", attempts: 1, tx: txHash(), tokenIn: USDC_TOKEN, tokenOut: XLM_TOKEN, amountIn: "19884000", amountOut: "166363000" }
        : { vault: SOLD_VAULT, status: "submitted", attempts: 1 },
    ],
  }),
};

/** The commitments whose swaps the mocked index has counted (`INDEX_LAG_MS` after their job was done). */
const indexed = (state: MockState, now = Date.now()) => state.committed.filter((c) => (state.doneAt.get(c) ?? Infinity) + INDEX_LAG_MS <= now);
/** `copiedTrades` as the mocked index counts it. */
const copiedCount = (state: MockState) => 7 + indexed(state).reduce((n, c) => n + (state.plans.get(c)?.copied ?? 0), 0);

async function mockedStudio(h: Harness) {
  const state: MockState = { committed: [], plans: new Map(), doneAt: new Map(), next: null };
  const leader = await throwawayLeader();
  const address = leader.publicKey();
  console.log(`  throwaway leader ${address.slice(0, 4)}…${address.slice(-4)} (Friendbot-funded, 1 signal indexed)`);
  const ctx = await walletContext(h, leader);
  let where = "leader mocked";
  const page = await h.page(ctx, () => where);
  await mockRelay(ctx, address, state);
  await mockJob(ctx, state);

  // Locked: the record without holdings, no open trades, one button for the whole private view.
  where = "leader mocked locked";
  await page.goto(`${h.baseUrl}/studio`, { waitUntil: "domcontentloaded" });
  await page.locator('[data-testid="publish-form"]').waitFor({ timeout: 30_000 });
  await page.locator('[data-testid="leader-stats"]').waitFor({ timeout: 30_000 });
  if (await page.evaluate((a) => localStorage.getItem(`sigmax.signals.${a}`) ?? localStorage.getItem(`sigmax.notes.${a}`), address)) {
    h.fail(where, "this browser was expected to hold no sent signals or notes");
  }
  await page.locator('[data-testid="trades-locked"]').waitFor({ timeout: 15_000 }).catch(() => h.fail(where, "the open trades are not locked before the session"));
  await expectText(h, page, where, '[data-testid="unlock-private"]', /^Unlock my private view$/);
  await expectText(h, page, where, '[data-testid="unlock-explainer"]', /Your wallet asks twice\. Neither moves funds/);
  if (await page.locator('[data-testid="notebook-unlock"]').count()) h.fail(where, "a second unlock button shows while the private view is locked");
  if (await page.locator('[data-testid="open-trade"]').count()) h.fail(where, "open trades show before the session");
  await page.locator('[data-testid="kind-close"]').click();
  if (await page.locator('[data-testid="holding-count"]').count()) h.fail(where, "the close form counts holders without the leader's session (the relay serves holdings to the leader only)");
  await page.locator('[data-testid="kind-entry"]').click();
  // At a window 600 px high, the publish button can be scrolled into view inside the ticket column.
  const ticketProblem = await ticketSubmitProblem(page);
  if (ticketProblem) h.fail(`${where} 1280x600`, ticketProblem);
  await both(h, page, where, "leader-mocked-locked");

  // One unlock: two signatures in a row (the session, then the notebook key), real relay.
  where = "leader mocked unlock";
  const signedBefore = h.signedMessages.length;
  await page.locator('[data-testid="unlock-private"]').click();
  await page.locator('[data-testid="open-trades"][data-view="on"]').waitFor({ timeout: 45_000 }).catch(() => undefined);
  const unlockError = await page.locator('[data-testid="unlock-error"]').innerText().catch(() => "");
  if (unlockError) throw new Error(`the private view did not open: ${unlockError}`);
  const prompts = h.signedMessages.slice(signedBefore);
  if (prompts.length !== 2 || !/^Sigmax (leader )?session$/.test(prompts[0] ?? "") || prompts[1] !== "Sigmax notebook key v1") {
    h.fail(where, `one unlock asked the wallet for ${JSON.stringify(prompts)}, expected the session then the notebook key`);
  }
  const stored = await page.evaluate((a) => JSON.parse(sessionStorage.getItem(`sigmax.session.${a}`) ?? "null") as { token?: string } | null, address);
  if (!stored?.token?.startsWith("v1.")) h.fail(where, "the relay's session token is not kept for this tab");
  await expectText(h, page, where, '[data-testid="private-view-status"]', /Private view on/);
  if ((await page.locator('[data-testid="lock-trades"]').count()) !== 1) h.fail(where, "there is not exactly one Lock");
  await expectText(h, page, where, '[data-testid="notebook-bar"]', /Your notebook is open/);
  const card = page.locator('[data-testid="open-trade"][data-asset="XLM"]');
  await card.waitFor({ timeout: 30_000 });
  await expectText(h, page, where, '[data-testid="open-trade"] [data-testid="position-avg-entry"]', /0\.1196/);
  await expectText(h, page, where, '[data-testid="open-trade"] [data-testid="position-current-price"]', /0\.125/);
  await expectText(h, page, where, '[data-testid="open-trade"] [data-testid="position-result"]', /\+4\.51%/);
  await expectText(h, page, where, '[data-testid="open-trade"] [data-testid="position-value"]', /20\.903 USDC/);
  if (await page.locator('[data-testid="position-holding-vaults"]').count()) h.fail(where, "the card still shows the snapshot's 'Vaults holding XLM now' beside 'Vaults still in it'");
  await expectIfClosedNow(h, page, where);
  await expectText(h, page, where, '[data-testid="history-fee-note"]', /Results include the pool's 1% fee on each buy and each sell/);
  await page.locator('[data-testid="kind-close"]').click();
  await expectText(h, page, where, '[data-testid="holding-count"]', /Followers' vaults holding XLM\s*2/);
  await expectText(h, page, where, '[data-testid="close-open-trade"]', /You have an open XLM trade: to sell all of it, use Close now under Open trades/);
  await expectText(h, page, where, '[data-testid="close-help"]', /Size and daily limits never block a sell\. A vault that is paused, past its copying period, or outside its price band does not sell\./);
  await page.locator('[data-testid="kind-entry"]').click();
  await both(h, page, where, "leader-mocked-open-trades");

  // Phones: with an open trade, "Your trades" comes before the form, in the DOM too (tab order), and
  // "Who sees what" is a closed disclosure; on a wide screen it is the open panel beside the form.
  where = "leader mocked phone order";
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(300);
  const tradesBefore = await page.evaluate(() => {
    const t = document.querySelector('[data-testid="open-trades"]');
    const f = document.querySelector('[data-testid="publish-form"]');
    return !!t && !!f && !!(t.compareDocumentPosition(f) & Node.DOCUMENT_POSITION_FOLLOWING);
  });
  if (!tradesBefore) h.fail(where, "on a phone, the open trades do not come before the publish form");
  if (!(await page.locator('[data-testid="sealed-preview"][data-collapsible]').count())) h.fail(where, "on a phone, Who sees what is not a disclosure");
  if ((await page.locator('[data-testid="sealed-preview-toggle"]').getAttribute("aria-expanded")) !== "false") h.fail(where, "on a phone, Who sees what is open for a leader with signals");
  await h.checkNoSideScroll(page, where);
  await h.shot(page, "leader-mocked-phone-trades-first-390");
  // The trades come first, so the dock offers New signal: it brings the form into view with its first control in focus.
  await page.locator('[data-testid="bottom-dock"] [data-testid="new-signal"]').waitFor({ timeout: 5_000 }).catch(() => h.fail(where, "New signal is not in the dock while the trades come first"));
  if ((await page.locator('[data-testid="new-signal"]').count()) !== 1) h.fail(where, "New signal is not mounted exactly once");
  await page.locator('[data-testid="new-signal"]').click();
  await page.waitForTimeout(600);
  const fromNew = await page.evaluate(() => document.activeElement?.getAttribute("data-testid"));
  if (fromNew !== "kind-entry") h.fail(where, `New signal put focus on ${fromNew}, expected the form's first control`);
  await expectInView(h, page, where, '[data-testid="publish-form"] [data-testid="kind-entry"]', "the form's first control after New signal");
  // Partial close on a phone: still the form, scrolled to, with the share in focus (above the dock).
  await page.locator('[data-testid="partial-close"]').click();
  await page.waitForTimeout(600);
  const partialPhone = await page.evaluate(() => document.activeElement?.getAttribute("data-testid"));
  if (partialPhone !== "close-pct") h.fail(where, `on a phone, Partial close put focus on ${partialPhone}, expected close-pct`);
  await expectInView(h, page, where, '[data-testid="close-pct"]', "the share after Partial close");
  await page.locator('[data-testid="kind-entry"]').click();
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.waitForTimeout(300);
  // Wide: Who sees what is a folded disclosure for a leader with signals; its software-mode note shows anyway.
  where = "leader mocked who sees what";
  if (!(await page.locator('[data-testid="sealed-preview"][data-collapsible]').count())) h.fail(where, "on a wide screen, Who sees what is not a disclosure");
  if ((await page.locator('[data-testid="sealed-preview-toggle"]').getAttribute("aria-expanded")) !== "false") h.fail(where, "on a wide screen, Who sees what is open for a leader with signals");
  if (!(await page.locator('[data-testid="software-mode-note"]').isVisible())) h.fail(where, "the software-mode note is hidden while Who sees what is folded");
  if (await page.locator('[data-testid="new-signal"]').count()) h.fail(where, "New signal shows on a wide screen, where the ticket is always beside the trades");
  await expandSection(page, "sealed-preview");
  await expectText(h, page, where, '[data-testid="sealed-preview"]', /Trade Buy XLM with USDC.*Size 10%.*Take profit \(recorded only\) Not set/);
  await page.locator('[data-testid="sealed-preview-toggle"]').click();

  // Partial close: the publish form, as a partial close of XLM, with its share in focus.
  where = "leader mocked partial";
  await card.scrollIntoViewIfNeeded();
  await page.locator('[data-testid="partial-close"]').click();
  await page.waitForTimeout(400);
  if ((await page.locator('[data-testid="kind-close"]').getAttribute("aria-pressed")) !== "true") h.fail(where, "Partial close did not switch the form to a close");
  if ((await page.locator('[data-testid="close-partial"]').getAttribute("aria-pressed")) !== "true") h.fail(where, "Partial close did not pick Partial close");
  const focused = await page.evaluate(() => document.activeElement?.getAttribute("data-testid"));
  if (focused !== "close-pct") h.fail(where, `the share is not in focus after Partial close (focus on ${focused})`);
  await page.locator('[data-testid="kind-entry"]').click();

  // Close now: the dialog says what it does; cancelling sends nothing and gives focus back.
  where = "leader mocked close now";
  await card.scrollIntoViewIfNeeded();
  await page.locator('[data-testid="close-now"]').click();
  const dialog = page.locator('[data-testid="close-dialog"]');
  await dialog.waitFor({ timeout: 5_000 });
  await expectText(h, page, where, '[data-testid="close-dialog"]', /Sell all XLM in every follower vault\?/);
  await expectText(h, page, where, '[data-testid="close-dialog"]', /every vault that follows you sells all of the XLM it holds/);
  await expectText(h, page, where, '[data-testid="close-dialog"]', /Size and daily limits never block a sell/);
  await h.checkA11y(page, `${where} dialog`);
  await h.shot(page, "leader-mocked-close-dialog-1280", { fullPage: false });
  await page.locator('[data-testid="close-dialog-cancel"]').click();
  await dialog.waitFor({ state: "hidden", timeout: 5_000 });
  await page.waitForTimeout(200);
  if (state.committed.length || (await page.locator('[data-testid="publish-run"]').count())) h.fail(where, "cancelling the dialog published something");
  const afterCancel = await page.evaluate(() => document.activeElement?.getAttribute("data-testid"));
  if (afterCancel !== "close-now") h.fail(where, `focus after cancelling is on ${afterCancel}, expected Close now`);
  await page.locator('[data-testid="close-now"]').click();
  await page.setViewportSize({ width: 390, height: 844 });
  await dialog.waitFor({ timeout: 5_000 });
  await h.checkA11y(page, `${where} dialog 390px`);
  await h.shot(page, "leader-mocked-close-dialog-390", { fullPage: false });
  await page.setViewportSize({ width: 1280, height: 900 });
  state.next = PLANS.closeAll();
  await page.locator('[data-testid="close-confirm"]').click();

  // The run shows inline in Open trades, focus on its heading; the form stays open.
  const inline = page.locator('[data-testid="open-trades"] [data-testid="publish-run"]');
  await inline.waitFor({ timeout: 15_000 });
  await page.waitForFunction(() => document.activeElement?.id === "publish-run-title", undefined, { timeout: 5_000 }).catch(() => undefined);
  const afterConfirm = await page.evaluate(() => document.activeElement?.id || document.activeElement?.tagName);
  if (afterConfirm !== "publish-run-title") h.fail(where, `focus after confirming is on ${afterConfirm}, expected the close's heading`);
  await page.locator('[data-testid="open-trades"] [data-testid="publish-run"][data-state="settled"], [data-testid="open-trades"] [data-testid="publish-run"][data-state="error"]').waitFor({ timeout: 180_000 });
  if ((await inline.getAttribute("data-state")) === "error") {
    throw new Error(`Close now stopped: ${await inline.locator('[role="alert"]').innerText().catch(() => "no message")}`);
  }
  if ((await inline.getAttribute("data-outcome")) !== "some") h.fail(where, "the mocked close did not settle as partly copied");
  await expectText(h, page, where, '[data-testid="open-trades"] [data-testid="vault-result"][data-status="submitted"]', /\(all it held, up to the pool's depth\)/);
  // A vault that held nothing: neutral ("Nothing to sell"), said once, and not counted as a skip.
  await expectText(h, page, where, '[data-testid="open-trades"] [data-testid="vault-result"][data-status="skipped"]', /Nothing to sell Held no XLM: nothing to sell\.$/);
  if (await page.locator('[data-testid="open-trades"] [data-testid="vault-result"][data-status="skipped"]').getByText(/held none of the asset|nothing left to sell/).count()) h.fail(where, "the vault that held nothing says it twice");
  await expectText(h, page, where, '[data-testid="open-trades"] [data-testid="publish-run"] [data-testid="tx-copy"]', /Sold in 1 vault, 1 held none\./);
  // A vault that held nothing is "nothing to sell", never "still in the position"; no Close again.
  await expectText(h, page, where, '[data-testid="close-verdict"]', /Every vault that held XLM sold it; 1 vault held none/);
  if ((await page.locator('[data-testid="close-verdict"]').getAttribute("data-tone")) !== "sold-all") h.fail(where, "the close's banner is not the all-sold one");
  if (await page.locator('[data-testid="publish-run"]').getByText(/still in the position/).count()) h.fail(where, "a vault that held nothing is called still in the position");
  if (await page.locator('[data-testid="close-again"]').count()) h.fail(where, "Close again is offered when no vault still holds XLM");
  if (await page.locator('[data-testid="publish-form"][data-locked]').count()) h.fail(where, "a close from Open trades locked the publish form");
  if ((await page.locator('[data-testid="publish-run"]').count()) !== 1) h.fail(where, "the run does not show exactly once");
  await page.locator('[data-testid="open-trades"] [data-testid="note-save"]:not([data-local])').waitFor({ timeout: 30_000 }).catch(() => undefined);
  await expectText(h, page, where, '[data-testid="open-trades"] [data-testid="note-save"]', /saved in your private notebook/);
  // Until the index counts the sell, the card reads "Closing" with no action, the form no longer
  // points to it, and the trade count says "Updating…"; then the trade leaves Open trades without a reload.
  await page.evaluate(() => ((window as unknown as { __noReload: number }).__noReload = 1));
  if (Date.now() - (state.doneAt.get(state.committed[0] ?? "") ?? 0) < INDEX_LAG_MS - 2_000) {
    const closingCard = page.locator('[data-testid="open-trade"][data-asset="XLM"][data-closing="full"]');
    await closingCard.waitFor({ timeout: 5_000 }).catch(() => h.fail(where, "the closed trade's card does not read Closing while the index lags"));
    if (await closingCard.locator('[data-testid="close-now"], [data-testid="partial-close"], [data-testid="if-closed-now"]').count()) h.fail(where, "the closing card still offers Close now, Partial close or If closed now");
    await expectText(h, page, where, '[data-testid="open-trade"][data-closing] [data-testid="trade-closing"]', /Your close sold in 1 vault\. This trade leaves Open trades once Sigmax's relay has read the sells/);
    if (await page.locator('[data-testid="trades-pending"]').count()) h.fail(where, "the close's wait is said twice (above the list and on its card)");
    await page.locator('[data-testid="kind-close"]').click();
    if (await page.locator('[data-testid="close-open-trade"]').count()) h.fail(where, "the form still points to Close now on the trade being closed");
    await page.locator('[data-testid="kind-entry"]').click();
    if (!(await page.locator('[data-testid="stat-trades"][data-updating]').count())) h.fail(where, "the Copied trades count is not 'Updating…' while the index lags");
    await both(h, page, where, "leader-mocked-close-now-settled");
  }
  await page.locator('[data-testid="open-trade"]').waitFor({ state: "detached", timeout: 40_000 }).catch(() => h.fail(where, "the closed trade still shows in Open trades"));
  await page.locator('[data-testid="trades-pending"]').waitFor({ state: "detached", timeout: 15_000 }).catch(() => h.fail(where, "the pending line stays after the index caught up"));
  await page.locator('[data-testid="stat-trades"]:not([data-updating])').waitFor({ timeout: 15_000 }).catch(() => h.fail(where, "the Copied trades count stays 'Updating…'"));
  await expectText(h, page, where, '[data-testid="stat-trades"]', /^Copied trades\s*8$/);
  await page.locator('[data-testid="trade-history"] [data-testid="finished-row"]').nth(1).waitFor({ timeout: 15_000 }).catch(() => h.fail(where, "History does not list the trade just closed"));
  if (!(await page.evaluate(() => (window as unknown as { __noReload?: number }).__noReload === 1))) h.fail(where, "the page reloaded");
  await both(h, page, where, "leader-mocked-close-now-indexed");

  // The record: "Latest 26" (the total is in the record's stats), 10 rows wide, 3 on phones, "Show N more"; the close's details on its row.
  where = "leader mocked studio";
  await page.locator('[data-testid="recent-signals"] [data-testid="signal-note"]').first().waitFor({ timeout: 15_000 }).catch(() => undefined);
  const listed = (await page.locator('[data-testid="signals-window"]').innerText().catch(() => "")).trim();
  if (listed !== "Latest 26") h.fail(where, `the record says "${listed}", expected "Latest 26"`);
  await expectVisibleRows(h, page, where, 10);
  await expectText(h, page, where, '[data-testid="record-more"]', /^Show 16 more$/);
  await expectText(h, page, where, '[data-testid="recent-signals"] > li:first-child [data-testid="signal-note"]', /Sell 100% of XLM for USDC/);
  await expectText(h, page, where, '[data-testid="stat-finished"]', /^Finished trades\s*2$/);
  // The counts show once, in the record (not repeated in the Share dialog).
  await expectText(h, page, where, '[data-testid="record-stats"]', /Signals\s*251.*Vaults following\s*2.*Finished trades\s*2/);

  // The domain in full, on the card and in the post text; the preview at the relay's version.
  await page.locator('[data-testid="share-open"]').click();
  await page.locator('[data-testid="share-domain"]').waitFor({ timeout: 15_000 }).catch(() => h.fail(where, "the verified domain is not on the share card"));
  const repeated = await shareCardCounts(page);
  if (repeated) h.fail(where, `the Share dialog repeats the record's counts (${repeated})`);
  await expectText(h, page, where, '[data-testid="share-domain"]', new RegExp(`${MOCK_DOMAIN.replace(/\./g, "\\.")} \\(verified\\)`));
  const x = new URL((await page.locator('[data-testid="share-x"]').getAttribute("href")) ?? "https://x.invalid");
  if (!x.searchParams.get("text")?.includes(`as ${MOCK_DOMAIN} (verified)`)) h.fail(where, `the post text does not name the verified domain: "${x.searchParams.get("text")}"`);
  const src = await page.locator('[data-testid="link-preview-image"]').getAttribute("src");
  const finishedNow = positionsOf(address, Date.now(), state).closed.filter((p) => p.endedBy !== "followers").length;
  const version = `251-2-${copiedCount(state)}-${finishedNow}`;
  if (!src?.endsWith(`/l/${address}/og.png?v=${version}`)) h.fail(where, `the preview image is "${src}", expected the relay's /l/<address>/og.png?v=${version}`);
  await both(h, page, `${where} share`, "leader-mocked-share");
  await page.keyboard.press("Escape");
  await page.locator('[data-testid="share-card"]').waitFor({ state: "detached", timeout: 5_000 }).catch(() => h.fail(where, "the Share dialog did not close"));
  await both(h, page, where, "leader-mocked-studio");

  // Phones: the record's counts follow the ticket, then the recent signals: 3 rows, then all 26.
  where = "leader mocked phone";
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(250);
  const order = await page.evaluate(() =>
    ["publish-area", "record-stats", "leader-record"].map((id) => document.querySelector(`[data-testid="${id}"]`)).every((e, i, all) => !!e && (i === 0 || !!(all[i - 1]!.compareDocumentPosition(e) & Node.DOCUMENT_POSITION_FOLLOWING))),
  );
  if (!order) h.fail(where, "on a phone, the order is not ticket, then the record's counts, then the recent signals");
  await expectVisibleRows(h, page, where, 3);
  await expectText(h, page, where, '[data-testid="record-more"]', /^Show 23 more$/);
  await page.locator('[data-testid="record-more"]').click();
  await expectVisibleRows(h, page, where, 26);
  await h.checkNoSideScroll(page, where);
  await page.locator('[data-testid="record-more"]').click();
  await expectVisibleRows(h, page, where, 3);
  await h.shot(page, "leader-mocked-phone-390");
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.waitForTimeout(250);

  // A close from the form of this browser: no entry to pick, the holders counted.
  where = "leader mocked close";
  await page.locator('[data-testid="kind-close"]').click();
  await expectCloseForm(h, page, where);
  await expectText(h, page, where, '[data-testid="holding-count"]', /Followers' vaults holding XLM\s*2/);
  await expectText(h, page, where, '[data-testid="publish-submit"]', /Seal and publish close/);
  if (await page.locator('[data-testid="close-open-trade"]').count()) h.fail(where, "the form points to an open XLM trade that was closed");
  if (await page.locator('[data-testid="publish-submit"]').isDisabled()) h.fail(where, "a close cannot be published from a browser with no stored entries");
  await both(h, page, where, "leader-mocked-close");

  // Publish it: the commit is real, the job is mocked (one vault sold, one paused and still holding XLM).
  where = "leader mocked close run";
  state.next = PLANS.closeLeavesHolder();
  await page.locator('[data-testid="publish-submit"]').click();
  await page.locator('[data-testid="last-close"][data-running]').waitFor({ timeout: 15_000 }).catch(() => h.fail(where, "the form does not say this close is running"));
  await page.locator('[data-testid="publish-run"][data-state="settled"], [data-testid="publish-run"][data-state="error"]').waitFor({ timeout: 180_000 });
  if ((await page.locator('[data-testid="publish-run"]').getAttribute("data-state")) === "error") {
    h.fail(where, `publishing stopped: ${await page.locator('[data-testid="publish-run"] [role="alert"]').innerText().catch(() => "no message")}`);
  } else {
    if ((await page.locator('[data-testid="publish-run"]').getAttribute("data-outcome")) !== "some") h.fail(where, "the mocked close did not settle as partly copied");
    if (await page.locator('[data-testid="open-trades"] [data-testid="publish-run"]').count()) h.fail(where, "a run from the form shows in Open trades");
    await expectText(h, page, where, '[data-testid="vault-result"][data-status="submitted"]', /\(all it held, up to the pool's depth\)/);
    await expectText(h, page, where, '[data-testid="vault-result"][data-status="skipped"]', /paused/i);
    await page.locator('[data-testid="close-verdict"][data-tone="holding"]').waitFor({ timeout: 30_000 }).catch(() => h.fail(where, `the paused vault ${HOLDER_VAULT} is not read as still holding XLM (has it been emptied on Testnet?)`));
    await expectText(h, page, where, '[data-testid="close-verdict"]', /1 vault did not sell.*It still holds XLM, so that follower is still in the position/);
    // A paused vault does not sell on a second close: no "Close again", the reason instead.
    await expectText(h, page, where, '[data-testid="close-stuck"]', /^That follower paused copying\. Their vault keeps the XLM until they exit it from their vault page\.$/);
    if (await page.locator('[data-testid="close-again"]').count()) h.fail(where, "Close again is offered for a vault that is paused");
    await page.locator('[data-testid="publish-run"] [data-testid="note-save"]:not([data-local])').waitFor({ timeout: 30_000 }).catch(() => h.fail(where, "the close's details were not saved to the notebook"));
    await expectOnePrimary(h, page, where);
    const sent = await page.evaluate((a) => JSON.parse(localStorage.getItem(`sigmax.signals.${a}`) ?? "[]") as { kind: string; copied?: string[] }[], address);
    if (sent.length !== 2 || sent.some((s) => s.kind !== "close" || s.copied?.length !== 1)) h.fail(where, `this browser stored ${JSON.stringify(sent)}`);
    if (await page.evaluate((a) => localStorage.getItem(`sigmax.notes.${a}`), address)) h.fail(where, "the details stayed in localStorage after reaching the notebook");
    await both(h, page, where, "leader-mocked-close-settled");
  }

  // A close whose holder ran out of pool depth: a reason that can change, so "Close again" is offered.
  where = "leader mocked close retry";
  await page.locator('[data-testid="publish-unlock"]').click();
  await page.locator('[data-testid="kind-close"]').click();
  state.next = PLANS.closeRetry();
  await page.locator('[data-testid="publish-submit"]').click();
  await page.locator('[data-testid="publish-run"][data-state="settled"], [data-testid="publish-run"][data-state="error"]').waitFor({ timeout: 180_000 });
  if ((await page.locator('[data-testid="publish-run"]').getAttribute("data-state")) === "error") {
    h.fail(where, `publishing stopped: ${await page.locator('[data-testid="publish-run"] [role="alert"]').innerText().catch(() => "no message")}`);
  } else {
    await page.locator('[data-testid="close-verdict"][data-tone="holding"]').waitFor({ timeout: 30_000 }).catch(() => h.fail(where, `the vault ${HOLDER_VAULT} is not read as still holding XLM`));
    await expectText(h, page, where, '[data-testid="close-again"]', /^Close again: sell all XLM$/);
    if (await page.locator('[data-testid="close-stuck"]').count()) h.fail(where, "a vault that may sell on a second close is said to keep the XLM");
    // Close again opens the same confirmation as Close now; cancelling gives focus back to it.
    await page.locator('[data-testid="close-again"]').click();
    await dialog.waitFor({ timeout: 5_000 }).catch(() => h.fail(where, "Close again does not ask for confirmation"));
    await expectText(h, page, where, '[data-testid="close-dialog"]', /Sell all XLM in every follower vault\?/);
    await page.locator('[data-testid="close-dialog-cancel"]').click();
    await dialog.waitFor({ state: "hidden", timeout: 5_000 });
    await page.waitForTimeout(200);
    const back = await page.evaluate(() => document.activeElement?.getAttribute("data-testid"));
    if (back !== "close-again") h.fail(where, `focus after cancelling Close again is on ${back}`);
    if (state.committed.length !== 3) h.fail(where, "cancelling Close again published something");
  }

  // An entry from the form: the open trades show it once the index has read the swap, without a reload.
  where = "leader mocked entry";
  await page.locator('[data-testid="publish-unlock"]').click();
  await page.locator('[data-testid="kind-entry"]').click();
  await page.getByRole("button", { name: "10%" }).click();
  state.next = PLANS.entry();
  await page.locator('[data-testid="publish-submit"]').click();
  await page.locator('[data-testid="publish-run"][data-state="settled"], [data-testid="publish-run"][data-state="error"]').waitFor({ timeout: 180_000 });
  if ((await page.locator('[data-testid="publish-run"]').getAttribute("data-state")) === "error") {
    h.fail(where, `publishing stopped: ${await page.locator('[data-testid="publish-run"] [role="alert"]').innerText().catch(() => "no message")}`);
  } else {
    const entryDone = state.doneAt.get(state.committed[3] ?? "") ?? 0;
    if (Date.now() - entryDone < INDEX_LAG_MS - 2_000) {
      await expectText(h, page, where, '[data-testid="trades-pending"][data-kind="entry"]', /Your entry was copied into 1 vault\. It appears here once Sigmax's relay has read the swap/);
      if (await page.locator('[data-testid="open-trades"] [data-testid="empty-state"], [data-testid="open-trades"] :text("No open trades")').count()) h.fail(where, "Open trades says 'No open trades' right after a copied entry");
      if (!(await page.locator('[data-testid="stat-trades"][data-updating]').count())) h.fail(where, "the Copied trades count is not 'Updating…' after the entry");
      await both(h, page, where, "leader-mocked-entry-pending");
    }
    await page.locator('[data-testid="open-trade"][data-asset="XLM"]').waitFor({ timeout: 40_000 }).catch(() => h.fail(where, "the entry's trade does not appear in Open trades without a reload"));
    // The signal is listed once: its private details on its own row.
    await expectText(h, page, where, '[data-testid="open-trade"] [data-testid="position-leg"][data-signal="254"] [data-testid="leg-note"]', /(^|: )10% of USDC$/);
    if (await page.locator('[data-testid="trade-notes"]').count()) h.fail(where, "the card lists its signals a second time");
    await page.locator('[data-testid="stat-trades"]:not([data-updating])').waitFor({ timeout: 15_000 }).catch(() => h.fail(where, "the Copied trades count stays 'Updating…'"));
    await expectText(h, page, where, '[data-testid="stat-trades"]', /^Copied trades\s*10$/);
    if (!(await page.evaluate(() => (window as unknown as { __noReload?: number }).__noReload === 1))) h.fail(where, "the page reloaded");
    await both(h, page, where, "leader-mocked-entry-indexed");
    // Lock hides every private detail, then unlock: the job is read again under the other key; the run is not waited for twice.
    await page.locator('[data-testid="lock-trades"]').click();
    await page.locator('[data-testid="trades-locked"]').waitFor({ timeout: 5_000 });
    await page.waitForTimeout(300);
    if (await page.locator('[data-testid="signal-note"], [data-testid="leg-note"]').count()) h.fail(where, "signal details still show after Lock");
    await both(h, page, where, "leader-mocked-locked-again");
    await page.locator('[data-testid="unlock-private"]').click();
    await page.locator('[data-testid="open-trades"][data-view="on"]').waitFor({ timeout: 45_000 }).catch(() => h.fail(where, "the private view did not open again"));
    await page.locator('[data-testid="open-trade"][data-asset="XLM"]').waitFor({ timeout: 15_000 }).catch(() => h.fail(where, "the open trade is gone after unlocking again"));
    await page.waitForTimeout(3_000);
    if (await page.locator('[data-testid="trades-pending"]').count()) h.fail(where, "after Lock and unlock, the open trades wait for the index again");
    await expectText(h, page, where, '[data-testid="stat-trades"]', /^Copied trades\s*10$/);
  }
  await ctx.close();

  // A fresh browser, same wallet: nothing stored here; one unlock (two signatures) shows the
  // details sent from the first browser, beside the signals and the open trade.
  where = "leader mocked fresh browser";
  const ctx2 = await walletContext(h, leader);
  const page2 = await h.page(ctx2, () => where);
  await mockRelay(ctx2, address, state);
  await page2.goto(`${h.baseUrl}/studio`, { waitUntil: "domcontentloaded" });
  await page2.locator('[data-testid="leader-stats"]').waitFor({ timeout: 30_000 });
  if (await page2.evaluate((a) => localStorage.getItem(`sigmax.notes.${a}`) ?? sessionStorage.getItem(`sigmax.session.${a}`), address)) h.fail(where, "the fresh browser already holds notes or a session");
  if (await page2.locator('[data-testid="signal-note"]').count()) h.fail(where, "signal details show before the notebook is unlocked");
  await page2.locator('[data-testid="unlock-private"]').click();
  await page2.locator('[data-testid="notebook-bar"][data-state="open"]').waitFor({ timeout: 30_000 }).catch(() => h.fail(where, "the notebook did not open"));
  await expectText(h, page2, where, '[data-testid="recent-signals"] > li:first-child [data-testid="signal-note"]', /Buy XLM with 10% of USDC/);
  const notesShown = await page2.locator('[data-testid="recent-signals"] [data-testid="signal-note"]').count();
  if (notesShown < 4) h.fail(where, `the record shows ${notesShown} signals with details, expected the 4 sent from the first browser`);
  await page2.locator('[data-testid="open-trade"] [data-testid="leg-note"]').first().waitFor({ timeout: 30_000 }).catch(() => h.fail(where, "the open trade shows no details in the fresh browser"));
  await expectText(h, page2, where, '[data-testid="open-trade"] [data-testid="position-leg"][data-signal="254"] [data-testid="leg-note"]', /(^|: )10% of USDC$/);
  await both(h, page2, where, "leader-mocked-fresh-notebook");

  // A follower exits on their own while the studio sits in the background: the trade leaves Open
  // trades and History says how it ended, without a reload (the open trades are read every 30 s).
  where = "leader mocked owner exit";
  await page2.evaluate(() => ((window as unknown as { __noReload: number }).__noReload = 1));
  const other = await h.browser.newContext();
  const front = await other.newPage();
  await front.goto("about:blank");
  await front.bringToFront();
  state.ownerExited = true;
  const t0 = Date.now();
  await page2.locator('[data-testid="open-trade"]').waitFor({ state: "detached", timeout: 45_000 }).catch(() => h.fail(where, "the trade every follower left stays in Open trades for 45 s without a reload"));
  await page2.locator('[data-testid="trade-history"] [data-testid="ended-by-followers"]').waitFor({ timeout: 15_000 }).catch(() => h.fail(where, "History does not say the trade ended when followers exited"));
  console.log(`  owner exit noticed by the studio in the background after ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  await other.close();
  await page2.bringToFront();
  await expectText(h, page2, where, '[data-testid="trade-history"] [data-testid="ended-by-followers-toggle"]', /^1 trade ended when followers exited on their own$/);
  if ((await page2.locator('[data-testid="trade-history"] [data-testid="ended-by-followers-toggle"]').getAttribute("aria-expanded")) !== "false") h.fail(where, "the followers' line is not collapsed");
  if (!(await page2.evaluate(() => (window as unknown as { __noReload?: number }).__noReload === 1))) h.fail(where, "the page reloaded");
  await page2.locator('[data-testid="trade-history"] [data-testid="ended-by-followers-toggle"]').click();
  await page2.locator('[data-testid="trade-history"] [data-testid="ended-by-followers-item"]').first().waitFor({ timeout: 5_000 }).catch(() => h.fail(where, "the trade that followers ended is not listed under its line"));
  if (await page2.locator('[data-testid="trade-history"] [data-testid="finished-row"], [data-testid="trade-history"] [data-testid="finished-item"]').filter({ hasText: "254" }).count()) h.fail(where, "the trade that followers ended is among the leader's finished trades");
  await both(h, page2, where, "leader-mocked-owner-exit");

  // A signal sent from another device: the studio, left open, reads its record again by itself, so
  // the link preview moves to the relay's new version without a reload.
  where = "leader mocked signal elsewhere";
  // The preview lives in the Share dialog: left open while the record is read again.
  await page2.locator('[data-testid="share-open"]').click();
  await page2.locator('[data-testid="link-preview-image"]').waitFor({ timeout: 15_000 }).catch(() => h.fail(where, "the Share dialog shows no preview image"));
  const previewSrc = () => page2.locator('[data-testid="link-preview-image"]').getAttribute("src");
  const before = new URL((await previewSrc()) ?? "http://x.invalid/").searchParams.get("v") ?? "";
  const [n, ...rest] = before.split("-");
  const after = [String(Number(n) + 1), ...rest].join("-");
  if (!/^\d+-\d+-\d+-\d+$/.test(before)) h.fail(where, `the preview image carries "?v=${before}", expected four counts`);
  state.elsewhere = 1;
  const t1 = Date.now();
  await page2
    .waitForFunction((v) => new URL(document.querySelector('[data-testid="link-preview-image"]')?.getAttribute("src") ?? "http://x.invalid/").searchParams.get("v") === v, after, { timeout: 45_000, polling: 1_000 })
    .then(() => console.log(`  a signal from elsewhere moved the preview to ?v=${after} after ${((Date.now() - t1) / 1000).toFixed(1)} s`))
    .catch(async () => h.fail(where, `the preview image stays at "${await previewSrc()}" 45 s after the relay counted a signal from another device, expected ?v=${after}`));
  if (!(await page2.evaluate(() => (window as unknown as { __noReload?: number }).__noReload === 1))) h.fail(where, "the page reloaded");
  state.elsewhere = 0;
  await page2.keyboard.press("Escape");
  await ctx2.close();
  // The next browser starts from the open trade again.
  state.ownerExited = false;

  // A browser that kept a note locally, and a leader who declines the notebook key (the second
  // prompt): the trades open, the details stay here, still shown, and the page says why.
  where = "leader mocked declined";
  const ctx3 = await walletContext(h, leader);
  const page3 = await h.page(ctx3, () => where);
  await mockRelay(ctx3, address, state);
  const kept = { commitment: (1).toString(16).padStart(64, "a"), kind: "entry", base: "XLM", quote: "USDC", sizeBps: 1000, takeProfit: "0.45", at: Date.now() - 3_600_000 };
  await ctx3.addInitScript({
    content: `localStorage.setItem(${JSON.stringify(`sigmax.notes.${address}`)}, ${JSON.stringify(JSON.stringify([kept]))});
      { const sign = window.__sigmaxTestWallet.signMessage;
        window.__sigmaxTestWallet.signMessage = (m) => m.startsWith("Sigmax notebook key") ? Promise.reject(new Error("declined by the user")) : sign(m); }`,
  });
  await page3.goto(`${h.baseUrl}/studio`, { waitUntil: "domcontentloaded" });
  await page3.locator('[data-testid="leader-stats"]').waitFor({ timeout: 30_000 });
  // Before the session (a new tab, or after Lock), even details kept in this browser stay hidden.
  await page3.waitForTimeout(500);
  if (await page3.locator('[data-testid="signal-note"]').count()) h.fail(where, "details kept in this browser show before the private view is unlocked");
  await page3.locator('[data-testid="unlock-private"]').click();
  await page3.locator('[data-testid="notes-local"][data-reason="declined"]').waitFor({ timeout: 30_000 }).catch(() => h.fail(where, "declining the notebook signature is not said"));
  await expectText(h, page3, where, '[data-testid="notes-local"]', /1 signal with details kept in this browser only: you declined the notebook signature\./);
  await expectText(h, page3, where, '[data-testid="recent-signals"] > li:has-text("Signal 250") [data-testid="signal-note"]', /Buy XLM with 10% of USDC · Take profit 0\.45/);
  if ((await page3.locator('[data-testid="notebook-bar"]').getAttribute("data-state")) !== "locked") h.fail(where, "the notebook opened without the signature");
  await page3.locator('[data-testid="open-trades"][data-view="trades"]').waitFor({ timeout: 15_000 }).catch(() => h.fail(where, "the trades did not open after the session signature"));
  await expectText(h, page3, where, '[data-testid="private-view-status"]', /Trades shown, signal details locked/);
  if (!(await page3.locator('[data-testid="trade-notes-unlock"]').count())) h.fail(where, "the open trade does not offer Show my signal details while the notebook is locked");
  await both(h, page3, where, "leader-mocked-declined");
  await ctx3.close();
}

/** The relay's job for whatever is posted, from the journey's plan: waiting for the commit, then done. Amounts only with the leader's token. */
async function mockJob(ctx: BrowserContext, state: MockState) {
  const received = new Map<string, number>();
  const job = (commitment: string, done: boolean, own: boolean) => ({
    commitment,
    receivedAt: received.get(commitment) ?? Date.now(),
    status: done ? "done" : "waiting-for-commit",
    results: done ? (state.plans.get(commitment)?.results(own) ?? []) : [],
  });
  const json = (body: unknown) => ({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
  await ctx.route(
    (url) => url.pathname === "/signals" || url.pathname.startsWith("/signals/"),
    (route) => {
      const req = route.request();
      if (req.method() === "OPTIONS") return route.fallback();
      if (req.method() === "POST") {
        const { commitment } = JSON.parse(req.postData() ?? "{}") as { commitment: string };
        if (!received.has(commitment)) {
          state.committed.push(commitment);
          state.plans.set(commitment, state.next ?? PLANS.closeAll());
          state.next = null;
        }
        received.set(commitment, Date.now());
        return route.fulfill(json(job(commitment, false, authed(req))));
      }
      const commitment = new URL(req.url()).pathname.split("/").pop() ?? "";
      if (!received.has(commitment)) return route.fulfill({ status: 404, contentType: "application/json", body: '{"error":"unknown"}' });
      if (!state.doneAt.has(commitment)) state.doneAt.set(commitment, Date.now());
      return route.fulfill(json(job(commitment, true, authed(req))));
    },
  );
}

/**
 * The relay's answers for `address`, under its access rules: a busy leader (25 listed of 250, plus
 * the signals posted during the journey), a verified domain, `holdings` and the open trades only
 * with the leader's token (401 for open trades without it), finished trades for anyone, and a
 * stand-in card image. The index lags the jobs by `INDEX_LAG_MS`: `copiedTrades` and the positions
 * change only then. The session and notebook routes are not mocked: they reach the relay.
 */
async function mockRelay(ctx: BrowserContext, address: string, state: MockState) {
  // The throwaway leader is not approved on the relay: its role is stubbed so the studio opens.
  await stubLeaderRole(ctx, address);
  const now = Date.now();
  const fake = Array.from({ length: 25 }, (_, i) => ({
    commitment: (i + 1).toString(16).padStart(64, "a"),
    seq: 250 - i,
    committedAt: new Date(now - (i + 1) * 3_600_000).toISOString(),
    ledger: 1_000_000 - i,
    tx: (i + 1).toString(16).padStart(64, "b"),
    vaults: i % 3 === 0 ? { submitted: 2, skipped: 0, failed: 0, source: "relay" } : { submitted: 0, skipped: null, failed: null, source: "chain" },
  }));
  const posted = () =>
    state.committed
      .map((commitment, i) => {
        const results = state.plans.get(commitment)?.results(false) ?? [];
        const skipped = results.filter((r) => r.status === "skipped");
        return {
          commitment,
          seq: 251 + i,
          committedAt: new Date(now + i * 1_000).toISOString(),
          ledger: 1_000_001 + i,
          tx: randomBytesHex(i),
          vaults: { submitted: results.length - skipped.length, skipped: skipped.length, failed: 0, source: "relay" },
          reasons: Object.fromEntries(skipped.map((r) => [r.reason as string, 1])),
        };
      })
      .reverse();
  const detail = (own: boolean) => {
    const recentSignals = [...posted(), ...fake];
    const signals = 250 + state.committed.length + (state.elsewhere ?? 0);
    const closed = positionsOf(address, now, state).closed;
    const endedByFollowers = closed.filter((p) => p.endedBy === "followers").length;
    return {
      address,
      signals,
      signalsTotal: signals,
      lastSignalAt: recentSignals[0]!.committedAt,
      followers: 2,
      delegatedUsd: "412500000",
      copiedTrades: copiedCount(state),
      finishedTrades: closed.length - endedByFollowers,
      endedByFollowers,
      homeDomain: MOCK_DOMAIN,
      verified: true,
      ...(own ? { holdings: { [XLM_TOKEN]: { vaults: 2 }, [USDC_TOKEN]: { vaults: 2 } } } : {}),
      recentSignals,
      recentTrades: [],
    };
  };
  const identity = { address, homeDomain: MOCK_DOMAIN, verified: true, checkedAt: new Date(now).toISOString() };
  const json = (body: unknown, status = 200) => ({ status, contentType: "application/json", body: JSON.stringify(body) });
  await ctx.route(
    (url) => url.pathname === `/leaders/${address}` || url.pathname === `/leaders/${address}/identity`,
    (route) => {
      if (route.request().method() === "OPTIONS") return route.fallback();
      return route.fulfill(json(new URL(route.request().url()).pathname.endsWith("/identity") ? identity : detail(authed(route.request()))));
    },
  );
  await ctx.route(
    (url) => url.pathname === `/leaders/${address}/positions`,
    (route) => {
      const req = route.request();
      if (req.method() === "OPTIONS") return route.fallback();
      const which = new URL(req.url()).searchParams.get("state") ?? "closed";
      const book = positionsOf(address, now, state);
      if (which === "closed") return route.fulfill(json({ leader: address, state: "closed", positions: book.closed }));
      if (!authed(req)) return route.fulfill(json({ error: "open positions are served only to the leader: sign in with the leader's wallet" }, 401));
      return route.fulfill(json({ leader: address, state: "open", positions: book.open, holdings: { [XLM_TOKEN]: { vaults: 2 }, [USDC_TOKEN]: { vaults: 2 } } }));
    },
  );
  const png = readFileSync(fileURLToPath(new URL("../../../web/public/og.png", import.meta.url)));
  await ctx.route((url) => url.pathname === `/l/${address}/og.png`, (route) => route.fulfill({ status: 200, contentType: "image/png", body: png }));
}

const randomBytesHex = (i: number) => (0xc0 + i).toString(16).padStart(64, "c");

/**
 * The leader's trades as the mocked index sees them: an open XLM trade (Signals 247 and 250) that
 * the first indexed close ends; an indexed entry opens a new one. Finished: one older trade, plus
 * the one a close ended.
 */
function positionsOf(leader: string, now: number, state: MockState) {
  let open: ReturnType<typeof openPosition> | null = openPosition(leader, now);
  const closed: Record<string, unknown>[] = [closedPosition(leader, now)];
  for (const c of indexed(state)) {
    const seq = 251 + state.committed.indexOf(c);
    const at = new Date(state.doneAt.get(c) ?? now).toISOString();
    if (state.plans.get(c)?.kind === "close") {
      if (open) closed.unshift({ ...open, id: `${open.id}-closed`, state: "closed", endedBy: "signal", closedAt: at, exits: [{ signalSeq: seq, at, vaults: 1, amountIn: open.holding, amountOut: "209030100" }], sold: open.holding, received: "209030100", avgExitPrice: "0.1250000", holding: "0", currentValue: "0", vaultsOpen: 0, resultPct: "3.46" });
      open = null;
    } else {
      const leg = { signalSeq: seq, at, vaults: 1, amountIn: "19884000", amountOut: "166363000" };
      open = open
        ? { ...open, entries: [...open.entries, leg] }
        : { ...openPosition(leader, now), id: `mock-open-xlm-${seq}`, openedAt: at, entries: [leg], spent: "19884000", bought: "166363000", holding: "166363000", currentValue: "20795375", avgEntryPrice: "0.1195200", resultPct: "4.58", vaults: 1, vaultsOpen: 1 };
    }
  }
  // Every follower left on their own (Exit now): the trade ends without a close, and is not the leader's result.
  if (state.ownerExited && open) {
    closed.unshift({ ...open, id: `${open.id}-left`, state: "closed", closedAt: new Date().toISOString(), holding: "0", currentValue: "0", vaultsOpen: 0, exitedByOwner: open.vaults, resultPct: null, endedBy: "followers" });
    open = null;
  }
  return { open: open ? [open] : [], closed };
}

/** The leader's first open XLM trade: two entries (Signals 247 and 250), 2 vaults in it. */
function openPosition(leader: string, now: number) {
  const entries = [
    { signalSeq: 247, at: new Date(now - 4 * 3_600_000).toISOString(), vaults: 2, amountIn: "100000000", amountOut: "836120400" },
    { signalSeq: 250, at: new Date(now - 3_600_000).toISOString(), vaults: 2, amountIn: "100000000", amountOut: "836120400" },
  ];
  return {
    id: "mock-open-xlm",
    leader,
    asset: XLM_TOKEN,
    fundingAsset: USDC_TOKEN,
    assetDecimals: 7,
    fundingDecimals: 7,
    poolFeeBps: 100,
    state: "open",
    openedAt: entries[0]!.at as string | null,
    complete: true,
    priced: true,
    spent: "200000000",
    bought: "1672240800",
    sold: "0",
    received: "0",
    avgEntryPrice: "0.1196000",
    avgExitPrice: null as string | null,
    holding: "1672240800",
    currentPrice: "0.1250000",
    currentValue: "209030100",
    resultPct: "4.51",
    vaults: 2,
    vaultsOpen: 2,
    exitedByWithdrawal: 0,
    entries,
    exits: [] as Record<string, unknown>[],
  };
}

/** One finished XLM trade, for History. */
function closedPosition(leader: string, now: number) {
  return {
    id: "mock-closed-xlm",
    endedBy: "signal",
    leader,
    asset: XLM_TOKEN,
    fundingAsset: USDC_TOKEN,
    assetDecimals: 7,
    fundingDecimals: 7,
    poolFeeBps: 100,
    state: "closed",
    openedAt: new Date(now - 48 * 3_600_000).toISOString(),
    closedAt: new Date(now - 40 * 3_600_000).toISOString(),
    complete: true,
    priced: true,
    spent: "100000000",
    bought: "800000000",
    sold: "800000000",
    received: "96000000",
    avgEntryPrice: "0.1250000",
    avgExitPrice: "0.1200000",
    holding: "0",
    currentPrice: "0.1250000",
    currentValue: "0",
    resultPct: "-4.00",
    vaults: 1,
    vaultsOpen: 0,
    exitedByWithdrawal: 0,
    entries: [{ signalSeq: 200, at: new Date(now - 48 * 3_600_000).toISOString(), vaults: 1, amountIn: "100000000", amountOut: "800000000" }],
    exits: [{ signalSeq: 201, at: new Date(now - 40 * 3_600_000).toISOString(), vaults: 1, amountIn: "800000000", amountOut: "96000000" }],
  };
}

/**
 * The open trade's main figure: "If closed now" from the real Testnet pool's quote for the mocked
 * holding (167.224 XLM bought for 200 USDC), checked against the same quote read from Node; the
 * change at the Reflector price beside it.
 */
async function expectIfClosedNow(h: Harness, page: Page, where: string) {
  const figure = page.locator('[data-testid="open-trade"] [data-testid="if-closed-now"]');
  await figure.waitFor({ timeout: 15_000 }).catch(() => h.fail(where, "the open trade has no If closed now"));
  await page
    .waitForFunction(() => /%/.test(document.querySelector('[data-testid="open-trade"] [data-testid="if-closed-now"]')?.textContent ?? ""), undefined, { timeout: 30_000 })
    .catch(() => h.fail(where, "the pool's quote never arrived"));
  const shown = (await figure.innerText()).replace(/\s+/g, "").replace("\u2212", "-");
  const deployment = loadDeployment();
  const chain = new Chain(deployment);
  const xlm = deployment.assets.XLM!.token;
  const usdc = deployment.assets.USDC!.token;
  const venue = deployment.venues.find((v) => v.tokens.includes(xlm) && v.tokens.includes(usdc))!;
  const quote = await chain.estimateSwap(venue.pool, venue.tokens.indexOf(xlm), venue.tokens.indexOf(usdc), 1_672_240_800n);
  // bought / holding cancel (the whole holding is quoted): the result is quote / spent - 1.
  const expected = (Number(quote) / 200_000_000 - 1) * 100;
  const got = Number(shown.replace(/[^0-9.+-]/g, ""));
  if (!/^[+-]?\d+\.\d{2}%$/.test(shown) || !Number.isFinite(got) || Math.abs(got - expected) > 0.1) {
    h.fail(where, `If closed now shows "${shown}", the pool's quote gives ${expected.toFixed(2)}%`);
  } else console.log(`  If closed now: ${shown} (pool quote ${quote} USDC units for 167.224 XLM; expected ${expected.toFixed(2)}%)`);
  await expectText(h, page, where, '[data-testid="open-trade"] [data-testid="if-closed-note"]', /^The pool's quote for all [\d.,]+ XLM, after its 1% fee\.$/);
  await expectText(h, page, where, '[data-testid="open-trade"] [data-testid="position-result"]', /^Change since entry \+4\.51%$/);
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
  await page.locator('[data-testid="share-open"]').click();
  await page.locator('[data-testid="share-card"]').waitFor({ timeout: 10_000 });
  await page.locator('[data-testid="share-copy"]').click();
  // The share link is the relay's per-leader page, `<share origin>/l/<address>`, not the SPA path.
  const expected = (await page.locator('[data-testid="share-url"]').innerText()).trim();
  if (!new RegExp(`^https?://[^/]+/l/${address}$`).test(expected)) h.fail(where, `the share link is "${expected}", expected <share origin>/l/${address}`);
  const copied = await page.evaluate(() => navigator.clipboard.readText()).catch(() => "");
  if (copied !== expected) h.fail(where, `the clipboard holds "${copied}", expected "${expected}"`);
  const x = await page.locator('[data-testid="share-x"]').getAttribute("href");
  if (!x?.startsWith("https://twitter.com/intent/tweet?") || !x.includes(encodeURIComponent(expected))) h.fail(where, "the X link does not carry the share link");
  // The preview image under the version the relay's own /l/ page puts on og:image now. This page did
  // not send the close (the second browser did): it catches up when it reads its record again.
  const preview = await sameVersionAsRelay(page, address, 60_000);
  if (!preview.ok) h.fail(where, `the preview image "${preview.src}" does not carry the relay's ?v=${preview.relay} (its /l/ page's og:image) after 60 s`);
  else console.log(`  ${where}: the preview image carries the relay's ?v=${preview.relay}`);
  await both(h, page, where, "leader-share");
  await page.keyboard.press("Escape");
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
  // The sections sit in tabs: open Contracts before reading its governance section.
  where = "leader network contracts";
  await openTab(page, "contracts").catch(() => h.fail(where, "the Contracts tab did not open"));
  await page.locator('[data-testid="network-governance"]').waitFor({ timeout: 30_000 }).catch(() => h.fail(where, "the Contracts tab shows no governance section"));
  await page.waitForURL((u) => u.pathname === "/network" && u.hash === "#contracts", { timeout: 5_000 }).catch(() => h.fail(where, `choosing Contracts left the URL at ${page.url()}`));
  await both(h, page, where, "leader-network-contracts");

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

/** `selector` is on screen at the current viewport: below the sticky header and above the phone dock. */
async function expectInView(h: Harness, page: Page, where: string, selector: string, what: string) {
  const box = await page.locator(selector).first().boundingBox();
  const limits = await page.evaluate(() => ({
    top: document.querySelector("body header")?.getBoundingClientRect().bottom ?? 0,
    bottom: document.querySelector('[data-testid="bottom-dock"]')?.getBoundingClientRect().top ?? window.innerHeight,
  }));
  if (!box || box.y < limits.top || box.y + box.height > limits.bottom) h.fail(where, `${what} is not in view (top ${box ? Math.round(box.y) : "?"}, visible ${Math.round(limits.top)} to ${Math.round(limits.bottom)})`);
}

async function expectText(h: Harness, page: Page, where: string, selector: string, re: RegExp) {
  const text = (await page.locator(selector).innerText().catch(() => "")).replace(/\s+/g, " ").trim();
  if (!re.test(text)) h.fail(where, `${selector} shows "${text}", expected ${re}`);
}

/** The record settles from loading to stats, the first-signal steps, or the still-indexing note. */
/** The `?v=` of the `og:image` the relay's share page `/l/<address>` serves now; null when it has none. */
async function relayShareVersion(address: string): Promise<string | null> {
  const res = await fetch(`${RELAY}/l/${address}`);
  if (!res.ok) return null;
  const m = /<meta property="og:image" content="([^"]+)"/.exec(await res.text());
  return m ? new URL(m[1]!.replace(/&amp;/g, "&")).searchParams.get("v") : null;
}

/**
 * Wait until the studio's link preview image is `/l/<address>/og.png?v=<the relay's version>`
 * (path and query only: the relay names its public origin, the studio the share origin). The
 * relay's version is read again on each try, since its index moves too.
 */
async function sameVersionAsRelay(page: Page, address: string, timeout: number): Promise<{ ok: boolean; src: string | null; relay: string | null }> {
  const end = Date.now() + timeout;
  for (;;) {
    const src = await page.locator('[data-testid="link-preview-image"]').getAttribute("src");
    const relay = await relayShareVersion(address).catch(() => null);
    const url = src ? new URL(src, page.url()) : null;
    if (relay && url && url.pathname === `/l/${address}/og.png` && url.search === `?v=${encodeURIComponent(relay)}`) return { ok: true, src, relay };
    if (Date.now() > end) return { ok: false, src, relay };
    await page.waitForTimeout(2_000);
  }
}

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
    if (!["submitted", "skipped", "failed"].includes(s ?? "") || !/Copied|Skipped|Failed|Nothing to sell/.test(text)) h.fail(where, `vault row ${i} shows no outcome`);
  }
  if (!(await panel.getByRole("link", { name: /^[0-9a-f]{6}…[0-9a-f]{6}/ }).count())) h.fail(where, "no link to the commit transaction");
  const outcome = await panel.getAttribute("data-outcome");
  // An entry that reached no vault is called out; a close says from its rows whether any vault still holds the asset.
  if (outcome === "reached-none" && !(await panel.locator('[data-testid="reached-none"], [data-testid="close-verdict"]').count())) h.fail(where, "a signal that reached no vault is not called out");
  await expectOnePrimary(h, page, where);
  console.log(`  ${where}: job ${job ?? "lost"}, outcome ${outcome}, ${n} vault row(s); "${status}"`);
  await both(h, page, where, `${name}-settled`);
  const commitment = await panel.locator('[data-testid="run-ids"] dd[title]').first().getAttribute("title");
  return commitment;
}
