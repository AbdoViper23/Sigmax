import type { Policy, VaultState } from "@sigmax/stellar-client";
import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

import { deployment, deploymentAssets } from "@/lib/deployment";
import { DAY_SECS } from "@/lib/policy";
import { formatToken } from "@/lib/format";
import {
  awaitSummaryChange,
  combinedNetDeposited,
  allocation,
  entriesLast24h,
  limitUsage,
  fetchVaultOutcomes,
  fetchVaultSummary,
  formatDateTimeZone,
  managesVault,
  missedOutcomes,
  netDeposited,
  netDepositedLines,
  newOwnerError,
  outcomeSentence,
  parseVaultOutcomes,
  parseVaultSummary,
  pk,
  relayUnavailable,
  renewal,
  tradesLast24h,
  valueUsd,
  vaultStatus,
  vaultViewer,
  DEFAULT_EXIT_SLIPPAGE_BPS,
  EXIT_SLIPPAGE_BPS,
  exitMinOut,
  exitRecordFinal,
  exitRefusalText,
  fairValue,
  pickExitSlippage,
  PENDING_EXIT_TTL_MS,
  quoteGapBps,
  readPendingExits,
  removePendingExit,
  savePendingExit,
  sellRoute,
  setPendingExitSale,
  type KeyValueStore,
  type PendingExit,
  exitRecordFailure,
  exitRoute,
  recordExit,
  pauseCall,
  sellCall,
  withdrawCall,
} from "@/lib/portfolio";
import { describeTxError, TX_VERB } from "@/lib/tx";
import { scValToNative } from "@stellar/stellar-sdk";
import { RelayError } from "@/lib/relay";
import type { VaultView } from "@/lib/vault";

const LEADER = "GBHR6NSBSR36O5ZT3QEE42YY5I26KIV24KEQJAIU75OYAO6BAKRSN5QO";
const OWNER = "GDZXIGLZRIHW5OEHHLYKKLLJ6XRFIHRMNSKEOFRUSWMBERXQRCFJYZYT";
const VAULT = "CA4LEW3SHJZSPGP2PINMNHJEWGICXNOJPDOH5ZGJVSIRTLQPHIQT4E72";
const USDC = deployment.assets.USDC!.token;
const XLM = deployment.assets.XLM!.token;
const NOW = 1_800_000_000;
const U = 10_000_000n;

function view(over: { paused?: boolean; expiresAt?: number; state?: boolean } = {}): VaultView {
  const policy: Policy = {
    leader: LEADER,
    assets: deploymentAssets(),
    venues: [],
    fundingAsset: USDC,
    maxTradeBps: 2500,
    maxTradeUsd: 40n * U,
    maxDailyUsd: 200n * U,
    maxDailyTrades: 5,
    maxSlippageBps: 500,
    maxSignalAgeSecs: 3600n,
    maxOracleAgeSecs: 900n,
    expiresAt: BigInt(over.expiresAt ?? NOW + 20 * DAY_SECS),
  };
  const paused = over.paused ?? false;
  const state = { vault: VAULT, owner: OWNER, policy, paused, balances: {}, recent: [], config: {} } as unknown as VaultState;
  return { vault: VAULT, owner: OWNER, paused, balances: {}, state: over.state === false ? null : state };
}

describe("vault status", () => {
  it("orders limited, unverified, expired, paused, ending, copying", () => {
    expect(vaultStatus(view({ state: false }), { ok: false, reason: "x" }, NOW)).toBe("limited");
    expect(vaultStatus(view({ paused: true }), { ok: false, reason: "x" }, NOW)).toBe("unverified");
    expect(vaultStatus(view({ paused: true, expiresAt: NOW - 1 }), { ok: true }, NOW)).toBe("expired");
    expect(vaultStatus(view({ paused: true }), { ok: true }, NOW)).toBe("paused");
    expect(vaultStatus(view({ expiresAt: NOW + 3 * DAY_SECS }), undefined, NOW)).toBe("ending");
    expect(vaultStatus(view(), undefined, NOW)).toBe("copying");
  });

  it("counts only the last 24 hours", () => {
    const recent = [
      { timestamp: BigInt(NOW - 100), usd: 5n * U },
      { timestamp: BigInt(NOW - DAY_SECS - 1), usd: 7n * U },
    ];
    expect(entriesLast24h(recent, NOW)).toEqual({ count: 1, usd: 5n * U });
    const at = (s: number) => new Date((NOW - s) * 1000).toISOString();
    expect(tradesLast24h([{ at: at(60) }, { at: at(DAY_SECS + 60) }], NOW * 1000)).toBe(1);
  });
});

describe("limit usage and allocation", () => {
  const limits = { maxDailyTrades: 11, maxDailyUsd: 2_000_000_000n };
  it("measures the rolling 24 h limits", () => {
    const recent = Array.from({ length: 10 }, (_, i) => ({ timestamp: BigInt(NOW - 100 - i), usd: 27_380_000n }));
    recent.push({ timestamp: BigInt(NOW - DAY_SECS - 1), usd: 900_000_000n });
    const u = limitUsage(recent, limits, NOW);
    expect(u.buys).toEqual({ used: 10, max: 11, ratio: 10 / 11, near: true });
    expect(u.usd.used).toBe(273_800_000n);
    expect(u.usd.ratio).toBeCloseTo(0.1369, 4);
    expect(u.usd.near).toBe(false);
  });
  it("a zero limit gives ratio 1", () => {
    const u = limitUsage([], { maxDailyTrades: 0, maxDailyUsd: 0n }, NOW);
    expect(u.buys.ratio).toBe(1);
    expect(u.usd.ratio).toBe(1);
  });
  it("splits an allocation, dropping zero parts", () => {
    const a = allocation([{ symbol: "USDC", usd: 122_000_000n }, { symbol: "XLM", usd: 40_700_000n }, { symbol: "X", usd: 0n }]);
    expect(a.map((p) => p.symbol)).toEqual(["USDC", "XLM"]);
    expect(a[0]!.share).toBeCloseTo(0.7498, 4);
    expect(a[0]!.share + a[1]!.share).toBeCloseTo(1, 10);
    expect(allocation([])).toEqual([]);
  });
});

describe("valuation", () => {
  it("values balances at the oracle price like the relay, and lists unpriced assets", () => {
    // 14-decimal oracle: USDC at 1.0, XLM at 0.12.
    const prices = { decimals: 14, bySymbol: { USDC: 10n ** 14n, XLM: 12n * 10n ** 12n } };
    const v = valueUsd({ [USDC]: 20n * U, [XLM]: 100n * U }, deploymentAssets(), prices);
    expect(v.usd).toBe(32n * U);
    expect(v.unpriced).toEqual([]);
    const partial = valueUsd({ [USDC]: 20n * U, [XLM]: 100n * U }, deploymentAssets(), { decimals: 14, bySymbol: { USDC: 10n ** 14n } });
    expect(partial.usd).toBe(20n * U);
    expect(partial.unpriced).toEqual(["XLM"]);
    expect(partial.byToken[XLM]).toBeNull();
  });
});

describe("validation never clamps", () => {
  it("checks a proposed owner", () => {
    expect(newOwnerError("", OWNER, null)).toBeNull();
    expect(newOwnerError("GABC", OWNER, null)).toMatch(/56 characters/);
    expect(newOwnerError(VAULT, OWNER, null)).toMatch(/starting with G/);
    expect(newOwnerError(OWNER, OWNER, null)).toMatch(/already owns/);
    expect(newOwnerError(LEADER, OWNER, LEADER)).toMatch(/already the proposed/);
    expect(newOwnerError(` ${LEADER} `, OWNER, null)).toBeNull();
  });
});

describe("relay fallback", () => {
  it("falls back to the chain only when the relay cannot answer", () => {
    expect(relayUnavailable(new RelayError("down", 0))).toBe(true);
    expect(relayUnavailable(new RelayError("indexing", 503))).toBe(true);
    expect(relayUnavailable(new RelayError("bad", 400))).toBe(false);
    expect(relayUnavailable(new Error("x"))).toBe(false);
  });
});

describe("net deposited", () => {
  const summary = {
    vault: VAULT,
    deposits: [{ token: USDC, amount: String(25n * U), from: OWNER, tx: "aa", ledger: 10, at: "2026-12-01T00:00:00Z" }],
    withdrawals: [{ token: USDC, amount: String(5n * U), to: OWNER, tx: "bb", ledger: 11, at: "2026-12-02T00:00:00Z" }],
    netDeposited: { [USDC]: String(20n * U), [XLM]: "0" },
    netDepositedUsd: String(20n * U),
    historyComplete: true,
    since: "2026-11-30T00:00:00Z",
  };

  it("reads the relay's shape and refuses anything else", () => {
    expect(parseVaultSummary(summary)).toMatchObject({ vault: VAULT, netDepositedUsd: String(20n * U), historyComplete: true, since: "2026-11-30T00:00:00Z" });
    expect(parseVaultSummary({ ...summary, since: undefined })?.since).toBeNull();
    expect(parseVaultSummary({ ...summary, netDepositedUsd: null })?.netDepositedUsd).toBeNull();
    expect(parseVaultSummary({ ...summary, netDeposited: { [USDC]: "1.5" } })).toBeNull();
    expect(parseVaultSummary({ ...summary, historyComplete: "yes" })).toBeNull();
    expect(parseVaultSummary({ error: "not found" })).toBeNull();
    expect(parseVaultSummary(null)).toBeNull();
  });

  it("lists non-zero assets, funding asset first, negatives kept", () => {
    const s = parseVaultSummary({ ...summary, netDeposited: { [XLM]: String(-3n * U), [USDC]: String(20n * U) } })!;
    const lines = netDepositedLines(s, deploymentAssets(), USDC);
    expect(lines.map((l) => [l.symbol, l.amount])).toEqual([
      ["USDC", 20n * U],
      ["XLM", -3n * U],
    ]);
    expect(formatToken(lines[1]!.amount)).toBe("-3.00");
    expect(netDepositedLines(parseVaultSummary(summary)!, deploymentAssets(), USDC)).toHaveLength(1);
  });

  it("says a funding-asset net once, in the asset, and adds USD only when it tells something more", () => {
    const usdcOnly = netDeposited(parseVaultSummary(summary)!, deploymentAssets(), USDC);
    expect(usdcOnly.lines.map((l) => [l.symbol, l.amount])).toEqual([["USDC", 20n * U]]);
    expect(usdcOnly).toMatchObject({ usd: 20n * U, showUsd: false, complete: true, fundingSymbol: "USDC" });
    const mixed = netDeposited(parseVaultSummary({ ...summary, netDeposited: { [USDC]: String(20n * U), [XLM]: String(30n * U) }, netDepositedUsd: String(31n * U) })!, deploymentAssets(), USDC);
    expect(mixed.lines.map((l) => l.symbol)).toEqual(["USDC", "XLM"]);
    expect(mixed).toMatchObject({ usd: 31n * U, showUsd: true });
    const xlmOnly = netDeposited(parseVaultSummary({ ...summary, netDeposited: { [XLM]: String(30n * U) }, historyComplete: false })!, deploymentAssets(), USDC);
    expect(xlmOnly).toMatchObject({ showUsd: true, complete: false });
    const zero = netDeposited(parseVaultSummary({ ...summary, netDeposited: {}, netDepositedUsd: "0" })!, deploymentAssets(), USDC);
    expect(zero).toMatchObject({ lines: [], showUsd: false, fundingSymbol: "USDC" });
    // Unpriced: no USD figure to show, the amounts still are.
    expect(netDeposited(parseVaultSummary({ ...summary, netDeposited: { [XLM]: String(U) }, netDepositedUsd: null })!, deploymentAssets(), USDC)).toMatchObject({ usd: null, showUsd: false });
  });

  it("adds the portfolio up per asset, only when every vault's summary is known", () => {
    const a = parseVaultSummary(summary)!;
    const b = parseVaultSummary({ ...summary, netDeposited: { [USDC]: String(5n * U) }, netDepositedUsd: String(5n * U), historyComplete: false })!;
    const both = combinedNetDeposited([
      { summary: a, assets: deploymentAssets(), funding: USDC },
      { summary: b, assets: deploymentAssets(), funding: USDC },
    ])!;
    expect(both.lines.map((l) => [l.symbol, l.amount])).toEqual([["USDC", 25n * U]]);
    expect(both).toMatchObject({ usd: 25n * U, showUsd: false, complete: false, fundingSymbol: "USDC" });
    // Different funding assets: the USD figure is what makes them one number.
    const xlmFunded = parseVaultSummary({ ...summary, netDeposited: { [XLM]: String(10n * U) }, netDepositedUsd: String(U) })!;
    const mixed = combinedNetDeposited([
      { summary: a, assets: deploymentAssets(), funding: USDC },
      { summary: xlmFunded, assets: deploymentAssets(), funding: XLM },
    ])!;
    expect(mixed).toMatchObject({ usd: 21n * U, showUsd: true });
    expect(combinedNetDeposited([{ summary: a, assets: deploymentAssets(), funding: USDC }, { summary: null, assets: deploymentAssets(), funding: USDC }])).toBeNull();
    expect(combinedNetDeposited([{ summary: a, assets: deploymentAssets(), funding: USDC }, { summary: undefined, assets: deploymentAssets() }])).toBeNull();
    expect(combinedNetDeposited([])).toBeNull();
  });

  describe("fetch", () => {
    afterEach(() => vi.unstubAllGlobals());
    const answer = (status: number, body: unknown) => vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status })));

    it("hides the line on an older relay (404) and returns the summary otherwise", async () => {
      answer(404, { error: "not found" });
      await expect(fetchVaultSummary(VAULT)).resolves.toBeNull();
      answer(200, summary);
      await expect(fetchVaultSummary(VAULT)).resolves.toMatchObject({ vault: VAULT });
    });

    it("asks again until the relay's net moves, flagging the figure as updating meanwhile", async () => {
      const qc = new QueryClient();
      const nets = [String(20n * U), String(20n * U), String(25n * U)];
      let calls = 0;
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(JSON.stringify({ ...summary, netDeposited: { [USDC]: nets[Math.min(calls++, nets.length - 1)] } }), { status: 200 })),
      );
      const seen: unknown[] = [];
      const run = awaitSummaryChange(qc, VAULT, USDC, String(20n * U), { tries: 5, everyMs: 1 });
      seen.push(qc.getQueryData(pk.summaryPending(VAULT)));
      await expect(run).resolves.toBe(true);
      expect(calls).toBe(3);
      expect(seen).toEqual([true]);
      expect(qc.getQueryData(pk.summaryPending(VAULT))).toBe(false);
      expect((qc.getQueryData(pk.summary(VAULT)) as { netDeposited: Record<string, string> }).netDeposited[USDC]).toBe(String(25n * U));
    });

    it("gives up after a bounded number of tries, and at once on a relay without summaries", async () => {
      const qc = new QueryClient();
      answer(200, summary);
      await expect(awaitSummaryChange(qc, VAULT, USDC, String(20n * U), { tries: 3, everyMs: 1 })).resolves.toBe(false);
      expect(qc.getQueryData(pk.summaryPending(VAULT))).toBe(false);
      const f = vi.fn(async () => new Response("{}", { status: 404 }));
      vi.stubGlobal("fetch", f);
      await expect(awaitSummaryChange(qc, VAULT, USDC, undefined, { tries: 5, everyMs: 1 })).resolves.toBe(false);
      expect(f).toHaveBeenCalledTimes(1);
    });

    it("reports indexing and outages as relay errors", async () => {
      answer(503, { error: "indexing" });
      await expect(fetchVaultSummary(VAULT)).rejects.toMatchObject({ status: 503 });
      vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("Failed to fetch"))));
      await expect(fetchVaultSummary(VAULT)).rejects.toBeInstanceOf(RelayError);
    });
  });
});

describe("outcomes", () => {
  const rows = [
    { signal: "aa", signalSeq: 9, status: "copied", reason: null, at: "2026-12-07T10:00:00Z" },
    { signal: "bb", signalSeq: 8, status: "skipped", reason: "price_band", at: "2026-12-07T09:00:00Z" },
    { signal: "cc", signalSeq: 7, status: "failed", reason: "other", at: "2026-12-07T08:00:00Z" },
    { signal: "dd", signalSeq: 6, status: "skipped", reason: "some_new_code", at: "2026-12-07T07:00:00Z" },
  ];

  it("reads the relay's shape, maps unknown codes to other, and refuses anything else", () => {
    const parsed = parseVaultOutcomes(rows)!;
    expect(parsed.map((o) => o.reason)).toEqual([null, "price_band", "other", "other"]);
    expect(parseVaultOutcomes({ outcomes: rows })).toBeNull();
    expect(parseVaultOutcomes([{ ...rows[0], signalSeq: "9" }])).toBeNull();
    expect(parseVaultOutcomes([{ ...rows[0], status: "pending" }])).toBeNull();
    expect(parseVaultOutcomes([])).toEqual([]);
  });

  it("lists skips and failures in a sentence each, never copies", () => {
    const missed = missedOutcomes(parseVaultOutcomes(rows));
    expect(missed.map((o) => o.signalSeq)).toEqual([8, 7, 6]);
    expect(missed.map(outcomeSentence)).toEqual([
      "Signal 8 skipped: the pool price was too far from the oracle price.",
      "Signal 7 failed: the copy did not go through. Nothing left your vault.",
      "Signal 6 skipped: the copy did not go through.",
    ]);
    expect(missedOutcomes(null)).toEqual([]);
  });

  describe("fetch", () => {
    afterEach(() => vi.unstubAllGlobals());
    it("hides the list on a relay without the route (404), and reports outages", async () => {
      vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "not found" }), { status: 404 })));
      await expect(fetchVaultOutcomes(VAULT)).resolves.toBeNull();
      vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(rows), { status: 200 })));
      await expect(fetchVaultOutcomes(VAULT)).resolves.toHaveLength(4);
      vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "indexing" }), { status: 503 })));
      await expect(fetchVaultOutcomes(VAULT)).rejects.toMatchObject({ status: 503 });
    });

    it("sends the owner's session token (the relay serves outcomes to the owner only)", async () => {
      const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
        const auth = (init?.headers as Record<string, string> | undefined)?.authorization;
        return auth === "Bearer own3r" ? new Response(JSON.stringify(rows), { status: 200 }) : new Response(JSON.stringify({ error: "owner only" }), { status: 401 });
      });
      vi.stubGlobal("fetch", fetchMock);
      await expect(fetchVaultOutcomes(VAULT)).rejects.toMatchObject({ status: 401 });
      await expect(fetchVaultOutcomes(VAULT, { token: "own3r" })).resolves.toHaveLength(4);
    });
  });

  it("says the buys-per-24-hours limit in the limit's own words, and that a failure moved nothing", () => {
    const [buys] = parseVaultOutcomes([{ signal: "d".repeat(64), signalSeq: 28, status: "skipped", reason: "limit_buys_per_day", at: "2026-12-07T00:00:00Z" }])!;
    expect(outcomeSentence(buys!)).toBe("Signal 28 skipped: this vault had reached its buys per 24 hours.");
    expect(outcomeSentence(buys!)).not.toMatch(/trades per 24 hours/);
  });
});

describe("recording an exit", () => {
  const exit = { withdrawTx: "a".repeat(64), saleTx: "b".repeat(64) };
  const session = (run: (fn: (t: string) => Promise<unknown>) => Promise<unknown>) => ({ status: "unlocked" as const, run: run as never });

  afterEach(() => vi.unstubAllGlobals());

  it("posts both transactions with the owner's token", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const r = await recordExit(VAULT, exit, session(async (fn) => fn("tok")));
    expect(r).toEqual({ state: "recorded" });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toMatch(new RegExp(`/vaults/${VAULT}/exits$`));
    expect((init!.headers as Record<string, string>).authorization).toBe("Bearer tok");
    expect(JSON.parse(String(init!.body))).toEqual(exit);
  });

  it("reads the relay's refusals honestly and never throws", async () => {
    expect(exitRecordFailure(new RelayError("not found", 404))).toEqual({ state: "unsupported" });
    expect(exitRecordFailure(new RelayError("no open copied position in that asset", 409))).toEqual({ state: "rejected", message: "no open copied position in that asset" });
    expect(exitRecordFailure(new RelayError("down", 0)).state).toBe("failed");
    // The relay's RPC a ledger behind: worth asking again, not a refusal.
    expect(exitRecordFailure(new RelayError("sale not found", 422, { code: "sale_not_found" })).state).toBe("failed");
    expect(exitRecordFailure(new RelayError("no position", 422, { code: "no_open_position" })).state).toBe("rejected");
    expect(exitRecordFailure(new RelayError("busy", 503)).state).toBe("failed");
    expect(exitRecordFailure(new RelayError("sign in", 401)).state).toBe("locked");
    const r = await recordExit(VAULT, exit, session(async () => Promise.reject(new RelayError("not found", 404))));
    expect(r.state).toBe("unsupported");
  });
});

describe("copying period", () => {
  it("renews to a fixed new end, computed once", () => {
    expect(renewal(BigInt(NOW + DAY_SECS), 30, NOW)).toEqual({ from: BigInt(NOW + DAY_SECS), to: BigInt(NOW + 30 * DAY_SECS) });
  });

  it("names the time zone in absolute dates", () => {
    expect(formatDateTimeZone(new Date(NOW * 1000))).toMatch(/2027, \d{1,2}:\d\d [AP]M [A-Z]{2,5}([+-]\d{1,2}(:\d\d)?)?$/);
  });
});

describe("who is looking", () => {
  it("tells the owner, the proposed owner, another account and a guest apart", () => {
    expect(vaultViewer(OWNER, null, true, LEADER)).toBe("guest");
    expect(vaultViewer(OWNER, OWNER, true, null)).toBe("owner");
    expect(vaultViewer(OWNER, OWNER, false, null)).toBe("owner-wrong-network");
    expect(vaultViewer(OWNER, LEADER, true, LEADER)).toBe("pending-owner");
    expect(vaultViewer(OWNER, LEADER, true, null)).toBe("other");
    expect(managesVault("owner-wrong-network")).toBe(true);
    expect(managesVault("pending-owner")).toBe(false);
  });
});

/** An ScVal's arm name ("scvU128"), across the SDK's union representations. */
const scType = (v: unknown): string => {
  const o = v as { type?: string; switch?: () => { name: string } };
  return typeof o.switch === "function" ? o.switch().name : String(o.type);
};

describe("exit now: transaction builders", () => {
  const USDC = deployment.assets.USDC!.token;
  const XLM = deployment.assets.XLM!.token;
  const venue = deployment.venues[0]!;
  const VAULT = "CA4V3EHSYANKQZ5X54WSHZVCTAATUHQPA2OIHLU4U3GGZG6ZJM7OYI64";
  const OWNER = "GDZXIGLZRIHW5OEHHLYKKLLJ6XRFIHRMNSKEOFRUSWMBERXQRCFJYZYT";

  it("routes XLM to USDC through the vault's own allowlisted pool, indices from its token list", () => {
    const r = exitRoute([{ pool: venue.pool, tokens: venue.tokens }], XLM, USDC);
    expect(r).toEqual({ pool: venue.pool, inIdx: venue.tokens.indexOf(XLM), outIdx: venue.tokens.indexOf(USDC), feeBps: venue.feeBps });
    // The Testnet pool lists USDC first: selling XLM is 1 -> 0.
    expect([r!.inIdx, r!.outIdx]).toEqual([1, 0]);
    expect(exitRoute([{ pool: venue.pool, tokens: [USDC] }], XLM, USDC)).toBeNull();
    expect(exitRoute([], XLM, USDC)).toBeNull();
    expect(exitRoute([{ pool: "CPOOL", tokens: [XLM, USDC] }], XLM, USDC)?.feeBps).toBeNull();
  });

  it("minimum output: the oracle value less the pool fee and the slippage, cut toward zero", () => {
    // 5 XLM at 0.12 USD, USDC at 1.0 USD (14-decimal oracle): fair 0.6 USDC; less 2% = 0.588.
    const priceIn = 12_000_000_000_000n;
    const priceOut = 100_000_000_000_000n;
    const min = exitMinOut({ amountIn: 50_000_000n, priceIn, priceOut, decimalsIn: 7, decimalsOut: 7, slippageBps: DEFAULT_EXIT_SLIPPAGE_BPS, feeBps: 100 });
    expect(min).toBe(5_880_000n);
    expect(exitMinOut({ amountIn: 50_000_000n, priceIn, priceOut, decimalsIn: 7, decimalsOut: 6, slippageBps: 0, feeBps: 0 })).toBe(600_000n);
    expect(exitMinOut({ amountIn: 0n, priceIn, priceOut, decimalsIn: 7, decimalsOut: 7, slippageBps: 100, feeBps: 100 })).toBe(0n);
    expect(exitMinOut({ amountIn: 1n, priceIn: 0n, priceOut, decimalsIn: 7, decimalsOut: 7, slippageBps: 100, feeBps: 100 })).toBe(0n);
    expect(exitMinOut({ amountIn: 1n, priceIn, priceOut, decimalsIn: 7, decimalsOut: 7, slippageBps: 9_950, feeBps: 100 })).toBe(0n);
  });

  it("step 1 withdraws the whole holding to the owner (i128)", () => {
    const c = withdrawCall(VAULT, XLM, 50_000_000n, OWNER);
    expect(c.contract).toBe(VAULT);
    expect(c.method).toBe("withdraw");
    expect(c.args.map((a) => scValToNative(a))).toEqual([XLM, 50_000_000n, OWNER]);
    expect(scType(c.args[1]!)).toBe("scvI128");
  });

  it("step 2 is the pool's swap from the owner's wallet: owner first, u32 indices, u128 amounts", () => {
    const r = exitRoute([{ pool: venue.pool, tokens: venue.tokens }], XLM, USDC)!;
    const c = sellCall(OWNER, r, XLM, USDC, 50_000_000n, 5_880_000n);
    expect(c.contract).toBe(venue.pool);
    expect(c.method).toBe("swap");
    expect(c.args.map((a) => scValToNative(a))).toEqual([OWNER, 1, 0, 50_000_000n, 5_880_000n]);
    expect(c.args.map(scType)).toEqual(["scvAddress", "scvU32", "scvU32", "scvU128", "scvU128"]);
  });

  it("step 3 pauses the vault", () => {
    expect(pauseCall(VAULT)).toEqual({ contract: VAULT, method: "pause", args: [] });
  });

  it("a sale the pool refuses is said plainly", () => {
    expect(TX_VERB.sell).toBe("sell the asset");
    expect(describeTxError(new Error("HostError: Error(Contract, #2006)"), "sell").message).toMatch(/pay less than your minimum/);
    expect(describeTxError(new Error("HostError: Error(Contract, #13)"), "sell").message).toMatch(/no trustline/);
    expect(describeTxError(new Error("HostError: Error(Contract, #10)"), "sell").message).toMatch(/holds less of this asset/);
  });
});

describe("exit slippage from the pool's quote (round 4, decision 1)", () => {
  // 5 XLM at 0.12 USD, USDC at 1.0 USD: fair 0.6 USDC. Pool fee 1%.
  const base = { amountIn: 50_000_000n, priceIn: 12_000_000_000_000n, priceOut: 100_000_000_000_000n, decimalsIn: 7, decimalsOut: 7, feeBps: 100 };
  const minAt = (bps: number) => exitMinOut({ ...base, slippageBps: bps });

  it("offers up to 5%", () => {
    expect([...EXIT_SLIPPAGE_BPS]).toEqual([50, 100, 200, 300, 500]);
    expect(fairValue(base)).toBe(6_000_000n);
  });

  it("preselects the smallest option whose minimum the live quote meets", () => {
    // The demo pool's case: about 2.47% under the oracle. 1% slippage (2% with the fee) fails, 2% clears.
    const quote = 5_851_788n;
    const p = pickExitSlippage({ ...base, quote });
    expect(p.bps).toBe(200);
    expect(quote >= minAt(200)).toBe(true);
    expect(quote < minAt(100)).toBe(true);
    expect(p.gapBps).toBe(248); // 2.47% rounded toward worse
    // A quote at exactly the minimum clears; one unit under does not.
    expect(pickExitSlippage({ ...base, quote: minAt(50) }).bps).toBe(50);
    expect(pickExitSlippage({ ...base, quote: minAt(50) - 1n }).bps).toBe(100);
    // A pool paying more than the oracle: the smallest option, a negative gap.
    expect(pickExitSlippage({ ...base, quote: 6_100_000n })).toEqual({ bps: 50, gapBps: -166 });
  });

  it("says when no option clears, so the dialog offers Withdraw only", () => {
    const p = pickExitSlippage({ ...base, quote: minAt(500) - 1n });
    expect(p.bps).toBeNull();
    expect(p.gapBps).toBeGreaterThan(600);
    expect(pickExitSlippage({ ...base, quote: 0n }).bps).toBeNull();
  });

  it("measures the gap rounded toward worse, and finds the deployment's pool for the studio", () => {
    expect(quoteGapBps(5_879_999n, 6_000_000n)).toBe(201);
    expect(quoteGapBps(5_880_000n, 6_000_000n)).toBe(200);
    expect(quoteGapBps(1n, 0n)).toBeNull();
    const venue = deployment.venues[0]!;
    expect(sellRoute(XLM, USDC)).toMatchObject({ pool: venue.pool, inIdx: venue.tokens.indexOf(XLM), outIdx: venue.tokens.indexOf(USDC) });
    expect(sellRoute(XLM, XLM)).toBeNull();
  });
});

describe("exits kept in this browser (round 4, decision 2)", () => {
  const memory = (): KeyValueStore & { data: Map<string, string> } => {
    const data = new Map<string, string>();
    return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v), removeItem: (k) => void data.delete(k) };
  };
  const T0 = 1_800_000_000_000;
  const entry = (over: Partial<PendingExit> = {}): PendingExit => ({
    vault: VAULT,
    owner: OWNER,
    asset: XLM,
    symbol: "XLM",
    decimals: 7,
    amount: String(5n * U),
    withdrawTx: "a".repeat(64),
    saleTx: null,
    copied: true,
    at: T0,
    ...over,
  });

  it("keeps the withdrawal, then its sale, until it is settled", () => {
    const store = memory();
    savePendingExit(entry(), store, T0);
    expect(readPendingExits(store, T0)).toEqual([entry()]);
    setPendingExitSale("a".repeat(64), "b".repeat(64), store, T0);
    expect(readPendingExits(store, T0)[0]!.saleTx).toBe("b".repeat(64));
    // A later write without the sale never forgets it.
    savePendingExit(entry(), store, T0);
    expect(readPendingExits(store, T0)[0]!.saleTx).toBe("b".repeat(64));
    savePendingExit(entry({ withdrawTx: "c".repeat(64) }), store, T0);
    expect(readPendingExits(store, T0)).toHaveLength(2);
    removePendingExit("a".repeat(64), store, T0);
    expect(readPendingExits(store, T0).map((e) => e.withdrawTx)).toEqual(["c".repeat(64)]);
    removePendingExit("c".repeat(64), store, T0);
    expect(store.data.size).toBe(0);
  });

  it("drops entries past their time, unreadable ones, and survives broken storage", () => {
    const store = memory();
    store.setItem("sigmax.exits.pending", JSON.stringify([entry(), entry({ withdrawTx: "not a hash" }), { junk: true }]));
    expect(readPendingExits(store, T0)).toHaveLength(1);
    expect(readPendingExits(store, T0 + PENDING_EXIT_TTL_MS)).toHaveLength(0);
    store.setItem("sigmax.exits.pending", "{not json");
    expect(readPendingExits(store, T0)).toEqual([]);
    expect(readPendingExits(null, T0)).toEqual([]);
    const full: KeyValueStore = { getItem: () => null, setItem: () => { throw new Error("quota"); }, removeItem: () => undefined };
    expect(() => savePendingExit(entry(), full, T0)).not.toThrow();
  });

  it("retries until recorded or refused for good", () => {
    expect(exitRecordFinal({ state: "recorded" })).toBe(true);
    expect(exitRecordFinal({ state: "rejected", code: "no_open_position" })).toBe(true);
    expect(exitRecordFinal({ state: "unsupported" })).toBe(true);
    // No answer, a server error, "not found yet" on the relay's RPC, or a session that ended: kept and tried again.
    expect(exitRecordFinal(exitRecordFailure(new RelayError("down", 0)))).toBe(false);
    expect(exitRecordFinal(exitRecordFailure(new RelayError("busy", 503)))).toBe(false);
    expect(exitRecordFinal(exitRecordFailure(new RelayError("sale not found", 422, { code: "sale_not_found" })))).toBe(false);
    expect(exitRecordFinal(exitRecordFailure(new RelayError("sign in", 401)))).toBe(false);
    expect(exitRecordFinal(exitRecordFailure(new RelayError("already", 409, { code: "already_recorded" })))).toBe(true);
    expect(exitRecordFinal(exitRecordFailure(new RelayError("no position", 422, { code: "no_open_position" })))).toBe(true);
  });

  it("says a refusal in words, never the relay's raw text", () => {
    const r = exitRecordFailure(new RelayError("the withdrawal is not of an open trade of this vault: it holds no open position in that asset", 422, { code: "no_open_position" }));
    expect(r).toMatchObject({ state: "rejected", code: "no_open_position" });
    expect(exitRefusalText(r, "XLM", false)).toBe("This XLM was not bought by a copied trade, so History does not list the sale.");
    expect(exitRefusalText({ code: "sale_too_late" }, "XLM", true)).toMatch(/more than an hour after the withdrawal, so it can't be linked to the trade/);
    for (const code of ["no_open_position", "sale_too_late", "already_recorded", "not_owner", "wrong_pair", undefined]) {
      const t = exitRefusalText({ code }, "XLM", true);
      expect(t).not.toMatch(/relay:|\(|: it holds/);
    }
  });
});

describe("net deposited after an exit (round 4)", () => {
  const summary = (net: Record<string, string>, usd: string | null = "0") =>
    parseVaultSummary({ vault: VAULT, deposits: [], withdrawals: [], netDeposited: net, netDepositedUsd: usd, historyComplete: true, since: null })!;

  it("never shows a negative amount of a traded asset: the funding net, plus trades", () => {
    const n = netDeposited(summary({ [USDC]: String(20n * U), [XLM]: String(-49_700_000n) }, String(19n * U)), deploymentAssets(), USDC);
    expect(n.lines.map((l) => [l.symbol, l.amount])).toEqual([["USDC", 20n * U]]);
    expect(n.fromTrades.map((l) => [l.symbol, l.amount])).toEqual([["XLM", 49_700_000n]]);
    // The relay's USD counts the withdrawn XLM against the deposit: left out.
    expect(n).toMatchObject({ usd: null, showUsd: false });
    // A negative funding net is still said (more was taken out than put in).
    expect(netDeposited(summary({ [USDC]: String(-2n * U) }), deploymentAssets(), USDC).lines[0]!.amount).toBe(-2n * U);
  });

  it("adds vaults up after splitting each, so one vault's exit never cancels another's deposit", () => {
    const a = summary({ [USDC]: String(10n * U), [XLM]: String(-5n * U) });
    const b = summary({ [USDC]: String(10n * U), [XLM]: String(5n * U) });
    const c = combinedNetDeposited([
      { summary: a, assets: deploymentAssets(), funding: USDC },
      { summary: b, assets: deploymentAssets(), funding: USDC },
    ])!;
    expect(c.lines.map((l) => [l.symbol, l.amount])).toEqual([
      ["USDC", 20n * U],
      ["XLM", 5n * U],
    ]);
    expect(c.fromTrades.map((l) => [l.symbol, l.amount])).toEqual([["XLM", 5n * U]]);
    expect(c.usd).toBeNull();
  });
});
