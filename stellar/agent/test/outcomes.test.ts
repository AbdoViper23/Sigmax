import { describe, expect, it } from "vitest";

import { isReasonCode, outcomeOf, REASON_CODES, reasonCode, type ReasonCode } from "../src/outcomes.js";

/**
 * Every skip text the relay or the enclave writes today, with its code. The enclave's come from
 * `Skip` in `stellar/enclave/src/sizing.rs` and `NOT_OFFICIAL_VAULT` / `FOREIGN_CONFIG` in
 * `api.rs`; the relay's from `relay.ts` (`screen`), `supported.ts` and the client's
 * `vaultConfigMismatch`.
 */
const KNOWN: [string, ReasonCode][] = [
  // below_min_size
  ["trade is below the minimum size", "below_min_size"],
  ["allocation below the minimum trade", "below_min_size"],
  // limit_daily, limit_buys_per_day
  ["vault reached its daily USD volume", "limit_daily"],
  ["vault reached its daily trade count", "limit_buys_per_day"],
  // price_band
  ["pool price is outside the vault's oracle band", "price_band"],
  ["pool price is further from the oracle than the enclave allows", "price_band"],
  // paused, expired, no_balance, already_traded, pool_depth
  ["vault is paused", "paused"],
  ["vault delegation expired", "expired"],
  ["vault holds none of the asset to sell", "no_balance"],
  ["vault already traded this signal", "already_traded"],
  ["signal already used its share of pool depth", "pool_depth"],
  // unsupported: enclave
  ["vault is not running the official vault code", "unsupported"],
  ["vault is bound to other registries", "unsupported"],
  ["asset XLM is not in the vault policy", "unsupported"],
  ["the vault's USDC is not the asset this enclave supports under that ticker", "unsupported"],
  ["no allowlisted pool with live state trades this pair", "unsupported"],
  ["pool token order changed since the owner pinned it", "unsupported"],
  // unsupported: relay
  ["vault is bound to another oracle", "unsupported"],
  ["asset EURC is not supported", "unsupported"],
  ["funding asset is not supported", "unsupported"],
  ["no supported venue", "unsupported"],
  // other
  ["signal is too old for this vault", "other"],
  ["vault follows another leader", "other"],
  ["oracle has no price for XLM", "other"],
  ["oracle price for XLM is stale", "other"],
  ["snapshot is invalid: pool fee is not the pinned one", "other"],
  ["arithmetic overflow", "other"],
  ["chain read failed: simulation failed", "other"],
];

describe("outcome reason codes", () => {
  it("is exactly the fixed set", () => {
    expect([...REASON_CODES]).toEqual([
      "below_min_size",
      "limit_per_buy",
      "limit_daily",
      "limit_buys_per_day",
      "price_band",
      "paused",
      "expired",
      "no_balance",
      "already_traded",
      "unsupported",
      "pool_depth",
      "other",
    ]);
  });

  it.each(KNOWN)("maps %j to %s", (text, code) => {
    expect(reasonCode(text)).toBe(code);
    expect(outcomeOf({ status: "skipped", reason: text })).toEqual({ status: "skipped", reason: code });
  });

  // One test per code: each is produced by at least one text, except `limit_per_buy`, below.
  it.each(REASON_CODES.filter((c) => c !== "limit_per_buy"))("produces %s from a real skip text", (code) => {
    expect(KNOWN.some(([text, c]) => c === code && reasonCode(text) === code)).toBe(true);
  });

  it("produces limit_per_buy from nothing today: the enclave clamps a buy to the per-trade limits instead of skipping it", () => {
    expect(KNOWN.map(([text]) => reasonCode(text))).not.toContain("limit_per_buy");
    expect(isReasonCode("limit_per_buy")).toBe(true);
  });

  it("maps any text it does not know to other, so no new wording is ever shown", () => {
    expect(reasonCode(undefined)).toBe("other");
    expect(reasonCode("")).toBe("other");
    expect(reasonCode("Vault is paused")).toBe("other");
    expect(reasonCode("vault is paused because the price was 0.1234")).toBe("other");
    expect(reasonCode("asset XLM is not in the vault policy; sold 1500 at 0.12")).toBe("other");
    expect(reasonCode("toString")).toBe("other");
  });

  it("serves a copy with no reason, and every failure as other whatever its text", () => {
    expect(outcomeOf({ status: "submitted" })).toEqual({ status: "copied", reason: null });
    expect(outcomeOf({ status: "failed", reason: "vault is paused" })).toEqual({ status: "failed", reason: "other" });
    expect(outcomeOf({ status: "failed", reason: "simulation failed: Error(Contract, #15)" })).toEqual({ status: "failed", reason: "other" });
  });

  it("never carries a reason's text, so an asset ticker in it goes nowhere", () => {
    for (const [text] of KNOWN) {
      const out = outcomeOf({ status: "skipped", reason: text });
      expect(isReasonCode(out.reason)).toBe(true);
      expect(JSON.stringify(out)).not.toMatch(/XLM|USDC|EURC/);
    }
  });
});
