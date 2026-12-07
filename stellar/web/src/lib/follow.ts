/**
 * The guided follow flow's logic, without UI: risk presets that fill a vault policy, and the worked
 * example on the follower's own amount. Signing goes through `lib/tx.ts`, the wallet balance
 * through `useTokenBalance` and the amount check through `amountError` (`lib/format.ts`).
 *
 * The presets are starting points, not advice. Each value sits inside the bounds the vault itself
 * enforces (`validate_policy`), and `policyErrors` still checks every field, so a preset can never
 * produce a policy the contract would refuse (see test/follow.test.ts).
 */

import { IS_TESTNET } from "./deployment";
import type { PolicyForm } from "./policy";

// -- presets -------------------------------------------------------------------------------------

export type PresetId = "careful" | "balanced" | "bold";

export interface Preset {
  id: PresetId;
  name: string;
  /** One line: who it suits. */
  summary: string;
  /** The limits it fills in (strings, as the form holds them). */
  limits: Pick<PolicyForm, "maxTradePct" | "maxTradeUsd" | "maxDailyUsd" | "maxDailyTrades" | "bandPct" | "days">;
}

/**
 * The oracle band per preset. On Testnet the demo pool charges 1% and drifts from the Reflector
 * price between alignments (docs/stellar/decisions.md, D10 and D11), so a tight band would make the
 * vault refuse most copies: every preset uses the widest band the vault accepts, 5%. Elsewhere the
 * band tightens with the preset.
 */
const BAND: Record<PresetId, string> = IS_TESTNET ? { careful: "5", balanced: "5", bold: "5" } : { careful: "1", balanced: "2", bold: "3" };

export const PRESETS: readonly Preset[] = [
  {
    id: "careful",
    name: "Careful",
    summary: "Small trades, few per day, two weeks of copying. Good for trying a new leader.",
    limits: { maxTradePct: "10", maxTradeUsd: "25", maxDailyUsd: "75", maxDailyTrades: "3", bandPct: BAND.careful, days: "14" },
  },
  {
    id: "balanced",
    name: "Balanced",
    summary: "Follows most of the leader's trades at a moderate size, for a month.",
    limits: { maxTradePct: "25", maxTradeUsd: "100", maxDailyUsd: "400", maxDailyTrades: "6", bandPct: BAND.balanced, days: "30" },
  },
  {
    id: "bold",
    name: "Bold",
    summary: "Larger trades and more of them, for two months. Your balance moves faster, both ways.",
    limits: { maxTradePct: "50", maxTradeUsd: "500", maxDailyUsd: "2500", maxDailyTrades: "20", bandPct: BAND.bold, days: "60" },
  },
];

export const presetById = (id: PresetId): Preset => PRESETS.find((p) => p.id === id)!;

/** A full policy form for `leader` with the preset's limits and the given funding asset. */
export function presetForm(id: PresetId, leader: string, fundingAsset: string): PolicyForm {
  return { leader, fundingAsset, ...presetById(id).limits };
}

/** The preset whose limits the form matches exactly, or null when the follower changed any of them. */
export function matchingPreset(f: PolicyForm): PresetId | null {
  const keys = ["maxTradePct", "maxTradeUsd", "maxDailyUsd", "maxDailyTrades", "bandPct", "days"] as const;
  return PRESETS.find((p) => keys.every((k) => p.limits[k].trim() === f[k].trim()))?.id ?? null;
}

// -- the worked example --------------------------------------------------------------------------

/** The enclave skips any entry worth less than this many USD (`min_trade_usd`, enclave/src/sizing.rs). */
export const MIN_TRADE_USD = 1;
/** The leader's trade size the example assumes, as a share of balance. Signals are sealed, so this is an example. */
export const EXAMPLE_SIGNAL_PCT = 25;

export type BindingLimit = "signal" | "share" | "perTrade" | "daily";

export interface WorkedExample {
  /** Deposit value in USD. */
  depositUsd: number;
  /** What the leader's example trade would spend from this vault before any limit. */
  bySignalUsd: number;
  /** The biggest entry the vault would make on that signal, in USD. */
  entryUsd: number;
  /** The same, in units of the funding asset. */
  entryUnits: number;
  /** The limit that sets `entryUsd`. */
  binding: BindingLimit;
  /** Entries per 24 hours, and the USD they may add up to. */
  dailyTrades: number;
  dailyUsd: number;
  /** True when the entry would be under the enclave's minimum, so it would be skipped. */
  tooSmall: boolean;
}

/**
 * Mirrors how the enclave sizes an entry (`size_trade` in enclave/src/sizing.rs):
 * min(balance x signal size, balance x your per-trade share, your per-trade USD cap, your daily
 * USD cap), with the pool's depth left out. Arithmetic on the follower's own numbers, not a
 * forecast. Null while an input is missing or invalid.
 */
export function workedExample(
  f: Pick<PolicyForm, "maxTradePct" | "maxTradeUsd" | "maxDailyUsd" | "maxDailyTrades">,
  amount: number,
  usdPerUnit: number,
  signalPct = EXAMPLE_SIGNAL_PCT,
): WorkedExample | null {
  const share = Number(f.maxTradePct);
  const perTrade = Number(f.maxTradeUsd);
  const daily = Number(f.maxDailyUsd);
  const trades = Number(f.maxDailyTrades);
  if (![amount, usdPerUnit, share, perTrade, daily, trades].every((n) => Number.isFinite(n) && n > 0)) return null;
  const depositUsd = amount * usdPerUnit;
  const candidates: [BindingLimit, number][] = [
    ["signal", (depositUsd * signalPct) / 100],
    ["share", (depositUsd * share) / 100],
    ["perTrade", perTrade],
    ["daily", daily],
  ];
  // The first smallest wins, so a tie names the leader's own size before any of your limits.
  const [binding, entryUsd] = candidates.reduce((min, c) => (c[1] < min[1] ? c : min));
  return {
    depositUsd,
    bySignalUsd: candidates[0]![1],
    entryUsd,
    entryUnits: entryUsd / usdPerUnit,
    binding,
    dailyTrades: trades,
    dailyUsd: daily,
    tooSmall: entryUsd < MIN_TRADE_USD,
  };
}

/**
 * The worked example's daily line, in the deposit's own terms. When the daily cap is above the
 * deposit it cannot bind on this vault, so the line says what does: each buy spends from what the
 * vault holds. It never says "never more than your deposit": selling back refills the vault, so a
 * day's buys can add up to more than the deposit, but never to more than the vault holds at each buy.
 */
export function dailyLine(e: Pick<WorkedExample, "dailyTrades" | "dailyUsd" | "depositUsd">, deposit: string, cap: string): string {
  const buys = e.dailyTrades === 1 ? "1 buy" : `${e.dailyTrades} buys`;
  if (e.dailyUsd < e.depositUsd) return `In any 24 hours: at most ${buys}, adding up to at most ${cap} of your ${deposit}.`;
  return `In any 24 hours: at most ${buys}, each spending only part of what the vault holds at the time. With ${deposit} in it, your ${cap} daily cap would matter only for a larger vault.`;
}

// -- test funds ----------------------------------------------------------------------------------

/** What a Testnet account has of what it needs to deposit an issued asset (USDC). */
export interface TestFundsStatus {
  /** The account exists on the network (Friendbot or a payment created it). */
  funded: boolean;
  /** It has a trustline to the asset, so it can hold it. */
  trusted: boolean;
  /** Its balance of the asset, base units; 0 without a trustline. */
  balance: bigint;
}

/**
 * The next thing the account needs: `fund` (test XLM from Friendbot), `trust` (add the asset to the
 * wallet), `get` (test USDC from the faucet), or `ready` (it holds some).
 */
export type TestFundsStage = "fund" | "trust" | "get" | "ready";

export function testFundsStage(s: TestFundsStatus): TestFundsStage {
  if (!s.funded) return "fund";
  if (!s.trusted) return "trust";
  return s.balance > 0n ? "ready" : "get";
}

/**
 * Friendbot's answer, read: `funded` (it created the account), `exists` (the account was already
 * there, which is just as good), or `failed`. Friendbot answers 400 with `op_already_exists` (or
 * `createAccountAlreadyExist`) for an account it cannot create because it exists.
 */
export function friendbotOutcome(status: number, body: string): "funded" | "exists" | "failed" {
  if (status >= 200 && status < 300) return "funded";
  if (/op_already_exists|createAccountAlreadyExist|already exists/i.test(body)) return "exists";
  return "failed";
}
