/**
 * Pure helpers for the leader directory and profile: search and sort, per-signal copy counts and
 * the reasons vaults did not copy, how a copied trade reads (side, pair, price, signal number), the
 * relay's indexing progress, and the leader's verified domain. No success rate is computed: a skip
 * by a follower vault's own rules is not a miss (decision 4). Every number comes from the relay's
 * read API, which derives it from chain data; nothing here invents one.
 */

import { useQuery } from "@tanstack/react-query";

import { REASON_TEXT, reasonText, type ReasonCode } from "./copy";
import { symbolFor } from "./deployment";
import { plural } from "./format";
import { qk } from "./queries";
import type { CopiedTrade, IndexStatus, LeaderSignal, LeaderSummary } from "./relay";
import { RelayError, request } from "./relay";

// -- directory -----------------------------------------------------------------------------------

export type LeaderSort = "followers" | "funds" | "recent";

export const LEADER_SORTS: { value: LeaderSort; label: string }[] = [
  { value: "followers", label: "Most followed" },
  { value: "funds", label: "Most funds" },
  { value: "recent", label: "Recently active" },
];

export const isLeaderSort = (v: unknown): v is LeaderSort => v === "followers" || v === "funds" || v === "recent";

/** The leader profile's tabs, in order; the first is the default (left out of the URL). */
export const LEADER_TABS = ["trades", "signals", "trust", "costs"] as const;
export type LeaderTab = (typeof LEADER_TABS)[number];
export const isLeaderTab = (v: unknown): v is LeaderTab => (LEADER_TABS as readonly unknown[]).includes(v);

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

/**
 * The heading of a leader's signal list: "Latest 20 of 26 signals" when the relay lists only the
 * latest of them, else "26 signals" ("all" is said only when every signal is listed). Without a
 * total, the count of those shown.
 */
export function signalsHeading(shown: number, total?: number): string {
  if (total !== undefined && total > shown) return `Latest ${shown.toLocaleString("en-US")} of ${plural(total, "signal")}`;
  return plural(shown, "signal");
}

const isReason = (code: string): code is ReasonCode => Object.prototype.hasOwnProperty.call(REASON_TEXT, code);

/**
 * A signal's reasons as `{ reason, count }`, most frequent first (codes the app does not know yet
 * count as "other"). Empty when the relay sent none: a chain-only signal, or an older relay.
 */
export function signalReasons(s: Pick<LeaderSignal, "reasons">, opts: { heldNone?: boolean } = {}): { reason: ReasonCode; count: number }[] {
  const counts = new Map<ReasonCode, number>();
  for (const [code, n] of Object.entries(s.reasons ?? {})) {
    if (typeof n !== "number" || !Number.isFinite(n) || n <= 0) continue;
    const reason = isReason(code) ? code : "other";
    // A close's "held none to sell" is not a miss: the row says it in its headline instead.
    if (reason === "no_balance" && opts.heldNone === false) continue;
    counts.set(reason, (counts.get(reason) ?? 0) + Math.floor(n));
  }
  const order = Object.keys(REASON_TEXT);
  return [...counts]
    .map(([reason, count]) => ({ reason, count }))
    .sort((a, b) => b.count - a.count || order.indexOf(a.reason) - order.indexOf(b.reason));
}

/**
 * The reasons in words, for a signal row, through the shared public wording (`reasonText`): "Why
 * vaults did not copy it: the vault held none of the asset to sell (2 vaults); the pool price was
 * too far from the oracle price (1 vault)." When the relay ran the signal and counted misses but kept
 * no reason (an older run), "Reason not recorded". Null otherwise (chain-only, or `{}` when every
 * vault copied), so the row says nothing it cannot back.
 */
export function reasonsLine(s: Pick<LeaderSignal, "reasons"> & Partial<Pick<LeaderSignal, "vaults">>): string | null {
  const parts = signalReasons(s, { heldNone: false });
  if (parts.length === 0) {
    // The relay ran it and counted misses, but kept no reason (an older run): say so, never guess.
    const missed = s.vaults && s.vaults.source === "relay" ? (s.vaults.skipped ?? 0) + (s.vaults.failed ?? 0) : 0;
    return missed > 0 && s.reasons === undefined ? "Reason not recorded: Sigmax kept no outcome for this older signal." : null;
  }
  return `Why vaults did not copy it: ${parts.map((p) => `${reasonText(p.reason, "public")} (${plural(p.count, "vault")})`).join("; ")}.`;
}

/**
 * Vaults that skipped or failed, over the signals the relay ran itself, and the newest such
 * signal, for the list's lead line ("2 copies were not made: see Signal 7"). Null when there are none.
 */
export function notCopied(signals: readonly LeaderSignal[]): { count: number; first: LeaderSignal } | null {
  let count = 0;
  let first: LeaderSignal | null = null;
  for (const s of signals) {
    const n = (s.vaults.skipped ?? 0) - heldNoneOf(s) + (s.vaults.failed ?? 0);
    if (s.vaults.source !== "relay" || n === 0) continue;
    count += n;
    first ??= s;
  }
  return first ? { count, first } : null;
}

/**
 * Vaults that skipped a close because they held none of the asset (`no_balance`): nothing to sell,
 * which is not a miss (round 4). Never more than the skips the relay counted.
 */
export function heldNoneOf(s: Pick<LeaderSignal, "reasons" | "vaults">): number {
  const n = s.reasons?.no_balance;
  if (typeof n !== "number" || !Number.isFinite(n) || n <= 0) return 0;
  return Math.min(Math.floor(n), s.vaults.skipped ?? 0);
}

/** `neutral`: a vault that held nothing to sell (grey, not amber). */
export type OutcomeTone = "success" | "neutral" | "warning" | "danger";

export interface SignalOutcome {
  /** One line, e.g. "48 of 50 vaults copied", "50 copies seen on-chain", "No copies seen on-chain". */
  headline: string;
  /**
   * The bar's segments, only those with a count. Empty means no bar at all: a signal nobody copied
   * shows words, never an empty track.
   */
  parts: { label: string; count: number; tone: OutcomeTone }[];
  /** No vault copied it. The list's footnote explains why that is not necessarily an error. */
  zero: boolean;
  /** Per-vault outcomes are known (this relay ran the signal). */
  known: boolean;
}

/**
 * One signal's outcome in words and bar segments. Signals this relay ran itself carry every
 * vault's outcome (copied, skipped, failed); others carry only the copies seen on-chain, so a
 * 0 there says nothing about why (decision 7: "No copies seen on-chain", never "skips not known").
 */
export function signalOutcome(s: LeaderSignal): SignalOutcome {
  const v = s.vaults;
  if (v.source === "chain" || v.skipped === null || v.failed === null) {
    if (v.submitted === 0) return { headline: "No copies seen on-chain", parts: [], zero: true, known: false };
    return {
      headline: v.submitted === 1 ? "1 copy seen on-chain" : `${v.submitted} copies seen on-chain`,
      parts: [{ label: "copied", count: v.submitted, tone: "success" }],
      zero: false,
      known: false,
    };
  }
  const total = v.submitted + v.skipped + v.failed;
  // 0/0/0 is what a run with no vault following and a run the enclave could not serve both look
  // like: say only what is true in both cases.
  if (total === 0) return { headline: "No vault copied it", parts: [], zero: true, known: true };
  const heldNone = heldNoneOf(s);
  const parts = (
    [
      { label: heldNone > 0 ? "sold" : "copied", count: v.submitted, tone: "success" },
      { label: "held none", count: heldNone, tone: "neutral" },
      { label: "skipped", count: v.skipped - heldNone, tone: "warning" },
      { label: "failed", count: v.failed, tone: "danger" },
    ] as const
  ).filter((p) => p.count > 0);
  // A close where some vaults held none: say what was sold, and that the others had nothing to sell.
  const headline =
    heldNone > 0
      ? v.submitted > 0
        ? `Sold in ${plural(v.submitted, "vault")}; ${heldNone} held none`
        : `${heldNone === 1 ? "The vault" : `All ${heldNone} vaults`} held none to sell`
      : `${v.submitted} of ${total} ${total === 1 ? "vault" : "vaults"} copied`;
  return { headline, parts: [...parts], zero: v.submitted === 0, known: true };
}

/**
 * A row's bar width: a signal the relay ran is drawn against its own vault count, so "1 of 1"
 * fills the bar (round 4); a chain-only count ("18 copies seen on-chain") keeps the list's shared
 * `scale`, since nothing says how many vaults it could have reached.
 */
export function rowScale(s: LeaderSignal, scale: number): number {
  const o = signalOutcome(s);
  if (!o.known) return Math.max(1, scale);
  const total = s.vaults.submitted + (s.vaults.skipped ?? 0) + (s.vaults.failed ?? 0);
  return Math.max(1, total);
}

/** The bar's full width for chain-only rows: the busiest signal shown (every vault counted), at least 1. */
export function signalScale(signals: readonly LeaderSignal[]): number {
  return Math.max(1, ...signals.map((s) => s.vaults.submitted + (s.vaults.skipped ?? 0) + (s.vaults.failed ?? 0)));
}

/** One square per signal, oldest first whatever the input order (sorted by seq): copied by at least one vault or not. */
export function signalStrip(signals: readonly LeaderSignal[]): { seq: number; copied: boolean }[] {
  return [...signals].sort((a, b) => a.seq - b.seq).map((s) => ({ seq: s.seq, copied: !signalOutcome(s).zero }));
}

// -- trades --------------------------------------------------------------------------------------

/**
 * The signal a copied trade came from, as "Signal 6": the relay's own number (`signalSeq`) first,
 * then `fallback` (for example the profile's map of listed signals); undefined when neither knows.
 */
export function tradeSignalLabel(t: Pick<CopiedTrade, "signal" | "signalSeq">, fallback?: (commitment: string) => string | undefined): string | undefined {
  if (typeof t.signalSeq === "number" && Number.isSafeInteger(t.signalSeq) && t.signalSeq >= 0) return `Signal ${t.signalSeq}`;
  return fallback?.(t.signal);
}

export interface TradeView {
  /** "Buy" when the vault spent USDC (or another quote), "Sell" when it received it. */
  side: "Buy" | "Sell" | "Swap";
  /** The asset bought or sold, e.g. "XLM". */
  asset: string;
  /** The quote asset, e.g. "USDC". */
  quote: string;
  /**
   * Quote per asset (e.g. USDC per XLM) the vault got. When the pool's output is not known, the
   * vault's floor (`minOut`) stands in and the price is a bound; null when neither gives one.
   */
  price: number | null;
  /** "exact" from the real output; otherwise the bound the floor proves. */
  bound: "exact" | "at most" | "at least";
}

/**
 * How a copied trade reads from the follower's side. USDC is the quote whenever it is one of the
 * two assets; otherwise the trade is a plain swap priced as input per output. Without the real
 * output, the floor the vault accepted gives a bound: a buy paid at most that much per unit, a sell
 * got at least that much.
 */
export function tradeView(t: Pick<CopiedTrade, "tokenIn" | "tokenOut" | "amountIn" | "amountOut" | "minOut">, quoteSymbol = "USDC"): TradeView {
  const inSym = symbolFor(t.tokenIn);
  const outSym = symbolFor(t.tokenOut);
  const exact = t.amountOut !== null;
  const amountIn = Number(t.amountIn);
  const amountOut = Number(t.amountOut ?? t.minOut);
  const ok = amountOut > 0 && amountIn > 0;
  if (outSym === quoteSymbol && inSym !== quoteSymbol) {
    return { side: "Sell", asset: inSym, quote: outSym, price: ok ? amountOut / amountIn : null, bound: exact ? "exact" : "at least" };
  }
  const side = inSym === quoteSymbol ? "Buy" : "Swap";
  return { side, asset: outSym, quote: inSym, price: ok ? amountIn / amountOut : null, bound: exact ? "exact" : "at most" };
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

// -- identity ------------------------------------------------------------------------------------

/**
 * `GET /leaders/:address/identity`: the leader's domain, checked by the relay the SEP-1 way. The
 * account's on-chain `home_domain` names the domain, and that domain's
 * `https://<domain>/.well-known/stellar.toml` lists the address in `ACCOUNTS`. Both directions,
 * or `verified` is false. It proves control of a domain, not who a person is.
 */
export interface LeaderIdentity {
  address: string;
  /** The account's `home_domain`, lowercased; null when it has none or it could not be read. Unverified until `verified`. */
  homeDomain: string | null;
  verified: boolean;
  /** ISO-8601 time of the relay's check. */
  checkedAt: string;
  /** Why `verified` is false; absent when verified. */
  reason?: string;
}

export const fetchLeaderIdentity = (address: string, o?: { signal?: AbortSignal }) =>
  request<LeaderIdentity>(`/leaders/${encodeURIComponent(address)}/identity`, o);

/** A DNS name: dot-separated labels of letters, digits and inner hyphens, at most 253 characters. */
const HOSTNAME = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export interface VerifiedDomain {
  domain: string;
  checkedAt: string;
}

/**
 * The domain to show for a leader, or null. Only a check that passed (`verified === true`) for
 * this very address, with a domain that is a plain DNS name, counts; anything else shows nothing,
 * never "unverified", and an unverified value is never shown or turned into a link.
 */
export function verifiedDomain(identity: LeaderIdentity | null | undefined, address: string): VerifiedDomain | null {
  if (!identity || identity.verified !== true || identity.address !== address) return null;
  const domain = typeof identity.homeDomain === "string" ? identity.homeDomain.trim().toLowerCase() : "";
  if (!HOSTNAME.test(domain)) return null;
  return { domain, checkedAt: identity.checkedAt };
}

/** The relay's stellar.toml check for `address` (cached there for 10 minutes; never retried here). */
export const useLeaderIdentity = (address: string) =>
  useQuery({
    queryKey: [...qk.leader(address), "identity"] as const,
    queryFn: ({ signal }) => fetchLeaderIdentity(address, { signal }),
    staleTime: 10 * 60_000,
    retry: 0,
  });

/** The verified domain of `address`, or null while loading, on any error, or when not verified. */
export function useVerifiedDomain(address: string): VerifiedDomain | null {
  return verifiedDomain(useLeaderIdentity(address).data, address);
}
