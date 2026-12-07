import { describe, expect, it } from "vitest";

import { deployment } from "@/lib/deployment";
import {
  copyRate,
  filterLeaders,
  fundsShare,
  indexProgress,
  isIndexing,
  plainPercent,
  signalOutcome,
  signalScale,
  sortLeaders,
  tradeView,
  verifiedDomain,
  type LeaderIdentity,
} from "@/lib/leaders";
import { RelayError, type CopiedTrade, type IndexStatus, type LeaderSignal, type LeaderSummary } from "@/lib/relay";

const leader = (address: string, followers: number, usd: string, last: string | null): LeaderSummary => ({
  address,
  signals: 1,
  lastSignalAt: last,
  followers,
  delegatedUsd: usd,
  copiedTrades: 0,
});
const A = leader("GAAA", 1, "500", "2026-12-06T10:00:00Z");
const B = leader("GBBB", 5, "100", "2026-12-06T09:00:00Z");
const C = leader("GCCC", 5, "900", null);

const signal = (vaults: LeaderSignal["vaults"]): LeaderSignal => ({ commitment: "ab", seq: 1, committedAt: "2026-12-06T10:00:00Z", ledger: 1, tx: "cd", vaults });

describe("directory", () => {
  it("sorts by followers, funds and recent activity with stable tie-breaks", () => {
    expect(sortLeaders([A, B, C], "followers").map((l) => l.address)).toEqual(["GCCC", "GBBB", "GAAA"]);
    expect(sortLeaders([A, B, C], "funds").map((l) => l.address)).toEqual(["GCCC", "GAAA", "GBBB"]);
    expect(sortLeaders([A, B, C], "recent").map((l) => l.address)).toEqual(["GAAA", "GBBB", "GCCC"]);
  });

  it("searches addresses case-insensitively", () => {
    expect(filterLeaders([A, B, C], " gb ").map((l) => l.address)).toEqual(["GBBB"]);
    expect(filterLeaders([A, B, C], "")).toHaveLength(3);
  });

  it("scales funds against the largest", () => {
    const s = fundsShare([A, B, C]);
    expect(s.get("GCCC")).toBe(1);
    expect(s.get("GBBB")).toBeCloseTo(0.1111, 3);
    expect(fundsShare([leader("GZ", 0, "0", null)]).get("GZ")).toBe(0);
  });
});

describe("signals", () => {
  it("computes copies that went through over relay-run signals only", () => {
    const rate = copyRate([
      signal({ submitted: 48, skipped: 1, failed: 1, source: "relay" }),
      signal({ submitted: 50, skipped: null, failed: null, source: "chain" }),
      signal({ submitted: 2, skipped: 0, failed: 0, source: "relay" }),
    ])!;
    expect(rate).toEqual({ submitted: 50, total: 52, ratio: 50 / 52, signals: 2 });
    expect(copyRate([signal({ submitted: 50, skipped: null, failed: null, source: "chain" })])).toBeNull();
    expect(copyRate([signal({ submitted: 0, skipped: 0, failed: 0, source: "relay" })])).toBeNull();
  });

  it("describes one signal's outcome", () => {
    const one = signalOutcome(signal({ submitted: 1, skipped: null, failed: null, source: "chain" }));
    expect(one.headline).toBe("1 copy seen on-chain");
    expect(one.parts).toEqual([{ label: "copied", count: 1, tone: "success" }]);
    const o = signalOutcome(signal({ submitted: 3, skipped: 1, failed: 0, source: "relay" }));
    expect(o.headline).toBe("3 of 4 vaults copied");
    // Only segments with a count: never an empty one.
    expect(o.parts.map((p) => [p.label, p.count])).toEqual([
      ["copied", 3],
      ["skipped", 1],
    ]);
    expect(o.zero).toBe(false);
  });

  it("says what is proven when no vault copied, never 'skips not known', with no bar", () => {
    const chain = signalOutcome(signal({ submitted: 0, skipped: null, failed: null, source: "chain" }));
    expect(chain).toEqual({ headline: "No copies seen on-chain", parts: [], zero: true, known: false });

    const skipped = signalOutcome(signal({ submitted: 0, skipped: 2, failed: 1, source: "relay" }));
    expect(skipped.headline).toBe("0 of 3 vaults copied");
    expect(skipped.zero).toBe(true);
    expect(skipped.parts.map((p) => p.label)).toEqual(["skipped", "failed"]);

    const none = signalOutcome(signal({ submitted: 0, skipped: 0, failed: 0, source: "relay" }));
    // 0/0/0 from the relay: nobody following, or the enclave could not serve the run. True in both.
    expect(none).toEqual({ headline: "No vault copied it", parts: [], zero: true, known: true });
    expect(none.headline).not.toMatch(/following/);

    for (const o of [chain, skipped, none]) expect(o.headline).not.toMatch(/not known/);
  });

  it("scales bars to the busiest signal and states rates without a sign", () => {
    expect(signalScale([signal({ submitted: 2, skipped: 1, failed: null, source: "relay" }), signal({ submitted: 0, skipped: null, failed: null, source: "chain" })])).toBe(3);
    expect(signalScale([])).toBe(1);
    expect(plainPercent(50 / 52)).toBe("96%");
  });
});

describe("trades", () => {
  const usdc = deployment.assets.USDC!.token;
  const xlm = deployment.assets.XLM!.token;
  const base = { vault: "C", signal: "s", leader: "G", pool: "P", minOut: "0", usdValue: "0", tx: "t", ledger: 1, at: "2026-12-06T10:00:00Z" };

  it("reads a sell of XLM for USDC with its price", () => {
    const t: CopiedTrade = { ...base, tokenIn: xlm, tokenOut: usdc, amountIn: "203778502", amountOut: "23065587" };
    const v = tradeView(t);
    expect(v.side).toBe("Sell");
    expect(v.asset).toBe("XLM");
    expect(v.price).toBeCloseTo(0.11319, 4);
    expect(v.bound).toBe("exact");
  });

  it("reads a buy with an unknown output as a bound from the vault's floor", () => {
    const t: CopiedTrade = { ...base, tokenIn: usdc, tokenOut: xlm, amountIn: "50000000", amountOut: null, minOut: "400000000" };
    expect(tradeView(t)).toEqual({ side: "Buy", asset: "XLM", quote: "USDC", price: 0.125, bound: "at most" });
    expect(tradeView({ ...t, minOut: "0" }).price).toBeNull();
  });

  it("reads a sell with an unknown output as an 'at least' price", () => {
    const t: CopiedTrade = { ...base, tokenIn: xlm, tokenOut: usdc, amountIn: "100000000", amountOut: null, minOut: "11000000" };
    const v = tradeView(t);
    expect(v.bound).toBe("at least");
    expect(v.price).toBeCloseTo(0.11, 6);
  });
});

describe("indexing", () => {
  const status = (s: Partial<IndexStatus>): IndexStatus => ({
    ready: false,
    caughtUp: false,
    nextLedger: 150,
    latestLedger: 200,
    oldestRetainedLedger: 90,
    historyFromLedger: 100,
    gaps: [],
    snapshotAt: null,
    factoryVaults: 0,
    signals: 0,
    swaps: 0,
    lastError: null,
    ...s,
  });

  it("measures progress from the first ledger kept, guarding unknown fields", () => {
    expect(indexProgress(status({}))).toBe(0.5);
    expect(indexProgress(status({ ready: true }))).toBe(1);
    expect(indexProgress(status({ latestLedger: null }))).toBeNull();
    expect(indexProgress(status({ historyFromLedger: null, oldestRetainedLedger: null }))).toBeNull();
    expect(indexProgress(undefined)).toBeNull();
  });

  it("treats a 503 as indexing, not an error", () => {
    expect(isIndexing(new RelayError("still reading", 503))).toBe(true);
    expect(isIndexing(new RelayError("gone", 0))).toBe(false);
    expect(isIndexing(new Error("x"))).toBe(false);
  });
});

describe("verified domain", () => {
  const G = "GAWDI7743MHYYHXL3NXTQWQ76WZJOLQZXPC7DU4MORMRZT6TMK75JV4P";
  const id = (o: Partial<LeaderIdentity>): LeaderIdentity => ({ address: G, homeDomain: "example.com", verified: true, checkedAt: "2026-12-07T10:00:00.000Z", ...o });

  it("shows the domain only when the check passed for this address", () => {
    expect(verifiedDomain(id({}), G)).toEqual({ domain: "example.com", checkedAt: "2026-12-07T10:00:00.000Z" });
    expect(verifiedDomain(id({ homeDomain: "Sub.Example.COM" }), G)?.domain).toBe("sub.example.com");
  });

  it("shows nothing when not verified, not checked, or for another address", () => {
    expect(verifiedDomain(id({ verified: false, reason: "not listed in ACCOUNTS" }), G)).toBeNull();
    expect(verifiedDomain(undefined, G)).toBeNull();
    expect(verifiedDomain(null, G)).toBeNull();
    expect(verifiedDomain(id({ address: "GOTHER" }), G)).toBeNull();
    // A truthy value that is not `true` does not count.
    expect(verifiedDomain({ ...id({}), verified: "yes" as unknown as boolean }, G)).toBeNull();
  });

  it("never passes on a value that is not a plain DNS name", () => {
    for (const bad of [null, "", "localhost", "example.com/evil", "https://example.com", "example.com:8443", "127.0.0.1", "exa mple.com", "-a.com", "a..com", "javascript:alert(1)", `${"a".repeat(64)}.com`]) {
      expect(verifiedDomain(id({ homeDomain: bad }), G), String(bad)).toBeNull();
    }
    expect(verifiedDomain(id({ homeDomain: "xn--bcher-kva.example" }), G)?.domain).toBe("xn--bcher-kva.example");
  });
});
