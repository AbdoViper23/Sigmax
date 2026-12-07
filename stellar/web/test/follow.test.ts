import { describe, expect, it } from "vitest";

import { deploymentAssets, deployment } from "@/lib/deployment";
import { dailyLine, friendbotOutcome, matchingPreset, PRESETS, presetForm, testFundsStage, workedExample } from "@/lib/follow";
import { buildPolicy, MAX_BAND_PCT, policyErrors } from "@/lib/policy";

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

  it("states the daily limit in the deposit's own terms", () => {
    const small = workedExample(balanced, 20, 1)!;
    const line = dailyLine(small, "20.00 USDC", "$400");
    expect(line).toContain("at most 6 buys");
    expect(line).toContain("With 20.00 USDC in it");
    // Never "never more than your deposit": selling back refills the vault.
    expect(line).not.toMatch(/never more than your/);
    expect(line).not.toMatch(/adding up to at most \$400/);

    const big = workedExample(balanced, 1_000, 1)!;
    expect(dailyLine(big, "1,000.00 USDC", "$400")).toBe("In any 24 hours: at most 6 buys, adding up to at most $400 of your 1,000.00 USDC.");
    expect(dailyLine({ ...big, dailyTrades: 1 }, "1,000.00 USDC", "$400")).toContain("at most 1 buy,");
  });
});

describe("test funds", () => {
  it("names the next step for a new Testnet account", () => {
    expect(testFundsStage({ funded: false, trusted: false, balance: 0n })).toBe("fund");
    expect(testFundsStage({ funded: true, trusted: false, balance: 0n })).toBe("trust");
    expect(testFundsStage({ funded: true, trusted: true, balance: 0n })).toBe("get");
    expect(testFundsStage({ funded: true, trusted: true, balance: 1n })).toBe("ready");
  });

  it("reads Friendbot's answer, treating an existing account as funded", () => {
    expect(friendbotOutcome(200, "{}")).toBe("funded");
    expect(friendbotOutcome(400, '{"extras":{"result_codes":{"operations":["op_already_exists"]}}}')).toBe("exists");
    expect(friendbotOutcome(400, "createAccountAlreadyExist")).toBe("exists");
    expect(friendbotOutcome(502, "Bad Gateway")).toBe("failed");
  });

  it("gets test USDC from the issuer the deployment names (Circle's, on Testnet)", () => {
    const usdc = deployment.assets.USDC!;
    expect(usdc.code).toBe("USDC");
    expect(usdc.issuer).toBe("GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5");
  });
});
