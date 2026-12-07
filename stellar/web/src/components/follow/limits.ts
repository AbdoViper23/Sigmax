import { LIMIT_LABELS, type LimitKey } from "@/lib/copy";
import { formatUsdCap } from "@/lib/format";
import type { PolicyForm } from "@/lib/policy";

/**
 * Each limit in the follower's words: a name, one plain sentence, and a familiar analogy where one
 * is true. The price band has none: it is measured against the oracle at trade time (the vault's
 * `min_amount_out` check), so "near the leader's price" would be wrong.
 */
export const LIMITS: { key: LimitKey; label: string; unit: "%" | "$" | "buys" | "days"; explain: string; inputMode: "decimal" | "numeric" }[] = [
  {
    key: "maxTradePct",
    label: LIMIT_LABELS.maxTradePct,
    unit: "%",
    explain: "The most of your balance one copied buy can spend, like the “fixed ratio” setting on Binance or Bybit copy trading.",
    inputMode: "decimal",
  },
  {
    key: "maxTradeUsd",
    label: LIMIT_LABELS.maxTradeUsd,
    unit: "$",
    explain: "A hard ceiling on one copied buy, whatever your balance, like OKX’s “amount per order”.",
    inputMode: "decimal",
  },
  {
    key: "maxDailyUsd",
    label: LIMIT_LABELS.maxDailyUsd,
    unit: "$",
    explain: "What all copied buys may add up to in any 24 hours, like a daily spending limit on a card that resets on a rolling clock.",
    inputMode: "decimal",
  },
  {
    key: "maxDailyTrades",
    label: LIMIT_LABELS.maxDailyTrades,
    unit: "buys",
    explain: "How many buys your vault copies in any 24 hours; after that it skips the leader’s buys until the oldest one is a day old.",
    inputMode: "numeric",
  },
  {
    key: "bandPct",
    label: LIMIT_LABELS.bandPct,
    unit: "%",
    explain:
      "How far below the Reflector oracle price, at the moment of the trade, a copied trade may fill, pool fee included: the most one trade can lose to a pushed price. Your vault refuses any trade outside it. It is not tied to the price the leader got.",
    inputMode: "decimal",
  },
  {
    key: "days",
    label: LIMIT_LABELS.days,
    unit: "days",
    explain: "How long the enclave may trade for you, like a standing order with an end date. After it, copying stops and your funds stay in your vault.",
    inputMode: "numeric",
  },
];

/** A limit's value with its unit, as the review and summary show it: "25%", "$100", "6 buys". */
export function limitText(key: LimitKey, f: Pick<PolicyForm, LimitKey>): string {
  const v = f[key].trim();
  const unit = LIMITS.find((l) => l.key === key)!.unit;
  if (unit === "%") return `${v}%`;
  if (unit === "$") return formatUsdCap(Number(v));
  return `${v} ${unit === "buys" ? (v === "1" ? "buy" : "buys") : v === "1" ? "day" : "days"}`;
}
