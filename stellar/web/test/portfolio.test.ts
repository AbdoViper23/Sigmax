import type { Policy, VaultState } from "@sigmax/stellar-client";
import { describe, expect, it } from "vitest";

import { deployment, deploymentAssets } from "@/lib/deployment";
import { DAY_SECS } from "@/lib/policy";
import { amountError, entriesLast24h, newOwnerError, relayUnavailable, tradePrice, tradesLast24h, valueUsd, vaultStatus, vaultTxProblem } from "@/lib/portfolio";
import { RelayError } from "@/lib/relay";
import type { VaultView } from "@/lib/vault";
import { WalletError } from "@/lib/wallet/adapter";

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

  it("quotes a fill in USDC per XLM, as a bound when the fill is unknown", () => {
    const buy = tradePrice({ tokenIn: USDC, tokenOut: XLM, amountIn: String(12n * U), amountOut: String(100n * U), minOut: "1" });
    expect(buy).toMatchObject({ quote: "USDC", base: "XLM", bound: "exact" });
    expect(buy!.value).toBeCloseTo(0.12);
    const sell = tradePrice({ tokenIn: XLM, tokenOut: USDC, amountIn: String(100n * U), amountOut: null, minOut: String(11n * U) });
    expect(sell).toMatchObject({ quote: "USDC", base: "XLM", bound: "at least" });
    expect(sell!.value).toBeCloseTo(0.11);
  });
});

describe("validation never clamps", () => {
  it("reports amounts instead of fixing them", () => {
    expect(amountError("", "deposit", "USDC", 10n * U)).toMatch(/Enter an amount/);
    expect(amountError("1.123456789", "deposit", "USDC", 10n * U)).toMatch(/7 decimals/);
    expect(amountError("0", "withdraw", "USDC", 10n * U)).toMatch(/above 0/);
    expect(amountError("11", "deposit", "USDC", 10n * U)).toMatch(/Your wallet holds 10 USDC/);
    expect(amountError("11", "withdraw", "USDC", 10n * U)).toMatch(/The vault holds 10 USDC/);
    expect(amountError("10", "withdraw", "USDC", 10n * U)).toBeNull();
    expect(amountError("5", "deposit", "USDC", undefined)).toBeNull();
  });

  it("checks a proposed owner", () => {
    expect(newOwnerError("", OWNER, null)).toBeNull();
    expect(newOwnerError("GABC", OWNER, null)).toMatch(/56 characters/);
    expect(newOwnerError(VAULT, OWNER, null)).toMatch(/starting with G/);
    expect(newOwnerError(OWNER, OWNER, null)).toMatch(/already owns/);
    expect(newOwnerError(LEADER, OWNER, LEADER)).toMatch(/already the proposed/);
    expect(newOwnerError(` ${LEADER} `, OWNER, null)).toBeNull();
  });
});

describe("failed writes, said plainly", () => {
  it("reads contract errors in the light of the action", () => {
    const e = new Error("simulation failed: HostError: Error(Contract, #10)");
    expect(vaultTxProblem(e, "deposit").message).toMatch(/Your wallet holds less/);
    expect(vaultTxProblem(e, "withdraw").message).toMatch(/The vault holds less/);
    expect(vaultTxProblem(new Error("HostError: Error(Contract, #22)"), "cancel").message).toMatch(/No owner handover/);
    expect(vaultTxProblem(new Error("HostError: Error(Contract, #1)"), "limits").message).toMatch(/refused these limits/);
    expect(vaultTxProblem(new WalletError("User declined", "rejected"), "pause").message).toMatch(/declined in your wallet/);
    const other = vaultTxProblem(new Error("weird"), "renew");
    expect(other.message).toMatch(/Could not renew the delegation/);
    expect(other.detail).toBe("weird");
  });

  it("falls back to the chain only when the relay cannot answer", () => {
    expect(relayUnavailable(new RelayError("down", 0))).toBe(true);
    expect(relayUnavailable(new RelayError("indexing", 503))).toBe(true);
    expect(relayUnavailable(new RelayError("bad", 400))).toBe(false);
    expect(relayUnavailable(new Error("x"))).toBe(false);
  });
});
