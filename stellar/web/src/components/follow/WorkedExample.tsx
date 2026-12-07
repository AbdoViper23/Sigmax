import { TriangleAlertIcon } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { COPY_TERMS } from "@/lib/copy";
import { dailyLine, EXAMPLE_SIGNAL_PCT, MIN_TRADE_USD, type WorkedExample as Example } from "@/lib/follow";
import { formatTokenValue, formatUsdCap, formatUsdValue } from "@/lib/format";
import type { PolicyForm } from "@/lib/policy";
import { cardClass } from "@/components/ui/card";
import { cn } from "@/lib/utils";

const usd = formatUsdValue;
const units = formatTokenValue;
const cap = (text: string) => formatUsdCap(Number(text));

/**
 * The page's one memorable element: the follower's own deposit as a bar, with the slice a single
 * copied buy could spend lit in emerald, and the sentence that explains which limit cut it there.
 * The vault spends the funding asset to buy XLM, so the money line says "spends … on XLM".
 * Arithmetic on the follower's numbers (labelled "Example"), never a forecast. Shown only for
 * USDC funding, so the amount is already in dollars and no second dollar figure is repeated.
 */
export function WorkedExample({
  example,
  form,
  amount,
  symbol,
  compact = false,
}: {
  example: Example;
  form: Pick<PolicyForm, "maxTradePct" | "maxTradeUsd" | "maxDailyUsd" | "maxDailyTrades">;
  amount: string;
  symbol: string;
  compact?: boolean;
}) {
  const share = example.depositUsd > 0 ? Math.min(1, example.entryUsd / example.depositUsd) : 0;
  const pct = Math.max(share * 100, 0.6);
  const why: Record<Example["binding"], string> = {
    signal: `the leader's own size sets it: ${EXAMPLE_SIGNAL_PCT}% of your ${amount} ${symbol}. Your limits (${form.maxTradePct}% and ${cap(form.maxTradeUsd)} a buy) do not cut it lower.`,
    share: `your share limit sets it: ${form.maxTradePct}% of your ${amount} ${symbol}, though the leader used ${EXAMPLE_SIGNAL_PCT}%.`,
    perTrade: `your cap of ${cap(form.maxTradeUsd)} a buy sets it, though ${EXAMPLE_SIGNAL_PCT}% of your deposit would be ${usd(example.bySignalUsd)}.`,
    daily: `your cap of ${cap(form.maxDailyUsd)} a day sets it.`,
  };
  return (
    <figure className={cn(cardClass, compact && "p-4")} data-testid="worked-example">
      <figcaption className="flex items-center justify-between gap-3">
        <span className="font-medium">If the leader buys with {EXAMPLE_SIGNAL_PCT}% of their balance</span>
        <Badge variant="outline">Example</Badge>
      </figcaption>
      <p className={cn("mt-3 tracking-tight", compact ? "text-xl" : "text-2xl md:text-3xl")}>
        <span className="text-muted-foreground">your vault spends at most </span>
        <span className="font-semibold tabular-nums text-foreground" data-testid="example-spend">
          {units(example.entryUnits)} {symbol}
        </span>
        <span className="text-muted-foreground"> on XLM</span>
      </p>
      <div className="mt-4" aria-hidden="true">
        <div className="relative h-3 overflow-hidden rounded-full bg-muted">
          <div className="absolute inset-y-0 left-0 rounded-full bg-primary transition-[width] duration-300 ease-out" style={{ width: `${pct}%` }} />
        </div>
        <div className="mt-1.5 flex justify-between text-xs text-muted-foreground tabular-nums">
          <span>One buy spends</span>
          <span>
            Your deposit, {units(Number(amount))} {symbol}
          </span>
        </div>
      </div>
      <p className="mt-4 text-sm text-muted-foreground">Because {why[example.binding]}</p>
      <p className="mt-1 text-sm text-muted-foreground tabular-nums" data-testid="example-daily">
        {dailyLine(example, `${units(Number(amount))} ${symbol}`, cap(form.maxDailyUsd))} {COPY_TERMS.sellBack}.
      </p>
      {example.tooSmall && (
        <p className="mt-3 flex gap-2 text-sm text-warning" role="note">
          <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <span>
            That is under {usd(MIN_TRADE_USD)}, the smallest trade the enclave makes, so this buy would be skipped. Deposit more or raise your share limit.
          </span>
        </p>
      )}
    </figure>
  );
}
