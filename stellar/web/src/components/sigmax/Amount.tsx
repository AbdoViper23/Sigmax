import { symbolFor } from "@/lib/deployment";
import { formatToken, formatUsd, plainAmount, type BaseUnits, type Precision } from "@/lib/format";
import { cn } from "@/lib/utils";

/**
 * An asset amount in base units (7 decimals) with tabular figures, so columns of amounts line
 * up. Give `token` (C...) to show its ticker, or `symbol` directly. `precision` follows the app's
 * rules (`lib/format.ts`): "list" (2 to 4 decimals, the default) or "detail" (every decimal). The
 * exact amount is always in the title.
 */
export function Amount({
  value,
  token,
  symbol,
  precision = "list",
  className,
}: {
  value: BaseUnits;
  token?: string;
  symbol?: string;
  precision?: Precision;
  className?: string;
}) {
  const unit = symbol ?? (token ? symbolFor(token) : undefined);
  return (
    <span className={cn("whitespace-nowrap tabular-nums", className)} title={`${plainAmount(value)}${unit ? ` ${unit}` : ""}`}>
      {formatToken(value, precision)}
      {/* A real space, so copied text and screen readers get "20.00 USDC", not "20.00USDC". */}
      {unit && (
        <>
          {" "}
          <span className="text-muted-foreground">{unit}</span>
        </>
      )}
    </span>
  );
}

/** A USD amount in base units (7 decimals), as "$1,234.56": always 2 decimals. */
export function Usd({ value, className }: { value: BaseUnits; className?: string }) {
  return <span className={cn("whitespace-nowrap tabular-nums", className)}>{formatUsd(value)}</span>;
}
