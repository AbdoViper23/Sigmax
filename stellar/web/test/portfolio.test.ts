import type { Policy, VaultState } from "@sigmax/stellar-client";
import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

import { deployment, deploymentAssets } from "@/lib/deployment";
import { DAY_SECS } from "@/lib/policy";
import { formatToken } from "@/lib/format";
import {
  awaitSummaryChange,
  entriesLast24h,
  fetchVaultSummary,
  formatDateTimeZone,
  managesVault,
  netDepositedLines,
  newOwnerError,
  parseVaultSummary,
  pk,
  relayUnavailable,
  renewal,
  totalNetDepositedUsd,
  tradesLast24h,
  valueUsd,
  vaultStatus,
  vaultViewer,
} from "@/lib/portfolio";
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

  it("sums the portfolio only when every vault reports a figure", () => {
    expect(totalNetDepositedUsd([{ vault: VAULT, leader: null, netDepositedUsd: String(20n * U) }, { vault: VAULT, leader: null, netDepositedUsd: "5" }])).toBe(20n * U + 5n);
    expect(totalNetDepositedUsd([{ vault: VAULT, leader: null, netDepositedUsd: String(20n * U) }, { vault: VAULT, leader: null }])).toBeNull();
    expect(totalNetDepositedUsd([{ vault: VAULT, leader: null, netDepositedUsd: null }])).toBeNull();
    expect(totalNetDepositedUsd([])).toBeNull();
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
