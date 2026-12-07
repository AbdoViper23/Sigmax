/**
 * The product's words, defined once: the vocabulary for limits and copying, the facts about fees,
 * the one list of what can go wrong, what the vault guarantees, and the sentence about results.
 * Pages import from here instead of writing these again, so they never drift apart.
 *
 * Rules: "copying period", never "delegation"; a limit caps buys, and selling back into the funding
 * asset is never limited; no "win rate", no promised returns, no promised prices.
 */

import { IS_TESTNET } from "./deployment";
import { MAX_BAND_PCT, MAX_DAILY_TRADES } from "./policy";

// -- vocabulary ----------------------------------------------------------------------------------

export type LimitKey = "maxTradePct" | "maxTradeUsd" | "maxDailyUsd" | "maxDailyTrades" | "bandPct" | "days";

/** The name of each limit, the same on the follow flow, the vault page and its edit form. */
export const LIMIT_LABELS: Record<LimitKey, string> = {
  maxTradePct: "Share of balance per buy",
  maxTradeUsd: "Dollars per buy",
  maxDailyUsd: "Dollars per 24 hours",
  maxDailyTrades: "Buys per 24 hours",
  bandPct: "Price band",
  days: "Copying period",
};

/** What each limit does, in one plain sentence: the edit form's field hints and the vault page's info buttons. */
export const LIMIT_HINTS = {
  maxTradePct: "The most of the vault's balance one copied buy may spend, like a fixed ratio on an exchange.",
  maxTradeUsd: "A dollar ceiling on any single copied buy, like an amount per order.",
  maxDailyUsd: "What all copied buys may add up to in any rolling 24 hours.",
  maxDailyTrades: `How many buys the vault may copy in any rolling 24 hours, from 1 to ${MAX_DAILY_TRADES}.`,
  bandPct: `How far below the Reflector price a copied trade may fill, pool fee included: the most one trade can lose to a pushed price. At most ${MAX_BAND_PCT}%.${IS_TESTNET ? " The Testnet pool charges 1%." : ""}`,
  funding: (symbol: string) =>
    `What you fund the vault with. A trade back into ${symbol} is an exit: the limits never limit an exit, so a close can leave a position in full.`,
} as const;

export const COPY_TERMS = {
  period: "Copying period",
  ends: "Copying ends",
  ended: "Copying ended",
  /** Status badge: the copying period ends within a week. */
  endingSoon: "Copying ends soon",
  /** Said wherever limits are explained. */
  sellBack: "Selling back is never limited",
  sellBackSentence:
    "Selling back into your funding asset is never limited. You can also exit any trade yourself at any time: withdraw it from the vault and sell it from your own wallet (two signatures).",
  /** How a follower leaves one trade, said before they follow and beside "Exit now". */
  exitTrade: "To leave a trade, use Exit now on your vault page: it withdraws the asset to your wallet and sells it there, two signatures, at any time.",
  /** The price band, in one line: "Up to 5% worse than the oracle price". */
  band: (pct: string) => `Up to ${pct} worse than the oracle price`,
} as const;

/** A preset's or a policy's size limit in one line: "25% of your balance, never more than $100, per buy". */
export function perBuyLine(pct: string, usd: string): string {
  return `${pct} of your balance, never more than ${usd}, per buy`;
}

// -- results -------------------------------------------------------------------------------------

/** The one sentence about performance. Never "win rate", never a return figure. */
export const RESULTS_NOT_SHOWN = "Results are shown only for finished trades, from their prices on-chain. Sigmax ranks no one.";

// -- fees ----------------------------------------------------------------------------------------

/** The pool's fee on each swap, as deployed. */
export const POOL_FEE = IS_TESTNET ? "1% on the Testnet demo pool" : "the pool's fee";

/**
 * Said next to every result: a finished trade's result is after the pool's fee on each buy and
 * sell, and an open trade's change is before the fee its exit will pay. `fee`: the position's own
 * pool fee in words ("1%") when the relay reports it.
 */
export const FEE_NOTES = {
  result: (fee?: string | null) =>
    fee ? `Includes the ${fee} pool fee on entry and exit.` : `Includes the pool's fee on entry and exit (${POOL_FEE}).`,
  resultsLine: (fee?: string | null) =>
    fee
      ? `Results include the pool's ${fee} fee on each buy and each sell, so a trade at a flat price shows a small loss.`
      : `Results include the pool's fee on each buy and each sell (${POOL_FEE}), so a trade at a flat price shows a small loss.`,
  change: (fee?: string | null) =>
    fee ? `Before the ${fee} pool fee an exit pays: it is not taken yet.` : `Before the pool's fee an exit pays (${POOL_FEE}): it is not taken yet.`,
} as const;

/** What copying costs, true today. Show once per page: landing "For followers", follow Review, leader trust panel. */
export const FEES = {
  /** One line for tight spaces. */
  line: `No Sigmax fee and no leader profit share today. Each copied swap pays the pool's fee (${POOL_FEE}).`,
  points: [
    "Sigmax takes no fee today, and leaders take no profit share.",
    `Each copied swap pays the pool's fee (${POOL_FEE}). Its small XLM network fee is paid by the Sigmax relayer, not by you.`,
    "Transactions you sign yourself (creating the vault, deposits, withdrawals, changes) each pay a small XLM network fee from your wallet.",
  ],
} as const;

// -- what the vault guarantees -------------------------------------------------------------------

/** Enforced by the follower's vault contract, not by anyone's word. */
export const VAULT_GUARANTEES = [
  "Your funds stay in a vault you own. Neither the leader nor Sigmax can withdraw them.",
  "Your limits live in that vault on-chain, and it refuses any trade outside them.",
  COPY_TERMS.sellBackSentence,
  "No lockup: pause copying or withdraw at any time.",
] as const;

// -- what can go wrong ---------------------------------------------------------------------------

export type RiskId = "losses" | "no-stop" | "software" | "admin" | "stops" | "audit" | "network";

export interface Risk {
  id: RiskId;
  title: string;
  /** The full explanation (network page). */
  body: string;
  /** One sentence (review step, trust panel). */
  short: string;
}

/** Everything that can go wrong, most likely first. The same list everywhere, in three densities. */
export const RISKS: readonly Risk[] = [
  {
    id: "losses",
    title: "Leaders can lose money",
    body: "A leader's trades can go against you, within the limits you set. Past signals say nothing about future ones.",
    short: "The leader can make losing trades within your limits. Past signals say nothing about future ones.",
  },
  {
    id: "no-stop",
    title: "No automatic stop-loss",
    body: "Nothing sells for you when prices fall, and your vault cannot sell on your say. To leave a trade, use Exit now on your vault page: it withdraws the asset and sells it from your own wallet (two signatures; the pool's fee applies). To stop copying, pause the vault; to leave entirely, withdraw. All of these work at any time.",
    short:
      "Sigmax has no automatic stop-loss. To leave a trade, use Exit now on your vault page (withdraw, then sell from your wallet: two signatures); to stop copying, pause; to leave entirely, withdraw. All work at any time.",
  },
  {
    id: "software",
    title: "The enclave runs in software mode",
    body: "Whoever operates it could read signals and sign trades. Vault limits still bound every trade, but signals are hidden from the chain, not from the operator, until hardware attestation arrives.",
    short: "The enclave runs in software mode: signals are hidden from the chain, not from its operator. Hardware attestation comes later.",
  },
  {
    id: "admin",
    title: "One admin key, with a timelock",
    body: `A single key can propose new enclave keys or new contract code. The timelock makes each change public before it applies${IS_TESTNET ? ", but on Testnet it is short" : ""}. The operator can also stop copying.`,
    short: `One admin key can propose new enclave keys or code behind a timelock${IS_TESTNET ? " that is short on Testnet" : ""}, and the operator can stop copying.`,
  },
  {
    id: "stops",
    title: "Copying can stop",
    body: "If the relay or the enclave is down, or the operator stops it, no trade is copied. Nothing moves your funds meanwhile, and withdrawals never depend on either.",
    short: "If the relay or the enclave stops, no trade is copied. Withdrawals never depend on either.",
  },
  {
    id: "audit",
    title: "The contracts are not audited",
    body: "They are tested and their code is public, but no outside firm has reviewed them yet. A bug could lose funds.",
    short: "The contracts are not audited yet.",
  },
  {
    id: "network",
    title: IS_TESTNET ? "This is Testnet" : "Real funds are at risk",
    body: IS_TESTNET
      ? "Assets here have no value, and Stellar resets Testnet from time to time. Do not send real funds."
      : "This is Stellar Mainnet: every amount is real money.",
    short: IS_TESTNET ? "This is Stellar Testnet: assets here have no value." : "This is Stellar Mainnet: real funds are at risk.",
  },
];

/** The risks that are about trusting Sigmax itself (not the leader): the leader profile's "Not proven yet". */
export const TRUST_RISKS: RiskId[] = ["software", "admin", "stops", "audit", "network"];

// -- status line ---------------------------------------------------------------------------------

/** The footer's honest status line. */
export const STATUS_LINE = `Sigmax runs on Stellar ${IS_TESTNET ? "Testnet: assets here have no value" : "Mainnet"}. Spot swaps only. The enclave runs in software mode; hardware attestation comes in a later release. The contracts are not audited yet.`;

// -- why a vault did not copy a signal -----------------------------------------------------------

/**
 * The relay's fixed reason codes (`stellar/agent/src/outcomes.ts`). Codes that would reveal a sealed
 * signal's direction or asset are served as `other` until a vault has copied it.
 */
export type ReasonCode =
  | "below_min_size"
  | "limit_per_buy"
  | "limit_daily"
  | "limit_buys_per_day"
  | "price_band"
  | "paused"
  | "expired"
  | "no_balance"
  | "already_traded"
  | "unsupported"
  | "pool_depth"
  | "other";

/**
 * One plain sentence per reason. `vault` reads as the owner's own vault ("this vault"), `public` as a
 * count on a leader's profile ("2 vaults: ..."). The price band skip is usually the network-wide guard
 * on pool versus oracle price, not the vault's own rule, so it is never worded as the follower's choice.
 */
export const REASON_TEXT: Record<ReasonCode, { vault: string; public: string }> = {
  below_min_size: { vault: "the trade was below this vault's minimum size", public: "the trade was below the vault's minimum size" },
  limit_per_buy: { vault: "the trade was over this vault's limit per buy", public: "over the vault's limit per buy" },
  limit_daily: { vault: "this vault had reached its dollars per 24 hours", public: "the vault had reached its dollars per 24 hours" },
  limit_buys_per_day: { vault: "this vault had reached its buys per 24 hours", public: "the vault had reached its buys per 24 hours" },
  price_band: { vault: "the pool price was too far from the oracle price", public: "the pool price was too far from the oracle price" },
  paused: { vault: "copying was paused", public: "copying was paused in the vault" },
  expired: { vault: "the copying period had ended", public: "the vault's copying period had ended" },
  no_balance: { vault: "this vault held none of the asset to sell", public: "the vault held none of the asset to sell" },
  already_traded: { vault: "this vault had already traded this signal", public: "the vault had already traded this signal" },
  unsupported: { vault: "this vault's setup does not support this trade", public: "the vault's setup does not support this trade" },
  pool_depth: { vault: "the signal had used its share of the pool's depth", public: "the signal had used its share of the pool's depth" },
  other: { vault: "the copy did not go through", public: "the copy did not go through" },
};

/** Plain text for a reason code; unknown codes read as `other`. */
export function reasonText(code: string | null | undefined, perspective: "vault" | "public" = "vault"): string {
  const known = code && code in REASON_TEXT ? (code as ReasonCode) : "other";
  return REASON_TEXT[known][perspective];
}
