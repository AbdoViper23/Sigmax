/**
 * The leader's journey, with the test wallet as the leader. Two parts:
 *
 * 1. Mocked record and trades (`page.route`), real session and notebook: the studio in a browser
 *    with no stored signals, against a leader with 250 signals, 2 vaults following, both holding
 *    XLM, a verified domain, and one open XLM trade. The relay's access rules are mirrored: the
 *    record's `holdings`, the job's amounts and the open trades are served only with the leader's
 *    `Authorization`. Checks the locked view (no holdings, "Unlock my trades"), then unlocks with a
 *    real session against the relay (`/leaders/:a/session*` are not mocked): the open trade's card
 *    (average entry, current price, change, value, vaults holding), "Partial close" (the form as a
 *    partial close, its share in focus), and "Close now": the confirm dialog says it sells all of
 *    the XLM in every follower vault; cancelling publishes nothing; confirming publishes a full
 *    close (one real commit on Testnet; the job mocked: one vault sold, one skipped) with the result
 *    inline, the signal's details saved to the real encrypted notebook, and the trade read again
 *    (now with the sell and one vault still in it). Then the record layout (3 rows on phones, 10
 *    wide, "Latest 25 of 250", the domain, the preview's `?v=`), and a close from the form (a second
 *    real commit): "(all it held, up to the pool's depth)", "Close again", one primary action.
 *    Then a fresh browser with the same wallet: nothing stored locally, the details hidden until
 *    "Show my signal details" (the notebook key signature), then shown beside the signals and the
 *    open trade, decrypted from the relay's copy. Last, a browser holding a note locally whose
 *    leader declines the signature: the note stays, still shown, and the page says why.
 * 2. Live Testnet: publish an entry (XLM/USDC, 10%), sign the commit through the bridge, wait for
 *    the relay's job to reach a final state with every vault's outcome shown (the form locks
 *    meanwhile, and "Publish another signal" is the one primary action), then publish a full close
 *    from a second browser that never sent anything (a close names no entry), copy the share link,
 *    and open /network. One screenshot per step at 1280 and at 390 px.
 *
 * Both parts commit real signals, so the journey is opt-in and needs a funded account that the
 * relay already knows as a leader (its notebook is kept once its first signal is indexed):
 *
 *   E2E_WALLET_SECRET=<leader secret> E2E_JOURNEYS=leader pnpm e2e:web
 *
 * `E2E_LEADER_MOCKED_ONLY=1` runs part 1 only (two commits instead of four).
 *
 * The outcome per vault depends on the relay's enclave (with no enclave every job ends `failed`,
 * with none following, `done` and empty): the journey asserts that the page reaches a final state
 * and shows each vault's outcome, whatever it is.
 */

import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { StrKey } from "@stellar/stellar-sdk";
import type { BrowserContext, Page, Request } from "playwright-core";

import type { Harness, Journey } from "../harness.js";

/** Commit, relay pick-up, up to two re-posts: generous, the relay polls Testnet. */
const RUN_TIMEOUT = 10 * 60_000;

/** The XLM token contract of the Testnet deployment (the relay keys `holdings` by contract id). */
const XLM_TOKEN = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
const USDC_TOKEN = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
const MOCK_DOMAIN = "trading-desk.long-domain-name.io";

export const leaderJourney: Journey = {
  name: "leader",
  description: "studio: locked and unlocked trades, Close now, the private notebook across browsers, record layout; then publish an entry and a close on Testnet",
  optIn: true,
  async run(h) {
    if (!process.env.E2E_WALLET_SECRET) throw new Error("the leader journey signs on Testnet: set E2E_WALLET_SECRET to a funded leader account");
    await mockedStudio(h);
    if (process.env.E2E_LEADER_MOCKED_ONLY !== "1") await liveStudio(h);
  },
};

// -- part 1: mocked record and trades --------------------------------------------------------------

/** What the mocked relay knows, shared by every browser of part 1: the commitments posted, newest last. */
interface MockState {
  committed: string[];
}

/** True when the request carries a leader session token (the mocks only check that one is sent; the relay checks it). */
const authed = (req: Request) => /^Bearer v1\./.test(req.headers()["authorization"] ?? "");

async function mockedStudio(h: Harness) {
  const state: MockState = { committed: [] };
  const ctx = await h.context(1280, { wallet: true });
  let where = "leader mocked";
  const page = await h.page(ctx, () => where);
  const address = h.wallet.publicKey();
  await mockRelay(ctx, address, state);
  await mockJob(ctx, state);

  // Locked: the record without holdings, no open trades, one button to unlock.
  where = "leader mocked locked";
  await page.goto(`${h.baseUrl}/studio`, { waitUntil: "domcontentloaded" });
  await page.locator('[data-testid="publish-form"]').waitFor({ timeout: 30_000 });
  await page.locator('[data-testid="leader-stats"]').waitFor({ timeout: 30_000 });
  if (await page.evaluate((a) => localStorage.getItem(`sigmax.signals.${a}`) ?? localStorage.getItem(`sigmax.notes.${a}`), address)) {
    h.fail(where, "this browser was expected to hold no sent signals or notes");
  }
  await page.locator('[data-testid="trades-locked"]').waitFor({ timeout: 15_000 }).catch(() => h.fail(where, "the open trades are not locked before the session"));
  await expectText(h, page, where, '[data-testid="unlock-trades"]', /^Unlock my trades$/);
  await expectText(h, page, where, '[data-testid="trades-locked"]', /moves no funds/);
  if (await page.locator('[data-testid="open-trade"]').count()) h.fail(where, "open trades show before the session");
  await page.locator('[data-testid="kind-close"]').click();
  if (await page.locator('[data-testid="holding-count"]').count()) h.fail(where, "the close form counts holders without the leader's session (the relay serves holdings to the leader only)");
  await page.locator('[data-testid="kind-entry"]').click();
  await expectText(h, page, where, '[data-testid="notebook-bar"]', /Show my signal details/);
  await both(h, page, where, "leader-mocked-locked");

  // Unlock: a real session against the relay (one SEP-53 signature through the bridge).
  where = "leader mocked unlock";
  await page.locator('[data-testid="unlock-trades"]').click();
  await page.locator('[data-testid="open-trades"][data-state="unlocked"]').waitFor({ timeout: 30_000 }).catch(() => undefined);
  const unlockError = await page.locator('[data-testid="unlock-error"]').innerText().catch(() => "");
  if (unlockError) throw new Error(`the session did not open: ${unlockError}`);
  const stored = await page.evaluate((a) => JSON.parse(sessionStorage.getItem(`sigmax.session.${a}`) ?? "null") as { token?: string } | null, address);
  if (!stored?.token?.startsWith("v1.")) h.fail(where, "the relay's session token is not kept for this tab");
  const card = page.locator('[data-testid="open-trade"][data-asset="XLM"]');
  await card.waitFor({ timeout: 30_000 });
  await expectText(h, page, where, '[data-testid="open-trade"] [data-testid="position-avg-entry"]', /0\.1196/);
  await expectText(h, page, where, '[data-testid="open-trade"] [data-testid="position-current-price"]', /0\.125/);
  await expectText(h, page, where, '[data-testid="open-trade"] [data-testid="position-result"]', /\+4\.51%/);
  await expectText(h, page, where, '[data-testid="open-trade"] [data-testid="position-value"]', /20\.903 USDC/);
  await expectText(h, page, where, '[data-testid="open-trade"] [data-testid="position-holding-vaults"]', /2/);
  await page.locator('[data-testid="kind-close"]').click();
  await expectText(h, page, where, '[data-testid="holding-count"]', /Followers' vaults holding XLM\s*2/);
  await page.locator('[data-testid="kind-entry"]').click();
  await both(h, page, where, "leader-mocked-open-trades");

  // Partial close: the publish form, as a partial close of XLM, with its share in focus.
  where = "leader mocked partial";
  await page.locator('[data-testid="partial-close"]').click();
  await page.waitForTimeout(400);
  if ((await page.locator('[data-testid="kind-close"]').getAttribute("aria-pressed")) !== "true") h.fail(where, "Partial close did not switch the form to a close");
  if ((await page.locator('[data-testid="close-partial"]').getAttribute("aria-pressed")) !== "true") h.fail(where, "Partial close did not pick Partial close");
  const focused = await page.evaluate(() => document.activeElement?.getAttribute("data-testid"));
  if (focused !== "close-pct") h.fail(where, `the share is not in focus after Partial close (focus on ${focused})`);
  await page.locator('[data-testid="kind-entry"]').click();

  // Close now: the dialog says what it does; cancelling sends nothing; confirming publishes.
  where = "leader mocked close now";
  await card.scrollIntoViewIfNeeded();
  await page.locator('[data-testid="close-now"]').click();
  const dialog = page.locator('[data-testid="close-dialog"]');
  await dialog.waitFor({ timeout: 5_000 });
  await expectText(h, page, where, '[data-testid="close-dialog"]', /Sell all XLM in every follower vault\?/);
  await expectText(h, page, where, '[data-testid="close-dialog"]', /every vault that follows you sells all of the XLM it holds/);
  await h.checkA11y(page, `${where} dialog`);
  await h.shot(page, "leader-mocked-close-dialog-1280", { fullPage: false });
  await page.locator('[data-testid="close-dialog-cancel"]').click();
  await dialog.waitFor({ state: "hidden", timeout: 5_000 });
  if (state.committed.length || (await page.locator('[data-testid="publish-run"]').count())) h.fail(where, "cancelling the dialog published something");
  await page.locator('[data-testid="close-now"]').click();
  await page.setViewportSize({ width: 390, height: 844 });
  await dialog.waitFor({ timeout: 5_000 });
  await h.checkA11y(page, `${where} dialog 390px`);
  await h.shot(page, "leader-mocked-close-dialog-390", { fullPage: false });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.locator('[data-testid="close-confirm"]').click();

  // The run shows inline in Open trades, not beside the form; the form stays open.
  const inline = page.locator('[data-testid="open-trades"] [data-testid="publish-run"]');
  await inline.waitFor({ timeout: 15_000 });
  await page.locator('[data-testid="open-trades"] [data-testid="publish-run"][data-state="settled"], [data-testid="open-trades"] [data-testid="publish-run"][data-state="error"]').waitFor({ timeout: 180_000 });
  if ((await inline.getAttribute("data-state")) === "error") {
    throw new Error(`Close now stopped: ${await inline.locator('[role="alert"]').innerText().catch(() => "no message")}`);
  }
  if ((await inline.getAttribute("data-outcome")) !== "some") h.fail(where, "the mocked close did not settle as partly copied");
  await expectText(h, page, where, '[data-testid="open-trades"] [data-testid="vault-result"][data-status="submitted"]', /\(all it held, up to the pool's depth\)/);
  if (await page.locator('[data-testid="publish-form"][data-locked]').count()) h.fail(where, "a close from Open trades locked the publish form");
  if ((await page.locator('[data-testid="publish-run"]').count()) !== 1) h.fail(where, "the run does not show exactly once");
  // The details went to the notebook (the key signature through the bridge, then the relay's PUT).
  await page.locator('[data-testid="open-trades"] [data-testid="note-save"]:not([data-local])').waitFor({ timeout: 30_000 }).catch(() => undefined);
  await expectText(h, page, where, '[data-testid="open-trades"] [data-testid="note-save"]', /saved in your private notebook/);
  // Read again after the close settled: the trade now has the sell, and one vault still in it.
  await page.locator('[data-testid="open-trade"] [data-testid="position-leg"][data-side="sell"]').waitFor({ timeout: 30_000 }).catch(() => h.fail(where, "the open trades were not read again after the close"));
  await expectText(h, page, where, '[data-testid="open-trade"] [data-testid="position-vaults"]', /1 of 2/);
  await expectText(h, page, where, '[data-testid="open-trade"] [data-testid="trade-notes"]', /Signal 251: .*Sell 100% of XLM for USDC/);
  await both(h, page, where, "leader-mocked-close-now-settled");

  // The record: "Latest 26 of 251", 10 rows wide, 3 on phones, "Show N more"; the close's details on its row.
  where = "leader mocked studio";
  await page.locator('[data-testid="share-domain"]').waitFor({ timeout: 15_000 }).catch(() => h.fail(where, "the verified domain is not on the share card"));
  await page.locator('[data-testid="recent-signals"] [data-testid="signal-note"]').first().waitFor({ timeout: 15_000 }).catch(() => undefined);
  const listed = (await page.locator('[data-testid="signals-window"]').innerText().catch(() => "")).trim();
  if (listed !== "Latest 26 of 251") h.fail(where, `the record says "${listed}", expected "Latest 26 of 251"`);
  await expectVisibleRows(h, page, where, 10);
  await expectText(h, page, where, '[data-testid="record-more"]', /^Show 16 more$/);
  await expectText(h, page, where, '[data-testid="recent-signals"] > li:first-child [data-testid="signal-note"]', /Sell 100% of XLM for USDC/);

  // The domain in full, on the card and in the post text; the preview at the relay's version.
  await expectText(h, page, where, '[data-testid="share-domain"]', new RegExp(`${MOCK_DOMAIN.replace(/\./g, "\\.")} \\(verified\\)`));
  const x = new URL((await page.locator('[data-testid="share-x"]').getAttribute("href")) ?? "https://x.invalid");
  if (!x.searchParams.get("text")?.includes(`as ${MOCK_DOMAIN} (verified)`)) h.fail(where, `the post text does not name the verified domain: "${x.searchParams.get("text")}"`);
  const src = await page.locator('[data-testid="link-preview-image"]').getAttribute("src");
  if (!src?.endsWith(`/l/${address}/og.png?v=251-2-7`)) h.fail(where, `the preview image is "${src}", expected the relay's /l/<address>/og.png?v=251-2-7`);
  await both(h, page, where, "leader-mocked-studio");

  // Phones: "Your link" before "Your record", 3 rows, then all 26.
  where = "leader mocked phone";
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(250);
  const linkTop = await page.locator('[data-testid="share-card"]').evaluate((e) => e.getBoundingClientRect().top);
  const recordTop = await page.locator('[data-testid="leader-record"]').evaluate((e) => e.getBoundingClientRect().top);
  if (!(linkTop < recordTop)) h.fail(where, "on a phone, Your link does not come before Your record");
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
  if (await page.locator('[data-testid="publish-submit"]').isDisabled()) h.fail(where, "a close cannot be published from a browser with no stored entries");
  await both(h, page, where, "leader-mocked-close");

  // Publish it: the commit is real, the relay's job is mocked (one vault sold all, one skipped).
  where = "leader mocked close run";
  await page.locator('[data-testid="publish-submit"]').click();
  await page.locator('[data-testid="publish-run"][data-state="settled"], [data-testid="publish-run"][data-state="error"]').waitFor({ timeout: 180_000 });
  if ((await page.locator('[data-testid="publish-run"]').getAttribute("data-state")) === "error") {
    h.fail(where, `publishing stopped: ${await page.locator('[data-testid="publish-run"] [role="alert"]').innerText().catch(() => "no message")}`);
  } else {
    if ((await page.locator('[data-testid="publish-run"]').getAttribute("data-outcome")) !== "some") h.fail(where, "the mocked close did not settle as partly copied");
    if (await page.locator('[data-testid="open-trades"] [data-testid="publish-run"]').count()) h.fail(where, "a run from the form shows in Open trades");
    await expectText(h, page, where, '[data-testid="vault-result"][data-status="submitted"]', /\(all it held, up to the pool's depth\)/);
    await expectText(h, page, where, '[data-testid="vault-result"][data-status="skipped"]', /This vault held none of the asset to sell\./);
    await expectText(h, page, where, '[data-testid="close-again"]', /^Close again: sell all XLM$/);
    await page.locator('[data-testid="publish-run"] [data-testid="note-save"]:not([data-local])').waitFor({ timeout: 30_000 }).catch(() => h.fail(where, "the close's details were not saved to the notebook"));
    await expectOnePrimary(h, page, where);
    const sent = await page.evaluate((a) => JSON.parse(localStorage.getItem(`sigmax.signals.${a}`) ?? "[]") as { kind: string; copied?: string[] }[], address);
    if (sent.length !== 2 || sent.some((s) => s.kind !== "close" || s.copied?.length !== 1)) h.fail(where, `this browser stored ${JSON.stringify(sent)}`);
    // Once in the notebook, nothing of the details stays in this browser's storage.
    if (await page.evaluate((a) => localStorage.getItem(`sigmax.notes.${a}`), address)) h.fail(where, "the details stayed in localStorage after reaching the notebook");
    await both(h, page, where, "leader-mocked-close-settled");
    // The secondary action opens a full close of the same pair.
    await page.locator('[data-testid="close-again"]').click();
    await expectCloseForm(h, page, where);
    await expectText(h, page, where, '[data-testid="last-close"]', /sold in 1 vault, 1 skipped/);
  }
  await ctx.close();

  // A fresh browser, same wallet: nothing stored here; the notebook opens with one signature and
  // shows the details sent from the first browser, beside the signals and the open trade.
  where = "leader mocked fresh browser";
  const ctx2 = await h.context(1280, { wallet: true });
  const page2 = await h.page(ctx2, () => where);
  await mockRelay(ctx2, address, state);
  await page2.goto(`${h.baseUrl}/studio`, { waitUntil: "domcontentloaded" });
  await page2.locator('[data-testid="leader-stats"]').waitFor({ timeout: 30_000 });
  if (await page2.evaluate((a) => localStorage.getItem(`sigmax.notes.${a}`) ?? sessionStorage.getItem(`sigmax.session.${a}`), address)) h.fail(where, "the fresh browser already holds notes or a session");
  if (await page2.locator('[data-testid="signal-note"]').count()) h.fail(where, "signal details show before the notebook is unlocked");
  await page2.locator('[data-testid="notebook-unlock"]').click();
  await page2.locator('[data-testid="notebook-bar"][data-state="open"]').waitFor({ timeout: 30_000 }).catch(() => h.fail(where, "the notebook did not open"));
  await expectText(h, page2, where, '[data-testid="recent-signals"] > li:first-child [data-testid="signal-note"]', /Sell 100% of XLM for USDC/);
  const notesShown = await page2.locator('[data-testid="recent-signals"] [data-testid="signal-note"]').count();
  if (notesShown < 2) h.fail(where, `the record shows ${notesShown} signals with details, expected the 2 sent from the first browser`);
  // The notebook's unlock also opened the session: the open trade shows, with the close's details.
  await page2.locator('[data-testid="open-trade"] [data-testid="trade-notes"]').waitFor({ timeout: 30_000 }).catch(() => h.fail(where, "the open trade shows no details in the fresh browser"));
  await expectText(h, page2, where, '[data-testid="open-trade"] [data-testid="trade-notes"]', /Signal 251: .*Sell 100% of XLM for USDC/);
  await both(h, page2, where, "leader-mocked-fresh-notebook");
  await ctx2.close();

  // A browser that kept a note locally, and a leader who declines the notebook signature: the
  // details stay here, still shown, and the page says why. Nothing is committed.
  where = "leader mocked declined";
  const ctx3 = await h.context(1280, { wallet: true });
  const page3 = await h.page(ctx3, () => where);
  await mockRelay(ctx3, address, state);
  const kept = { commitment: (1).toString(16).padStart(64, "a"), kind: "entry", base: "XLM", quote: "USDC", sizeBps: 1000, takeProfit: "0.45", at: Date.now() - 3_600_000 };
  await ctx3.addInitScript({
    content: `localStorage.setItem(${JSON.stringify(`sigmax.notes.${address}`)}, ${JSON.stringify(JSON.stringify([kept]))});
      window.__sigmaxTestWallet.signMessage = () => Promise.reject(new Error("declined by the user"));`,
  });
  await page3.goto(`${h.baseUrl}/studio`, { waitUntil: "domcontentloaded" });
  await page3.locator('[data-testid="leader-stats"]').waitFor({ timeout: 30_000 });
  await expectText(h, page3, where, '[data-testid="recent-signals"] > li:has-text("Signal 250") [data-testid="signal-note"]', /Buy XLM with 10% of USDC · Take profit 0\.45/);
  await page3.locator('[data-testid="notebook-unlock"]').click();
  await page3.locator('[data-testid="notes-local"][data-reason="declined"]').waitFor({ timeout: 15_000 }).catch(() => h.fail(where, "declining the notebook signature is not said"));
  await expectText(h, page3, where, '[data-testid="notes-local"]', /1 signal with details kept in this browser only: you declined the notebook signature\./);
  await expectText(h, page3, where, '[data-testid="recent-signals"] > li:has-text("Signal 250") [data-testid="signal-note"]', /Buy XLM with 10% of USDC/);
  if ((await page3.locator('[data-testid="notebook-bar"]').getAttribute("data-state")) !== "locked") h.fail(where, "the notebook opened without the signature");
  await both(h, page3, where, "leader-mocked-declined");
  await ctx3.close();
}

/** The relay's job for whatever is posted: waiting for the commit, then done with one vault that sold and one that skipped. Amounts only with the leader's token. */
async function mockJob(ctx: BrowserContext, state: MockState) {
  const vault = () => StrKey.encodeContract(randomBytes(32));
  const [sold, skipped] = [vault(), vault()];
  const jobs = new Map<string, number>();
  const job = (commitment: string, done: boolean, own: boolean) => ({
    commitment,
    receivedAt: jobs.get(commitment) ?? Date.now(),
    status: done ? "done" : "waiting-for-commit",
    results: done
      ? [
          own
            ? { vault: sold, status: "submitted", attempts: 1, tx: randomBytes(32).toString("hex"), tokenIn: XLM_TOKEN, tokenOut: USDC_TOKEN, amountIn: "167238000", amountOut: "18911000" }
            : { vault: sold, status: "submitted", attempts: 1 },
          { vault: skipped, status: "skipped", reason: "no_balance", attempts: 1 },
        ]
      : [],
  });
  const json = (body: unknown) => ({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
  await ctx.route(
    (url) => url.pathname === "/signals" || url.pathname.startsWith("/signals/"),
    (route) => {
      const req = route.request();
      if (req.method() === "OPTIONS") return route.fallback();
      if (req.method() === "POST") {
        const { commitment } = JSON.parse(req.postData() ?? "{}") as { commitment: string };
        if (!jobs.has(commitment)) state.committed.push(commitment);
        jobs.set(commitment, Date.now());
        return route.fulfill(json(job(commitment, false, authed(req))));
      }
      const commitment = new URL(req.url()).pathname.split("/").pop() ?? "";
      return jobs.has(commitment) ? route.fulfill(json(job(commitment, true, authed(req)))) : route.fulfill({ status: 404, contentType: "application/json", body: '{"error":"unknown"}' });
    },
  );
}

/**
 * The relay's answers for `address`, under its access rules: a busy leader (25 listed of 250, plus
 * the signals posted during the journey), a verified domain, `holdings` and the open XLM trade only
 * with the leader's token (401 for open trades without it), finished trades for anyone, and a
 * stand-in card image. The session and notebook routes are not mocked: they reach the relay.
 */
async function mockRelay(ctx: BrowserContext, address: string, state: MockState) {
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
      .map((commitment, i) => ({
        commitment,
        seq: 251 + i,
        committedAt: new Date(now + i * 1_000).toISOString(),
        ledger: 1_000_001 + i,
        tx: randomBytesHex(i),
        vaults: { submitted: 1, skipped: 1, failed: 0, source: "relay" },
        reasons: { no_balance: 1 },
      }))
      .reverse();
  const detail = (own: boolean) => {
    const recentSignals = [...posted(), ...fake];
    const signals = 250 + state.committed.length;
    return {
      address,
      signals,
      signalsTotal: signals,
      lastSignalAt: recentSignals[0]!.committedAt,
      followers: 2,
      delegatedUsd: "412500000",
      copiedTrades: 7,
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
      if (which === "closed") return route.fulfill(json({ leader: address, state: "closed", positions: [closedPosition(address, now)] }));
      if (!authed(req)) return route.fulfill(json({ error: "open positions are served only to the leader: sign in with the leader's wallet" }, 401));
      return route.fulfill(json({ leader: address, state: "open", positions: [openPosition(address, now, state)], holdings: { [XLM_TOKEN]: { vaults: 2 }, [USDC_TOKEN]: { vaults: 2 } } }));
    },
  );
  const png = readFileSync(fileURLToPath(new URL("../../../web/public/og.png", import.meta.url)));
  await ctx.route((url) => url.pathname === `/l/${address}/og.png`, (route) => route.fulfill({ status: 200, contentType: "image/png", body: png }));
}

const randomBytesHex = (i: number) => (0xc0 + i).toString(16).padStart(64, "c");

/** The leader's open XLM trade: two entries (Signals 247 and 250); after the first close posted here, its sell (Signal 251) and one vault still in it. */
function openPosition(leader: string, now: number, state: MockState) {
  const closed = state.committed.length > 0;
  const entries = [
    { signalSeq: 247, at: new Date(now - 4 * 3_600_000).toISOString(), vaults: 2, amountIn: "100000000", amountOut: "836120400" },
    { signalSeq: 250, at: new Date(now - 3_600_000).toISOString(), vaults: 2, amountIn: "100000000", amountOut: "836120400" },
  ];
  const exits = closed ? [{ signalSeq: 251, at: new Date(now).toISOString(), vaults: 1, amountIn: "836120400", amountOut: "104515050" }] : [];
  return {
    id: "mock-open-xlm",
    leader,
    asset: XLM_TOKEN,
    fundingAsset: USDC_TOKEN,
    assetDecimals: 7,
    fundingDecimals: 7,
    state: "open",
    openedAt: entries[0]!.at,
    complete: true,
    priced: true,
    spent: "200000000",
    bought: "1672240800",
    sold: closed ? "836120400" : "0",
    received: closed ? "104515050" : "0",
    avgEntryPrice: "0.1196000",
    avgExitPrice: closed ? "0.1250000" : null,
    holding: closed ? "836120400" : "1672240800",
    currentPrice: "0.1250000",
    currentValue: closed ? "104515050" : "209030100",
    resultPct: "4.51",
    ...(closed ? { realizedPct: "4.51" } : {}),
    vaults: 2,
    vaultsOpen: closed ? 1 : 2,
    exitedByWithdrawal: 0,
    entries,
    exits,
  };
}

/** One finished XLM trade, for History. */
function closedPosition(leader: string, now: number) {
  return {
    id: "mock-closed-xlm",
    leader,
    asset: XLM_TOKEN,
    fundingAsset: USDC_TOKEN,
    assetDecimals: 7,
    fundingDecimals: 7,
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
