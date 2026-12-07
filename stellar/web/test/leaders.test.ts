import { describe, expect, it } from "vitest";

import { deployment } from "@/lib/deployment";
import * as leaders from "@/lib/leaders";
import {
  filterLeaders,
  fundsShare,
  indexProgress,
  isIndexing,
  notCopied,
  reasonsLine,
  heldNoneOf,
  rowScale,
  signalOutcome,
  signalReasons,
  signalScale,
  signalStrip,
  signalsHeading,
  sortLeaders,
  tradeSignalLabel,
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

const signal = (vaults: LeaderSignal["vaults"], extra: Partial<LeaderSignal> = {}): LeaderSignal => ({
  commitment: "ab",
  seq: 1,
  committedAt: "2026-12-06T10:00:00Z",
  ledger: 1,
  tx: "cd",
  vaults,
  ...extra,
});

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
  it("never computes a public success rate (decision 4)", () => {
    expect("copyRate" in leaders).toBe(false);
    expect("plainPercent" in leaders).toBe(false);
  });

  it("says 'Latest N of M' only when the list is partial, and works without a total", () => {
    expect(signalsHeading(20, 26)).toBe("Latest 20 of 26 signals");
    expect(signalsHeading(20, 20)).toBe("20 signals");
    expect(signalsHeading(1)).toBe("1 signal");
    // An older relay sends no signalsTotal: the count shown, never "all".
    expect(signalsHeading(20, undefined)).toBe("20 signals");
    expect(signalsHeading(200, 1_218)).toBe("Latest 200 of 1,218 signals");
  });

  it("puts the relay's reason counts into words, and says nothing without them", () => {
    const s = signal({ submitted: 0, skipped: 3, failed: 1, source: "relay" }, { reasons: { price_band: 1, no_balance: 2, other: 1 } });
    expect(signalReasons(s).map((r) => [r.reason, r.count])).toEqual([
      ["no_balance", 2],
      ["price_band", 1],
      ["other", 1],
    ]);
    // "Held none to sell" is not a miss (round 4): the headline says it, the reasons line leaves it out.
    expect(reasonsLine(s)).toBe("Why vaults did not copy it: the pool price was too far from the oracle price (1 vault); the copy did not go through (1 vault).");
    expect(reasonsLine(signal({ submitted: 1, skipped: 1, failed: 0, source: "relay" }, { reasons: { no_balance: 1 } }))).toBeNull();
    // Misses counted but no reason kept: "not recorded". Chain-only, `{}` (every vault copied) or zero counts: no line at all.
    expect(reasonsLine(signal({ submitted: 0, skipped: 2, failed: 0, source: "relay" }))).toBe("Reason not recorded: Sigmax kept no outcome for this older signal.");
    expect(reasonsLine(signal({ submitted: 0, skipped: null, failed: null, source: "chain" }))).toBeNull();
    expect(reasonsLine(signal({ submitted: 1, skipped: 0, failed: 0, source: "relay" }, { reasons: {} }))).toBeNull();
    expect(reasonsLine(signal({ submitted: 1, skipped: 0, failed: 0, source: "relay" }, { reasons: { paused: 0 } }))).toBeNull();
    // A code this app does not know yet counts as "another reason", never as free text.
    const unknown = signal({ submitted: 0, skipped: 1, failed: 0, source: "relay" }, { reasons: { brand_new: 1 } as never });
    expect(reasonsLine(unknown)).toBe("Why vaults did not copy it: the copy did not go through (1 vault).");
  });

  it("draws a close's 'held none to sell' as neutral, not as a skip (round 4)", () => {
    const close = signal({ submitted: 1, skipped: 1, failed: 0, source: "relay" }, { reasons: { no_balance: 1 } });
    expect(heldNoneOf(close)).toBe(1);
    const o = signalOutcome(close);
    expect(o.headline).toBe("Sold in 1 vault; 1 held none");
    expect(o.parts).toEqual([
      { label: "sold", count: 1, tone: "success" },
      { label: "held none", count: 1, tone: "neutral" },
    ]);
    // A real skip beside it stays amber; held-none never exceeds the skips counted.
    const mixed = signalOutcome(signal({ submitted: 0, skipped: 2, failed: 0, source: "relay" }, { reasons: { no_balance: 5, price_band: 1 } }));
    expect(mixed.parts.map((p) => [p.label, p.count, p.tone])).toEqual([
      ["held none", 2, "neutral"],
    ]);
    expect(signalOutcome(signal({ submitted: 0, skipped: 1, failed: 0, source: "relay" }, { reasons: { no_balance: 1 } })).headline).toBe("The vault held none to sell");
    // Not a copy that was not made.
    expect(notCopied([close])).toBeNull();
  });

  it("lists signals oldest first, copied when any vault copied", () => {
    const list = [
      signal({ submitted: 1, skipped: 0, failed: 0, source: "relay" }, { seq: 3 }),
      signal({ submitted: 0, skipped: 1, failed: 0, source: "relay" }, { seq: 2 }),
      signal({ submitted: 0, skipped: null, failed: null, source: "chain" }, { seq: 1 }),
    ];
    expect(signalStrip(list)).toEqual([
      { seq: 1, copied: false },
      { seq: 2, copied: false },
      { seq: 3, copied: true },
    ]);
    // Same signals given oldest first: same result, input untouched.
    const asc = [...list].reverse();
    expect(signalStrip(asc).map((c) => c.seq)).toEqual([1, 2, 3]);
    expect(asc.map((s) => s.seq)).toEqual([1, 2, 3]);
  });

  it("fills a relay-run row's bar against its own vaults, a chain-only row against the list (round 4)", () => {
    const list = [signal({ submitted: 2, skipped: 0, failed: 0, source: "relay" }), signal({ submitted: 1, skipped: 0, failed: 0, source: "relay" }), signal({ submitted: 5, skipped: null, failed: null, source: "chain" })];
    const scale = signalScale(list);
    expect(scale).toBe(5);
    // "1 of 1 vault copied" is a full bar.
    expect(rowScale(list[1]!, scale)).toBe(1);
    expect(rowScale(list[0]!, scale)).toBe(2);
    expect(rowScale(list[2]!, scale)).toBe(5);
  });

  it("counts copies not made over relay-run signals, newest first", () => {
    const list = [
      signal({ submitted: 2, skipped: 0, failed: 0, source: "relay" }, { seq: 9 }),
      signal({ submitted: 0, skipped: null, failed: null, source: "chain" }, { seq: 8 }),
      signal({ submitted: 0, skipped: 1, failed: 0, source: "relay" }, { seq: 7 }),
      signal({ submitted: 1, skipped: 1, failed: 1, source: "relay" }, { seq: 5 }),
    ];
    const m = notCopied(list)!;
    expect(m.count).toBe(3);
    expect(m.first.seq).toBe(7);
    expect(notCopied([signal({ submitted: 2, skipped: 0, failed: 0, source: "relay" })])).toBeNull();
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

  it("scales bars to the busiest signal", () => {
    expect(signalScale([signal({ submitted: 2, skipped: 1, failed: null, source: "relay" }), signal({ submitted: 0, skipped: null, failed: null, source: "chain" })])).toBe(3);
    expect(signalScale([])).toBe(1);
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

describe("trade signal labels", () => {
  const map = (c: string) => (c === "known" ? "Signal 3" : undefined);
  it("uses the relay's signalSeq first, then the caller's map, else nothing", () => {
    expect(tradeSignalLabel({ signal: "known", signalSeq: 6 }, map)).toBe("Signal 6");
    expect(tradeSignalLabel({ signal: "f548", signalSeq: 0 })).toBe("Signal 0");
    // An older relay (no field) or an unindexed signal (null): fall back.
    expect(tradeSignalLabel({ signal: "known" }, map)).toBe("Signal 3");
    expect(tradeSignalLabel({ signal: "known", signalSeq: null }, map)).toBe("Signal 3");
    expect(tradeSignalLabel({ signal: "f548" }, map)).toBeUndefined();
    expect(tradeSignalLabel({ signal: "f548", signalSeq: null })).toBeUndefined();
  });
});

describe("profile tabs", () => {
  it("accepts only the four tab ids", () => {
    expect(leaders.LEADER_TABS).toEqual(["trades", "signals", "trust", "costs"]);
    expect(leaders.isLeaderTab("signals")).toBe(true);
    expect(leaders.isLeaderTab("x")).toBe(false);
    expect(leaders.isLeaderTab(undefined)).toBe(false);
  });
});
