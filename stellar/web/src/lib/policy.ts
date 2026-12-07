/**
 * Vault policy: the follower's limits as a form, their validation and the `Policy` they build.
 *
 * Moved verbatim (no UI) from the Tranche 1 follower page so the follow flow and the vault page
 * share one implementation. `policyErrors` mirrors `validate_policy` in the vault contract and
 * never clamps: a bad entry is reported, not coerced.
 */

import { MAX_SLIPPAGE_BPS, type AssetConfig, type Policy } from "@sigmax/stellar-client";
import { StrKey } from "@stellar/stellar-sdk";

import { deployment, deploymentAssets } from "./deployment";
import { parseAmount, plainAmount, tryParseAmount } from "./format";

export const DAY_SECS = 86_400;
const BPS = 10_000;
/** "Renew" moves the delegation's end to this many days from now. */
export const RENEW_DAYS = 30;
/** Warn when the delegation ends within this many days. */
export const EXPIRY_WARNING_DAYS = 7;
/** Most trades per 24 hours a vault accepts (`MAX_DAILY_TRADES` in `sigmax-types`; the client does not export it). */
export const MAX_DAILY_TRADES = 50;
/** Widest oracle band a vault accepts, in percent (5). */
export const MAX_BAND_PCT = MAX_SLIPPAGE_BPS / 100;

/**
 * The oracle band is the most a vault can lose on one copied trade if the pool price is pushed
 * against it, so the default is tight. Testnet needs more room: the demo pool charges 1% and
 * drifts from the oracle between alignments (docs/stellar/decisions.md, D10 and D11).
 */
export const DEFAULT_BAND_PCT = deployment.network === "testnet" ? "5" : "1";

export const nowSecs = () => Math.floor(Date.now() / 1000);

/** What the follower edits. Strings, so a bad entry is reported instead of coerced. */
export interface PolicyForm {
  leader: string;
  /** Token (C...) of the funding asset. */
  fundingAsset: string;
  maxTradePct: string;
  maxTradeUsd: string;
  maxDailyUsd: string;
  maxDailyTrades: string;
  bandPct: string;
  /** Delegation length in days from now. Empty when editing keeps the current end date. */
  days: string;
}
export type FormErrors = Partial<Record<keyof PolicyForm, string>>;

export function defaultPolicyForm(leader = ""): PolicyForm {
  return {
    leader,
    fundingAsset: deployment.assets.USDC?.token ?? deploymentAssets()[0]!.token,
    maxTradePct: "100",
    maxTradeUsd: "50",
    maxDailyUsd: "500",
    maxDailyTrades: "10",
    bandPct: DEFAULT_BAND_PCT,
    days: "30",
  };
}

export function formFromPolicy(p: Policy): PolicyForm {
  return {
    leader: p.leader,
    fundingAsset: p.fundingAsset,
    maxTradePct: String(p.maxTradeBps / 100),
    maxTradeUsd: plainAmount(p.maxTradeUsd),
    maxDailyUsd: plainAmount(p.maxDailyUsd),
    maxDailyTrades: String(p.maxDailyTrades),
    bandPct: String(p.maxSlippageBps / 100),
    days: "",
  };
}

const PCT = /^\d+(\.\d{1,2})?$/;
const PCT_FORMAT = "Enter a percentage with at most two decimals, for example 1 or 0.5.";
/** Percent text to basis points; NaN unless it has at most two decimals (nothing is rounded away). */
export const pctToBps = (s: string) => (PCT.test(s.trim()) ? Math.round(Number(s.trim()) * 100) : NaN);

/**
 * The same bounds `validate_policy` in the vault enforces, as messages per field. `base` is the
 * policy being edited; without it the form creates a vault.
 */
export function policyErrors(f: PolicyForm, assets: AssetConfig[], base?: Policy): FormErrors {
  const e: FormErrors = {};
  if (!StrKey.isValidEd25519PublicKey(f.leader.trim())) e.leader = "Enter the leader's G... account.";
  if (!assets.some((a) => a.token === f.fundingAsset)) e.fundingAsset = "Choose one of the vault's assets.";
  const tradeBps = pctToBps(f.maxTradePct);
  if (Number.isNaN(tradeBps)) e.maxTradePct = PCT_FORMAT;
  else if (!(tradeBps >= 1 && tradeBps <= BPS)) e.maxTradePct = "Enter a share from 0.01 to 100.";
  const tradeUsd = tryParseAmount(f.maxTradeUsd);
  if (tradeUsd === null || tradeUsd <= 0n) e.maxTradeUsd = "Enter a USD amount above 0, at most 7 decimals.";
  const dailyUsd = tryParseAmount(f.maxDailyUsd);
  if (dailyUsd === null || dailyUsd <= 0n) e.maxDailyUsd = "Enter a USD amount above 0, at most 7 decimals.";
  else if (tradeUsd !== null && dailyUsd < tradeUsd) e.maxDailyUsd = "Must be at least the per-trade limit.";
  const trades = /^\d+$/.test(f.maxDailyTrades.trim()) ? Number(f.maxDailyTrades.trim()) : NaN;
  if (!(trades >= 1 && trades <= MAX_DAILY_TRADES)) e.maxDailyTrades = `Enter a whole number from 1 to ${MAX_DAILY_TRADES}.`;
  const bandBps = pctToBps(f.bandPct);
  if (Number.isNaN(bandBps)) e.bandPct = PCT_FORMAT;
  else if (!(bandBps >= 1 && bandBps <= MAX_SLIPPAGE_BPS)) {
    e.bandPct = `Enter a band from 0.01% to ${MAX_BAND_PCT}%. Vaults refuse a wider band.`;
  }
  const days = f.days.trim();
  if (days === "") {
    if (!base) e.days = "Enter how many days the enclave may trade this vault.";
    else if (base.expiresAt <= BigInt(nowSecs())) e.days = "The copying period has ended: enter a new length in days.";
  } else if (!/^\d+$/.test(days) || Number(days) < 1) {
    e.days = "Enter a whole number of days, at least 1.";
  }
  return e;
}

/**
 * The policy the form describes. When editing, the vault's assets, venues and age limits carry
 * over unchanged, and an empty length keeps the current end date. Throws the first form error.
 */
export function buildPolicy(f: PolicyForm, base?: Policy): Policy {
  const assets = base?.assets ?? deploymentAssets();
  const first = Object.values(policyErrors(f, assets, base))[0];
  if (first) throw new Error(first);
  return {
    leader: f.leader.trim(),
    assets,
    venues: base?.venues ?? deployment.venues.map((v) => ({ pool: v.pool, tokens: v.tokens })),
    fundingAsset: f.fundingAsset,
    maxTradeBps: pctToBps(f.maxTradePct),
    maxTradeUsd: parseAmount(f.maxTradeUsd),
    maxDailyUsd: parseAmount(f.maxDailyUsd),
    maxDailyTrades: Number(f.maxDailyTrades.trim()),
    maxSlippageBps: pctToBps(f.bandPct),
    maxSignalAgeSecs: base?.maxSignalAgeSecs ?? 3_600n,
    maxOracleAgeSecs: base?.maxOracleAgeSecs ?? 900n,
    expiresAt: f.days.trim() === "" && base ? base.expiresAt : BigInt(nowSecs() + Number(f.days.trim()) * DAY_SECS),
  };
}

/** Where a vault's delegation stands, from its policy's `expiresAt` (Unix seconds). */
export function delegationState(expiresAt: bigint, now = nowSecs()): { secsLeft: number; expired: boolean; endsSoon: boolean } {
  const secsLeft = Number(expiresAt) - now;
  const expired = secsLeft <= 0;
  return { secsLeft, expired, endsSoon: !expired && secsLeft < EXPIRY_WARNING_DAYS * DAY_SECS };
}
