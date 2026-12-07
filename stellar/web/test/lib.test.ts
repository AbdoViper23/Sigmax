import { describe, expect, it } from "vitest";

import { stellarIdenticon } from "@/lib/identicon";
import { formatAmount, formatBps, formatPercent, formatRelative, formatUsd, parseAmount, plainAmount, shortAddress, toDate, tryParseAmount } from "@/lib/format";
import { buildPolicy, defaultPolicyForm, delegationState, policyErrors } from "@/lib/policy";
import { deploymentAssets } from "@/lib/deployment";
import { networkTabFor } from "@/lib/network";

const LEADER = "GBHR6NSBSR36O5ZT3QEE42YY5I26KIV24KEQJAIU75OYAO6BAKRSN5QO";
const VAULT = "CA4LEW3SHJZSPGP2PINMNHJEWGICXNOJPDOH5ZGJVSIRTLQPHIQT4E72";

describe("format", () => {
  it("formats 7-decimal amounts without rounding up", () => {
    expect(formatAmount(12_345_678_9999n)).toBe("12,345.6789");
    expect(formatAmount("10000000")).toBe("1");
    expect(formatAmount(15_000_000n, { digits: 2, fixed: true })).toBe("1.50");
    expect(formatAmount(-12_500_000n)).toBe("-1.25");
    expect(formatUsd(499_700_000n)).toBe("$49.97");
    expect(formatUsd(-10_000_000n)).toBe("-$1.00");
  });

  it("parses amounts exactly and refuses more than 7 decimals", () => {
    expect(parseAmount("49.97")).toBe(499_700_000n);
    expect(parseAmount(" 1 ")).toBe(10_000_000n);
    expect(() => parseAmount("1.12345678")).toThrow(/7 decimals/);
    expect(tryParseAmount("-1")).toBeNull();
    expect(plainAmount(parseAmount("1234.5"))).toBe("1234.5");
  });

  it("formats percentages, times and addresses", () => {
    expect(formatBps(2500)).toBe("25%");
    expect(formatBps(125)).toBe("1.25%");
    expect(formatPercent(0.0123)).toBe("+1.23%");
    expect(toDate(1_700_000_000).getTime()).toBe(1_700_000_000_000);
    expect(toDate(1_700_000_000_000).getTime()).toBe(1_700_000_000_000);
    expect(toDate("2026-12-06T16:43:16Z").toISOString()).toBe("2026-12-06T16:43:16.000Z");
    expect(formatRelative(Date.now() - 3 * 60_000)).toBe("3 minutes ago");
    expect(shortAddress(LEADER)).toBe("GBHR…N5QO");
  });
});

describe("identicon (LOBSTR port)", () => {
  // Reference vectors computed with stellar-identicon-js 1.0.0's own functions.
  it.each([
    [LEADER, ["0011100", "0110110", "0100010", "0001000", "1001001", "0100010", "0111110"], "rgb(204, 165, 61)"],
    [VAULT, ["0101010", "1011101", "0111110", "0010100", "0011100", "1010101", "0111110"], "rgb(88, 61, 204)"],
  ])("matches the original for %s", (address, rows, color) => {
    const icon = stellarIdenticon(address);
    expect(icon.matrix.map((r) => r.map((x) => (x ? 1 : 0)).join(""))).toEqual(rows);
    expect(icon.color).toBe(color);
  });
});

describe("policy", () => {
  it("builds the default policy for a leader", () => {
    const p = buildPolicy(defaultPolicyForm(LEADER));
    expect(p.leader).toBe(LEADER);
    expect(p.maxTradeBps).toBe(10_000);
    expect(p.maxTradeUsd).toBe(500_000_000n);
    expect(p.assets).toEqual(deploymentAssets());
  });

  it("reports, never clamps, an oracle band above 5%", () => {
    const errors = policyErrors({ ...defaultPolicyForm(LEADER), bandPct: "5.01" }, deploymentAssets());
    expect(errors.bandPct).toMatch(/at most|from 0.01% to 5%/);
    expect(() => buildPolicy({ ...defaultPolicyForm(LEADER), bandPct: "6" })).toThrow();
  });

  it("requires the daily limit to cover one trade", () => {
    const errors = policyErrors({ ...defaultPolicyForm(LEADER), maxTradeUsd: "100", maxDailyUsd: "50" }, deploymentAssets());
    expect(errors.maxDailyUsd).toBe("Must be at least the per-trade limit.");
  });

  it("tells ending and ended delegations apart", () => {
    const now = 1_000_000;
    expect(delegationState(BigInt(now - 1), now).expired).toBe(true);
    expect(delegationState(BigInt(now + 3 * 86_400), now)).toMatchObject({ expired: false, endsSoon: true });
    expect(delegationState(BigInt(now + 30 * 86_400), now).endsSoon).toBe(false);
  });
});

describe("network tabs", () => {
  it("opens the tab that holds a section, and Enclave for anything else", () => {
    expect(networkTabFor("governance")).toBe("contracts");
    expect(networkTabFor("indexer")).toBe("market");
    expect(networkTabFor("risks")).toBe("risks");
    expect(networkTabFor("")).toBe("enclave");
    expect(networkTabFor("nope")).toBe("enclave");
  });
});
