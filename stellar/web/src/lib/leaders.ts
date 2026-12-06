/**
 * Pure helpers for the leader directory and profile: search and sort, per-signal copy counts,
 * "copies that went through" (with the formula the page shows next to it), how a copied trade
 * reads (side, pair, price), and the relay's indexing progress. Every number comes from the relay's
 * read API, which derives it from chain data; nothing here invents one.
 */

import { symbolFor } from "./deployment";
import type { CopiedTrade, IndexStatus, LeaderSignal, LeaderSummary } from "./relay";
import { RelayError } from "./relay";

// -- directory -----------------------------------------------------------------------------------

export type LeaderSort = "followers" | "funds" | "recent";

export const LEADER_SORTS: { value: LeaderSort; label: string }[] = [
  { value: "followers", label: "Most followed" },
  { value: "funds", label: "Most funds" },
  { value: "recent", label: "Recently active" },
];

export const isLeaderSort = (v: unknown): v is LeaderSort => v === "followers" || v === "funds" || v === "recent";

const time = (iso: string | null) => (iso ? Date.parse(iso) || 0 : 0);
const cmpBig = (a: string, b: string) => {
  const x = BigInt(a);
  const y = BigInt(b);
  return x === y ? 0 : x > y ? 1 : -1;
};

/** A sorted copy. Ties fall back to the other keys, then the address, so the order is stable. */
export function sortLeaders(list: readonly LeaderSummary[], by: LeaderSort): LeaderSummary[] {
  const followers = (a: LeaderSummary, b: LeaderSummary) => b.followers - a.followers;
  const funds = (a: LeaderSummary, b: LeaderSummary) => cmpBig(b.delegatedUsd, a.delegatedUsd);
  const recent = (a: LeaderSummary, b: LeaderSummary) => time(b.lastSignalAt) - time(a.lastSignalAt);
  const order = by === "followers" ? [followers, funds, recent] : by === "funds" ? [funds, followers, recent] : [recent, followers, funds];
  return [...list].sort((a, b) => {
    for (const c of order) {
      const r = c(a, b);
      if (r !== 0) return r;
    }
    return a.address.localeCompare(b.address);
  });
}

/** Leaders whose address contains the query (case-insensitive, spaces ignored). */
export function filterLeaders(list: readonly LeaderSummary[], query: string): LeaderSummary[] {
  const q = query.replace(/\s+/g, "").toUpperCase();
  return q ? list.filter((l) => l.address.includes(q)) : [...list];
}

/** Funds following each leader as a share (0..1) of the largest, for the directory's bars. */
export function fundsShare(list: readonly LeaderSummary[]): Map<string, number> {
  const max = list.reduce((m, l) => (BigInt(l.delegatedUsd) > m ? BigInt(l.delegatedUsd) : m), 0n);
  return new Map(list.map((l) => [l.address, max === 0n ? 0 : Number((BigInt(l.delegatedUsd) * 10_000n) / max) / 10_000]));
}

// -- signals -------------------------------------------------------------------------------------

/** The formula shown next to "copies that went through". */
export const COPY_RATE_FORMULA = "submitted ÷ (submitted + skipped + failed)";

export interface CopyRate {
  submitted: number;
  /** submitted + skipped + failed. */
  total: number;
  /** submitted / total, 0..1. */
  ratio: number;
  /** How many signals the rate covers (only those this relay ran itself). */
  signals: number;
}

/**
 * Share of vault copies that went through, over the signals whose every vault outcome is known
 * (`source: "relay"`). Signals known only from the chain have no skipped or failed count and are
 * left out rather than counted as perfect. Null when no signal qualifies or no vault was tried.
 */
export function copyRate(signals: readonly LeaderSignal[]): CopyRate | null {
  let submitted = 0;
  let total = 0;
  let counted = 0;
  for (const s of signals) {
    if (s.vaults.source !== "relay" || s.vaults.skipped === null || s.vaults.failed === null) continue;
    counted++;
    submitted += s.vaults.submitted;
    total += s.vaults.submitted + s.vaults.skipped + s.vaults.failed;
  }
  if (counted === 0 || total === 0) return null;
  return { submitted, total, ratio: submitted / total, signals: counted };
}

/** One signal's outcome in words, e.g. "48 copied, 2 skipped" or "50 copies seen on-chain". */
export function signalOutcome(s: LeaderSignal): { headline: string; parts: { label: string; count: number; tone: "success" | "warning" | "danger" }[] } {
  const v = s.vaults;
  if (v.source === "chain" || v.skipped === null || v.failed === null) {
    return { headline: v.submitted === 1 ? "1 copy seen on-chain" : `${v.submitted} copies seen on-chain`, parts: [] };
  }
  const parts = [
    { label: "copied", count: v.submitted, tone: "success" as const },
    { label: "skipped", count: v.skipped, tone: "warning" as const },
    { label: "failed", count: v.failed, tone: "danger" as const },
  ];
  const total = v.submitted + v.skipped + v.failed;
  return { headline: `${v.submitted} of ${total} vaults copied`, parts };
}

// -- trades --------------------------------------------------------------------------------------

export interface TradeView {
  /** "Buy" when the vault spent USDC (or another quote), "Sell" when it received it. */
  side: "Buy" | "Sell" | "Swap";
  /** The asset bought or sold, e.g. "XLM". */
  asset: string;
  /** The quote asset, e.g. "USDC". */
  quote: string;
  /** Quote per asset (e.g. USDC per XLM) the vault got; null when the output is unknown. */
  price: number | null;
}

/**
 * How a copied trade reads from the follower's side. USDC is the quote whenever it is one of the
 * two assets; otherwise the trade is a plain swap priced as output per input.
 */
export function tradeView(t: CopiedTrade, quoteSymbol = "USDC"): TradeView {
  const inSym = symbolFor(t.tokenIn);
  const outSym = symbolFor(t.tokenOut);
  const amountIn = Number(t.amountIn);
  const amountOut = t.amountOut === null ? null : Number(t.amountOut);
  const ok = amountOut !== null && amountOut > 0 && amountIn > 0;
  if (inSym === quoteSymbol) return { side: "Buy", asset: outSym, quote: inSym, price: ok ? amountIn / amountOut! : null };
  if (outSym === quoteSymbol) return { side: "Sell", asset: inSym, quote: outSym, price: ok ? amountOut! / amountIn : null };
  return { side: "Swap", asset: outSym, quote: inSym, price: ok ? amountIn / amountOut! : null };
}

// -- indexing ------------------------------------------------------------------------------------

/** True when a read failed only because the relay is still reading the chain (HTTP 503). */
export const isIndexing = (e: unknown) => e instanceof RelayError && e.status === 503;

/**
 * How far the relay's first read has got, 0..1, from `/index/status`; null when it cannot say
 * (fields not known yet). Measured from the first ledger it keeps history from to the latest.
 */
export function indexProgress(s: IndexStatus | undefined): number | null {
  if (!s) return null;
  if (s.ready) return 1;
  const from = s.historyFromLedger ?? s.oldestRetainedLedger;
  const to = s.latestLedger;
  if (from === null || to === null || to <= from) return null;
  return Math.min(1, Math.max(0, (s.nextLedger - from) / (to - from)));
}
