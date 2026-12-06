import type { PolicyForm } from "@/lib/policy";

type LimitKey = "maxTradePct" | "maxTradeUsd" | "maxDailyUsd" | "maxDailyTrades" | "bandPct" | "days";

/** Each limit in the follower's words: a name, one plain sentence, and the familiar analogy. */
export const LIMITS: { key: LimitKey; label: string; unit: "%" | "$" | "trades" | "days"; explain: string; inputMode: "decimal" | "numeric" }[] = [
  {
    key: "maxTradePct",
    label: "Share of balance per trade",
    unit: "%",
    explain: "The most of your balance one copied buy can spend, like the “fixed ratio” setting on Binance or Bybit copy trading.",
    inputMode: "decimal",
  },
  {
    key: "maxTradeUsd",
    label: "Dollars per trade",
    unit: "$",
    explain: "A hard ceiling on one copied buy, whatever your balance, like OKX’s “amount per order”.",
    inputMode: "decimal",
  },
  {
    key: "maxDailyUsd",
    label: "Dollars per 24 hours",
    unit: "$",
    explain: "What all copied buys may add up to in any 24 hours, like a daily spending limit on a card that resets on a rolling clock.",
    inputMode: "decimal",
  },
  {
    key: "maxDailyTrades",
    label: "Trades per 24 hours",
    unit: "trades",
    explain: "How many buys your vault copies in any 24 hours; after that it skips the leader’s buys until the oldest one is a day old.",
    inputMode: "numeric",
  },
  {
    key: "bandPct",
    label: "Price band",
    unit: "%",
    explain: "How far a fill may be from the Reflector oracle price before your vault refuses the trade, like OKX copying a buy only near the leader’s price.",
    inputMode: "decimal",
  },
  {
    key: "days",
    label: "Copying period",
    unit: "days",
    explain: "How long the enclave may trade for you, like a standing order with an end date. After it, copying stops and your funds stay in your vault.",
    inputMode: "numeric",
  },
];

/** A limit's value with its unit, as the review and summary show it: "25%", "$100", "6 trades". */
export function limitText(key: LimitKey, f: Pick<PolicyForm, LimitKey>): string {
  const v = f[key].trim();
  const unit = LIMITS.find((l) => l.key === key)!.unit;
  if (unit === "%") return `${v}%`;
  if (unit === "$") return `$${Number(v).toLocaleString("en-US", { maximumFractionDigits: 7 })}`;
  return `${v} ${unit === "trades" ? (v === "1" ? "trade" : "trades") : v === "1" ? "day" : "days"}`;
}
