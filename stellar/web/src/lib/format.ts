/**
 * Formatting and parsing for amounts, prices, percentages, times and addresses.
 *
 * Every on-chain amount in this deployment has 7 decimals (Stellar assets and the vault's USD
 * limits alike), so amounts stay `bigint` base units until they are shown. Display goes through
 * `Intl.NumberFormat` for grouping; parsing never rounds: a value with too many decimals is an
 * error, not a silently different number.
 */

/** Decimals of every asset and USD amount in the deployment. */
export const DECIMALS = 7;
/** 1.0 in base units. */
export const ONE = 10n ** BigInt(DECIMALS);

const grouping = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

/** Accepts base units as a bigint or a decimal integer string (the relay sends strings). */
export type BaseUnits = bigint | string;

const toBigInt = (v: BaseUnits): bigint => (typeof v === "bigint" ? v : BigInt(v));

/**
 * Base units to display text: thousands separators, at most `digits` decimals (cut, not rounded,
 * so a balance never shows more than it holds), trailing zeros dropped unless `fixed`.
 */
export function formatAmount(amount: BaseUnits, opts: { digits?: number; fixed?: boolean; decimals?: number } = {}): string {
  const { digits = 4, fixed = false, decimals = DECIMALS } = opts;
  const a = toBigInt(amount);
  const one = 10n ** BigInt(decimals);
  const neg = a < 0n;
  const abs = neg ? -a : a;
  const whole = abs / one;
  let frac = (abs % one).toString().padStart(decimals, "0").slice(0, digits);
  if (!fixed) frac = frac.replace(/0+$/, "");
  return `${neg ? "-" : ""}${grouping.format(whole)}${frac ? `.${frac}` : ""}`;
}

// -- precision rules (one set for the whole app) -------------------------------------------------
//
// - USD: always 2 decimals ("$1,234.50").
// - Token amounts in lists, tables, balances and sentences ("list"): 2 to 4 decimals, cut, never
//   rounded up, so a balance never shows more than it holds ("20.00", "16.7238", "2.30"). A
//   non-zero amount too small for 4 decimals shows every decimal instead of "0.00".
// - Token amounts where the exact figure matters ("detail": a review line, a receipt, an error
//   about a balance): every decimal the chain holds, at least 2.
// - Inputs and "Max" use `plainAmount` (all 7 decimals, no separators).
// - Prices: 4 decimals ("0.1132 USDC per XLM").

/** How many decimals a token amount shows: see the rules above. */
export type Precision = "list" | "detail";

const LIST_DIGITS = 4;
const MIN_DIGITS = 2;

/** A token amount (base units) by the app's precision rules: "list" (default) or "detail". */
export function formatToken(amount: BaseUnits, precision: Precision = "list"): string {
  const a = toBigInt(amount);
  const abs = a < 0n ? -a : a;
  const tiny = abs > 0n && abs < 10n ** BigInt(DECIMALS - LIST_DIGITS);
  const digits = precision === "detail" || tiny ? DECIMALS : LIST_DIGITS;
  const text = formatAmount(a, { digits, fixed: true });
  // Keep two decimals, drop trailing zeros after them.
  const dot = text.indexOf(".");
  let end = text.length;
  while (end > dot + 1 + MIN_DIGITS && text[end - 1] === "0") end--;
  return text.slice(0, end);
}

/** USD base units (7 decimals) as "$1,234.56": always 2 decimals. */
export function formatUsd(amount: BaseUnits): string {
  const a = toBigInt(amount);
  const body = formatAmount(a < 0n ? -a : a, { digits: 2, fixed: true });
  return `${a < 0n ? "-" : ""}$${body}`;
}

const usdNumber = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });
const tokenNumber = new Intl.NumberFormat("en-US", { minimumFractionDigits: MIN_DIGITS, maximumFractionDigits: LIST_DIGITS });

/** A USD figure computed in JavaScript (an example, an estimate): "$1,234.56". */
export function formatUsdValue(n: number): string {
  return usdNumber.format(n);
}

/** A token figure computed in JavaScript (an example, an estimate), with list precision: "16.72". */
export function formatTokenValue(n: number): string {
  return tokenNumber.format(n);
}

/**
 * A dollar limit the follower sets, in a sentence: whole dollars when round ("$100"), otherwise 2
 * decimals ("$12.50"). Stored values and balances use `formatUsd`.
 */
export function formatUsdCap(n: number): string {
  return Number.isInteger(n) ? `$${grouping.format(n)}` : formatUsdValue(n);
}

/** Base units as plain input text: no separators, nothing cut off. */
export function plainAmount(amount: BaseUnits): string {
  const a = toBigInt(amount);
  const neg = a < 0n;
  const abs = neg ? -a : a;
  const frac = (abs % ONE).toString().padStart(DECIMALS, "0").replace(/0+$/, "");
  return `${neg ? "-" : ""}${abs / ONE}${frac ? `.${frac}` : ""}`;
}

/** Parse a positive decimal string into base units. Throws with a message fit for a form field. */
export function parseAmount(s: string): bigint {
  const t = s.trim();
  if (!/^\d+(\.\d{1,7})?$/.test(t)) throw new Error("Enter a positive amount with at most 7 decimals.");
  const [w, f = ""] = t.split(".");
  return BigInt(w!) * ONE + BigInt(f.padEnd(DECIMALS, "0"));
}

/** `parseAmount` that returns null instead of throwing. */
export function tryParseAmount(s: string): bigint | null {
  try {
    return parseAmount(s);
  } catch {
    return null;
  }
}

/**
 * Why `text` cannot be deposited or withdrawn, or null when it can. Reports, never rounds or
 * clamps. `available` is the wallet's balance for a deposit and the vault's for a withdrawal; an
 * unknown balance is not checked here (the network refuses an overdraft and the page says so).
 */
export function amountError(text: string, opts: { available: bigint | undefined; symbol: string; action: "deposit" | "withdraw" }): string | null {
  const { available, symbol, action } = opts;
  const t = text.trim();
  if (t === "") return `Enter how much to ${action}.`;
  const amount = tryParseAmount(t);
  if (amount === null) return "Enter a positive amount with at most 7 decimals, for example 20 or 12.5.";
  if (amount === 0n) return "Enter an amount above 0.";
  if (available !== undefined && amount > available) {
    const held = `${formatToken(available, "detail")} ${symbol}`;
    return action === "deposit" ? `Your wallet holds ${held}. Enter that much or less.` : `The vault holds ${held}. Enter that much or less.`;
  }
  return null;
}

/** Basis points as a percentage: 2500 -> "25%", 125 -> "1.25%". */
export function formatBps(bps: number): string {
  return `${new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(bps / 100)}%`;
}

/** A ratio as a signed percentage: 0.0123 -> "+1.23%". */
export function formatPercent(ratio: number, digits = 2): string {
  return new Intl.NumberFormat("en-US", {
    style: "percent",
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
    signDisplay: "exceptZero",
  }).format(ratio);
}

/** A price as a plain decimal with `digits` decimals (4 by the app's rules): 0.1234 USDC per XLM. */
export function formatPrice(price: number, digits = 4): string {
  return new Intl.NumberFormat("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(price);
}

/**
 * A timestamp to a Date. Accepts ISO-8601 strings (read API), Unix seconds (ledger close times,
 * policy expiry) or milliseconds (relay jobs): numbers below 1e12 are read as seconds.
 */
export function toDate(ts: number | bigint | string): Date {
  if (typeof ts === "string" && !/^\d+$/.test(ts)) return new Date(ts);
  const n = Number(ts);
  return new Date(n < 1e12 ? n * 1000 : n);
}

const relative = new Intl.RelativeTimeFormat("en-US", { numeric: "auto" });
const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ["year", 365 * 86_400],
  ["month", 30 * 86_400],
  ["week", 7 * 86_400],
  ["day", 86_400],
  ["hour", 3_600],
  ["minute", 60],
  ["second", 1],
];

/** "3 minutes ago", "in 2 days". `now` is injectable for tests. */
export function formatRelative(ts: number | bigint | string | Date, now = Date.now()): string {
  const date = ts instanceof Date ? ts : toDate(ts);
  const secs = Math.round((date.getTime() - now) / 1000);
  const abs = Math.abs(secs);
  if (abs < 10) return "just now";
  for (const [unit, size] of UNITS) {
    if (abs >= size || unit === "second") return relative.format(Math.trunc(secs / size), unit);
  }
  return relative.format(secs, "second");
}

const dateTime = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short" });

/** Absolute date and time in the reader's time zone, for titles and tooltips. */
export function formatDateTime(ts: number | bigint | string | Date): string {
  return dateTime.format(ts instanceof Date ? ts : toDate(ts));
}

/** "GABC…WXYZ": first and last `n` characters of an address or hash. */
export function shortAddress(value: string, n = 4): string {
  return value.length > 2 * n + 1 ? `${value.slice(0, n)}…${value.slice(-n)}` : value;
}

/** Plural helper for counts: plural(1, "vault") -> "1 vault", plural(3, "vault") -> "3 vaults". */
export function plural(count: number, one: string, many = `${one}s`): string {
  return `${grouping.format(count)} ${count === 1 ? one : many}`;
}

/** The message of an unknown thrown value. */
export function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
