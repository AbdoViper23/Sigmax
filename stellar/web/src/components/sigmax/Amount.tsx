import { symbolFor } from "@/lib/deployment";
import { formatAmount, formatUsd, type BaseUnits } from "@/lib/format";
import { cn } from "@/lib/utils";

/**
 * An asset amount in base units (7 decimals) with tabular figures, so columns of amounts line
 * up. Give `token` (C...) to show its ticker, or `symbol` directly.
 */
export function Amount({
  value,
  token,
  symbol,
  digits = 4,
  fixed = false,
  className,
}: {
  value: BaseUnits;
  token?: string;
  symbol?: string;
  digits?: number;
  fixed?: boolean;
  className?: string;
}) {
  const unit = symbol ?? (token ? symbolFor(token) : undefined);
  return (
    <span className={cn("whitespace-nowrap tabular-nums", className)}>
      {formatAmount(value, { digits, fixed })}
      {unit && <span className="ml-1 text-muted-foreground">{unit}</span>}
    </span>
  );
}

/** A USD amount in base units (7 decimals), as "$1,234.56". */
export function Usd({ value, digits = 2, className }: { value: BaseUnits; digits?: number; className?: string }) {
  return <span className={cn("whitespace-nowrap tabular-nums", className)}>{formatUsd(value, digits)}</span>;
}
