/**
 * The guided follow flow's logic, without UI: risk presets that fill a vault policy, the worked
 * example on the follower's own amount, a signer that reports each stage of a transaction, and
 * plain-language messages for what can go wrong while signing.
 *
 * The presets are starting points, not advice. Each value sits inside the bounds the vault itself
 * enforces (`validate_policy`), and `policyErrors` still checks every field, so a preset can never
 * produce a policy the contract would refuse (see test/follow.test.ts).
 */

import type { Signer } from "@sigmax/stellar-client";
import { TransactionBuilder } from "@stellar/stellar-sdk";
import { useQuery } from "@tanstack/react-query";

import { chain, IS_TESTNET } from "./deployment";
import { errorMessage, formatAmount, tryParseAmount } from "./format";
import type { PolicyForm } from "./policy";
import { WalletError } from "./wallet/adapter";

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

// -- signing, stage by stage ---------------------------------------------------------------------

/**
 * Where one transaction stands. `chain.invoke` resolves only once the network confirms, so the
 * stages come from wrapping the wallet's signer: entering it means the wallet is asking, and
 * returning from it means the envelope is signed and about to be sent, with its hash known.
 */
export type TxStage = "idle" | "preparing" | "signing" | "confirming" | "done" | "failed";

/**
 * Wrap `signer` so `onStage` hears "signing" when the wallet is asked and "confirming" (with the
 * transaction hash, hex) as soon as it has signed, before the network has seen it.
 */
export function trackedSigner(signer: Signer, onStage: (stage: "signing" | "confirming", hash?: string) => void): Signer {
  return async (txXdr, passphrase) => {
    onStage("signing");
    const signed = await signer(txXdr, passphrase);
    onStage("confirming", txHashOf(signed, passphrase));
    return signed;
  };
}

/** The hash (hex) of a signed envelope; undefined when it does not parse. */
export function txHashOf(signedXdr: string, passphrase: string): string | undefined {
  try {
    return Buffer.from(TransactionBuilder.fromXDR(signedXdr, passphrase).hash()).toString("hex");
  } catch {
    return undefined;
  }
}

/** A failed transaction, said plainly, with the raw cause kept for a "Details" block. */
export interface TxProblem {
  message: string;
  detail: string;
}

/**
 * What went wrong while creating or funding a vault, in words a follower can act on. The raw
 * error stays in `detail`. `what` names the action ("create the vault", "deposit").
 */
export function txProblem(e: unknown, what: string): TxProblem {
  const detail = errorMessage(e);
  const d = detail.toLowerCase();
  const say = (message: string) => ({ message, detail });

  if (e instanceof WalletError) {
    if (e.code === "rejected") return say(`You declined in your wallet, so nothing was sent. Sign again to ${what}.`);
    if (e.code === "unavailable") return say("No wallet answered. Open Varial (formerly Freighter), unlock it, then try again.");
  }
  if (/declin|reject|denied|cancel/.test(d)) return say(`You declined in your wallet, so nothing was sent. Sign again to ${what}.`);
  if (/account not found/.test(d)) {
    return say(
      IS_TESTNET
        ? "Your account does not exist on Testnet yet. Fund it with Friendbot (free test XLM), then try again."
        : "Your account does not exist on the network yet. Send it some XLM first, then try again.",
    );
  }
  if (/insufficient_?fee|txinsufficientbalance|insufficient balance|tx_insufficient_balance/.test(d)) {
    return say(`Your account does not have enough XLM to pay the network fee. Add a little XLM, then try again.`);
  }
  if (/try_again_later/.test(d)) return say("The network is busy right now. Wait a few seconds, then try again.");
  if (/txtoolate|too_late|expired|timeout|not_found/.test(d) && /transaction|tx/.test(d)) {
    return say(
      "The network did not confirm the transaction in time. Open its link above first: if it went through, do not sign again; if not, try again and you will sign a fresh one.",
    );
  }
  if (/error\(contract, #10\)/.test(d)) return say("Your wallet does not hold enough of this asset for that deposit. Lower the amount, then try again.");
  if (/error\(contract, #13\)/.test(d) || /trustline/.test(d)) {
    return say("Your account has no trustline for this asset, so it cannot send it. Add the asset in your wallet first.");
  }
  if (/error\(contract, #1\)/.test(d)) return say("The vault refused these limits. Check each limit is within its range, then try again.");
  if (/failed to fetch|network ?error|did not answer|econn|timed out/.test(d)) {
    return say("The Stellar network did not answer. Check your connection, then try again.");
  }
  return say(`Could not ${what}. Nothing was lost: try again, and if it keeps failing, open the details below.`);
}

// -- reads ---------------------------------------------------------------------------------------

/** What the connected wallet holds of `token`, in base units. A missing trustline reads as 0. */
export function useWalletBalance(token: string, owner: string | null) {
  return useQuery({
    queryKey: ["chain", "balance", token, owner ?? ""] as const,
    queryFn: async () => {
      try {
        return await chain.tokenBalance(token, owner!);
      } catch (e) {
        // The Stellar Asset Contract fails a balance read for an account with no trustline.
        if (/trustline|#13/i.test(errorMessage(e))) return 0n;
        throw e;
      }
    },
    enabled: !!owner,
    staleTime: 15_000,
  });
}

/** Problem with the deposit amount, or undefined when it can be sent. Never rounds or clamps. */
export function amountError(text: string, balance: bigint | undefined, symbol: string): string | undefined {
  const t = text.trim();
  if (t === "") return "Enter how much to deposit.";
  const v = tryParseAmount(t);
  if (v === null) return "Enter a positive amount with at most 7 decimals, for example 20 or 12.5.";
  if (v <= 0n) return "Enter an amount above 0.";
  if (balance !== undefined && v > balance) return `Your wallet holds ${formatAmount(balance)} ${symbol}. Enter at most that much.`;
  return undefined;
}
