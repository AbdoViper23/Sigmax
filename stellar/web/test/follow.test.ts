import { describe, expect, it } from "vitest";

import { deploymentAssets, deployment } from "@/lib/deployment";
import { amountError, matchingPreset, PRESETS, presetForm, txProblem, workedExample } from "@/lib/follow";
import { buildPolicy, MAX_BAND_PCT, policyErrors } from "@/lib/policy";
import { WalletError } from "@/lib/wallet/adapter";

const LEADER = "GB4WD4GAGH2IX2MZI5MSTTI4AU5UPOMRZDTMWKYJMQ4LLY7LCHP6EEXD";
const USDC = deployment.assets.USDC!.token;

describe("presets", () => {
  it("every preset is a policy the vault accepts, without clamping", () => {
    for (const p of PRESETS) {
      const form = presetForm(p.id, LEADER, USDC);
      expect(policyErrors(form, deploymentAssets()), p.id).toEqual({});
      const policy = buildPolicy(form);
      expect(policy.maxSlippageBps).toBeLessThanOrEqual(MAX_BAND_PCT * 100);
      expect(policy.maxDailyUsd >= policy.maxTradeUsd).toBe(true);
    }
  });

  it("go from careful to bold on every size limit", () => {
    const [careful, balanced, bold] = PRESETS.map((p) => p.limits);
    for (const k of ["maxTradePct", "maxTradeUsd", "maxDailyUsd", "maxDailyTrades", "days"] as const) {
      expect(Number(careful![k])).toBeLessThan(Number(balanced![k]));
      expect(Number(balanced![k])).toBeLessThan(Number(bold![k]));
    }
  });

  it("recognises a form that still matches a preset", () => {
    const form = presetForm("balanced", LEADER, USDC);
    expect(matchingPreset(form)).toBe("balanced");
    expect(matchingPreset({ ...form, maxTradeUsd: "101" })).toBeNull();
  });
});

describe("worked example", () => {
  const balanced = PRESETS.find((p) => p.id === "balanced")!.limits;

  it("uses the leader's size when the limits are wider", () => {
    const e = workedExample(balanced, 20, 1)!;
    expect(e.entryUsd).toBe(5);
    expect(e.binding).toBe("signal");
    expect(e.tooSmall).toBe(false);
  });

  it("names the limit that cuts the trade", () => {
    expect(workedExample(balanced, 1_000, 1)!.binding).toBe("perTrade");
    expect(workedExample(balanced, 1_000, 1)!.entryUsd).toBe(100);
    expect(workedExample({ ...balanced, maxTradePct: "10" }, 100, 1)!.binding).toBe("share");
    expect(workedExample({ ...balanced, maxTradeUsd: "500", maxDailyUsd: "50" }, 10_000, 1)!.binding).toBe("daily");
  });

  it("prices a non-USD funding asset and flags trades under the minimum", () => {
    const e = workedExample(balanced, 20, 0.12)!;
    expect(e.entryUnits).toBeCloseTo(5);
    expect(e.entryUsd).toBeCloseTo(0.6);
    expect(e.tooSmall).toBe(true);
  });

  it("returns null for missing input", () => {
    expect(workedExample(balanced, 0, 1)).toBeNull();
    expect(workedExample({ ...balanced, maxTradeUsd: "" }, 20, 1)).toBeNull();
  });
});

describe("deposit amount", () => {
  it("checks the amount against the wallet, never clamping", () => {
    expect(amountError("", 0n, "USDC")).toMatch(/Enter how much/);
    expect(amountError("1.123456789", 10n ** 10n, "USDC")).toMatch(/7 decimals/);
    expect(amountError("0", 10n ** 10n, "USDC")).toMatch(/above 0/);
    expect(amountError("21", 200_000_000n, "USDC")).toMatch(/holds 20 USDC/);
    expect(amountError("20", 200_000_000n, "USDC")).toBeUndefined();
    expect(amountError("20", undefined, "USDC")).toBeUndefined();
  });
});

describe("transaction problems", () => {
  it("says what happened in plain words and keeps the raw cause", () => {
    const declined = txProblem(new WalletError("User declined access", "rejected"), "deposit");
    expect(declined.message).toMatch(/declined/);
    expect(declined.detail).toBe("User declined access");
    expect(txProblem(new Error("Account not found: GABC"), "create the vault").message).toMatch(/Friendbot/);
    expect(txProblem(new Error("simulation failed: HostError: Error(Contract, #10)"), "deposit").message).toMatch(/enough of this asset/);
    expect(txProblem(new Error("send TRY_AGAIN_LATER"), "deposit").message).toMatch(/busy/);
    expect(txProblem(new Error("something odd"), "deposit").message).toMatch(/Could not deposit/);
  });
});
