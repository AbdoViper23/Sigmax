/**
 * The leader's side: publishing a sealed signal, this browser's list of sent commitments, plain
 * words for each vault's outcome, and the share link.
 *
 * Publishing, in order (parity with the Tranche 1 leader page):
 *   1. seal the signal in this browser to the encryption key read from the Enclave Registry now,
 *   2. post the ciphertext to the relay under the leader-bound commitment,
 *   3. commit `inner` and the ciphertext hash from the leader's wallet (`chain.commitSignal`),
 *   4. follow the relay's job (`useOwnJob`) until it is final.
 * When the job ends unfinished (`partial`, `failed`, or the relay no longer knows it), the sealed
 * signal is posted again, at most `MAX_REPOSTS` times, while it is still held in memory. It is held
 * in a ref only, never in state, the query cache, storage or a log, and dropped once the run settles.
 *
 * The leader's own reads go with the session token when the leader unlocked it (`lib/session.ts`):
 * the job then keeps each vault's amounts, and the record its `holdings`. Without it they are the
 * public answers, and the page shows what those carry. Once the commit is on-chain, the signal's
 * full details go to `onCommitted` (the studio keeps them in the leader's notebook, `lib/notebook.ts`).
 */

import { prepareSignal, type SignalInput } from "@sigmax/stellar-client";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

import { REASON_TEXT, reasonText } from "./copy";
import { chain, deployment, SHARE_ORIGIN } from "./deployment";
import { errorMessage, plural } from "./format";
import type { SignalNote, NotebookStatus } from "./notebook";
import { fetchLeaderPositions, posk, splitFinished, type LeaderPosition } from "./positions";
import { qk } from "./queries";
import type { Session } from "./session";
import { FINAL_JOB_STATUSES, relay, RelayError, type LeaderDetail, type LeaderSignal, type SignalJob, type VaultResult } from "./relay";
import { loadList, saveList, storageKeys } from "./storage";
import { describeTxError, trackSigner, type TxProblem } from "./tx";

// -- history (commitments only) ------------------------------------------------------------------

/**
 * What this browser remembers about a published signal: never the size, the prices or the pair.
 * The commitment and its kind, and, once the run settled, which vaults copied it and how many
 * skipped or failed (the relay's job, which the chain does not keep).
 */
export interface SentSignal {
  commitment: string;
  kind: "entry" | "close";
  /** Milliseconds since the epoch. */
  at: number;
  commitTx?: string;
  /** Set once the run settled with the relay's results: the vaults (C...) that copied it. */
  copied?: string[];
  skipped?: number;
  failed?: number;
  /** Of `skipped`: vaults that held none of the asset a close sold (`no_balance`): nothing to sell, not a miss. */
  heldNone?: number;
}

const HISTORY_LIMIT = 50;
const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");
const count = (v: unknown): number | undefined => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : undefined);

/**
 * Sent signals of `leader` in this browser, newest first. Same key as the Tranche 1 app; older rows
 * load too. Rows written before closes stopped naming an entry (`entryRef`, `partial`) keep their
 * commitment, kind and outcome; the fields no longer used are dropped. Malformed rows are skipped.
 */
export function loadHistory(leader: string): SentSignal[] {
  return loadList<Record<string, unknown>>(storageKeys.signals(leader)).flatMap((s): SentSignal[] => {
    if (!s || typeof s !== "object" || typeof s.commitment !== "string" || (s.kind !== "entry" && s.kind !== "close") || typeof s.at !== "number") return [];
    if (s.copied !== undefined && !isStrings(s.copied)) return [];
    const row: SentSignal = { commitment: s.commitment, kind: s.kind, at: s.at };
    if (typeof s.commitTx === "string") row.commitTx = s.commitTx;
    if (s.copied !== undefined) {
      row.copied = s.copied as string[];
      row.skipped = count(s.skipped) ?? 0;
      row.failed = count(s.failed) ?? 0;
      const none = count(s.heldNone);
      if (none) row.heldNone = Math.min(none, row.skipped);
    }
    return [row];
  });
}

function rememberSignal(leader: string, entry: SentSignal): SentSignal[] {
  const next = [entry, ...loadHistory(leader).filter((s) => s.commitment !== entry.commitment)].slice(0, HISTORY_LIMIT);
  saveList(storageKeys.signals(leader), next);
  return next;
}

/** Store a settled run's outcome on its history row. */
function rememberOutcome(leader: string, commitment: string, results: VaultResult[]): SentSignal[] {
  const c = countResults(results);
  const heldNone = results.filter((r) => r.status === "skipped" && r.reason === "no_balance").length;
  const next = loadHistory(leader).map((s) =>
    s.commitment === commitment
      ? { ...s, copied: results.filter((r) => r.status === "submitted").map((r) => r.vault), skipped: c.skipped, failed: c.failed, ...(heldNone ? { heldNone } : {}) }
      : s,
  );
  saveList(storageKeys.signals(leader), next);
  return next;
}

// -- the form ------------------------------------------------------------------------------------

export interface PublishInput {
  kind: "entry" | "close";
  base: string;
  quote: string;
  /** Entry: percent of each vault's funding asset to spend, as typed, e.g. "10" or "2.5". */
  sizePct: string;
  /** Close: sell all of each vault's asset (the default), or `closePct` of it. */
  closeAll: boolean;
  /** Close with `closeAll` off: percent of each vault's asset to sell, as typed. */
  closePct: string;
  takeProfit: string;
  stopLoss: string;
}

const PRICE = /^\d+(\.\d+)?$/;

/** Basis points from the percent text, or null when it is not a number from 0.01 to 100 with at most two decimals. */
export function sizeBpsOf(pct: string): number | null {
  const t = pct.trim();
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
  const bps = Math.round(Number(t) * 100);
  return bps >= 1 && bps <= 10_000 ? bps : null;
}

/** The size the signal carries: an entry's share, all of it for a full close, or a partial close's share. */
export function signalSizeBps(v: PublishInput): number | null {
  if (v.kind === "entry") return sizeBpsOf(v.sizePct);
  return v.closeAll ? 10_000 : sizeBpsOf(v.closePct);
}

/** Problems with the form, by field, in words for the field. Empty when it can be published. */
export function publishErrors(v: PublishInput): Partial<Record<keyof PublishInput, string>> {
  const e: Partial<Record<keyof PublishInput, string>> = {};
  const size = "Enter a size from 0.01 to 100 percent, with at most two decimals.";
  if (v.base === v.quote) e.quote = "Pick a funding asset other than the asset traded.";
  if (v.kind === "entry") {
    if (sizeBpsOf(v.sizePct) === null) e.sizePct = size;
    // Take profit and stop loss travel with entries only; a close ignores them.
    for (const k of ["takeProfit", "stopLoss"] as const) {
      const t = v[k].trim();
      if (t && (!PRICE.test(t) || !/[1-9]/.test(t) || t.length > 32)) e[k] = "Enter a positive price, like 0.42, or leave it empty.";
    }
  } else {
    if (!v.closeAll && sizeBpsOf(v.closePct) === null) e.closePct = size;
  }
  return e;
}

/** Said wherever a close is offered: what can and cannot stop a vault from selling (`contracts/vault/src/lib.rs`). */
export const CLOSE_LIMITS =
  "Size and daily limits never block a sell. A vault that is paused, past its copying period, or outside its price band does not sell.";

// -- the close's reference -----------------------------------------------------------------------

/** 32 zero bytes: a close's reference when nothing earlier is known. */
export const NO_ENTRY_REF = "0".repeat(64);

const HEX32 = /^[0-9a-f]{64}$/;

/** The key of a pair in this page's memory, e.g. "XLM/USDC". */
export const pairKey = (base: string, quote: string) => `${base}/${quote}`;

/**
 * The `entry_ref` a close carries. It does not change what the close does (each vault sells its
 * share of everything it holds of the asset, whichever entries bought it), so it is never a choice:
 * the latest entry this page published for the same pair, else the leader's latest commitment on
 * the relay, else 32 zero bytes.
 */
export function closeEntryRef(pair: string, sessionEntries: ReadonlyMap<string, string>, latestCommitment?: string | null): string {
  const mine = sessionEntries.get(pair)?.toLowerCase();
  if (mine && HEX32.test(mine)) return mine;
  const latest = latestCommitment?.toLowerCase();
  return latest && HEX32.test(latest) ? latest : NO_ENTRY_REF;
}

// -- the leader's own reads ------------------------------------------------------------------------

/**
 * Query keys of the studio's own reads. Never under `qk.leader(address)` or `qk.job(commitment)`:
 * an answer made with the leader's token must not land in a cache the public pages read.
 */
export const studioKeys = {
  leader: (address: string) => ["studio", "leader", address] as const,
  job: (commitment: string, own: boolean) => ["studio", "job", commitment, own ? "own" : "public"] as const,
  openPositions: (address: string) => ["studio", "positions", address, "open"] as const,
};

/**
 * A relay job, polled every 3 s until it is final. With the leader's `token` (read at fetch time)
 * it keeps each vault's amounts; once the leader unlocks, the key changes and it is read again.
 */
export function useOwnJob(commitment: string | null, token: string | null) {
  const own = !!token;
  const tokenRef = useRef(token);
  tokenRef.current = token;
  return useQuery({
    queryKey: studioKeys.job(commitment ?? "", own),
    queryFn: ({ signal }) => relay.job(commitment!, { signal, token: own ? tokenRef.current : null }),
    // Unlocking mid-run switches keys: keep showing the same job's public answer until the own one arrives.
    placeholderData: (prev, prevQuery) => (prevQuery?.queryKey[2] === commitment ? prev : undefined),
    enabled: !!commitment,
    refetchInterval: (q) => (q.state.data && FINAL_JOB_STATUSES.includes((q.state.data as SignalJob).status) ? false : 3000),
    staleTime: 0,
  });
}

/** How often the studio reads the leader's record again while it is open (more often while a publish is being indexed: `INDEX_POLL_MS`). */
export const RECORD_REFRESH_MS = 30_000;

/**
 * The leader's record for the studio. With the session `token`: the leader's own answer (adds
 * `holdings`, and its open trades' swaps), under the studio's own key. Without it: the public
 * answer, shared with the profile page.
 */
export function useStudioLeader(address: string, token: string | null) {
  const own = !!token;
  const tokenRef = useRef(token);
  tokenRef.current = token;
  return useQuery({
    queryKey: own ? studioKeys.leader(address) : qk.leader(address),
    queryFn: ({ signal }) => relay.leader(address, { signal, token: own ? tokenRef.current : null }),
    staleTime: 30_000,
    // The record changes without this page: a signal sent from another browser or device, a
    // follower who joins or leaves. Read it again, so the counts and the link preview's `?v=`
    // follow the relay's (this observer only; the app's default stays off).
    refetchInterval: RECORD_REFRESH_MS,
    refetchOnWindowFocus: true,
  });
}

/**
 * The newest signal number an open trade names that the leader's record does not list yet (an
 * entry just published, whose swap the index read before the record was read again), or null
 * when the record lists every one. Only numbers above the newest listed signal count: an old
 * trade's first signal can be older than the record's window, and is never "about to appear".
 * The studio reads the record again when this changes, so the trade's private details (looked
 * up by signal number through the record) show as soon as the trade does.
 */
export function newestUnlistedSignal(
  positions: readonly Pick<LeaderPosition, "entries" | "exits">[] | null | undefined,
  recentSignals: readonly Pick<LeaderSignal, "seq">[] | null | undefined,
): number | null {
  if (!positions?.length || !recentSignals) return null;
  let listed = -1;
  for (const s of recentSignals) if (typeof s.seq === "number" && s.seq > listed) listed = s.seq;
  let newest: number | null = null;
  for (const p of positions) {
    for (const leg of [...p.entries, ...p.exits]) {
      const seq = leg.signalSeq;
      if (typeof seq === "number" && seq > listed && (newest === null || seq > newest)) newest = seq;
    }
  }
  return newest;
}

/**
 * Read the leader's record again, the public and the studio's own, with its open trades and
 * finished trades (an entry or a close changes all of them).
 */
export function invalidateLeader(queryClient: ReturnType<typeof useQueryClient>, address: string) {
  void queryClient.invalidateQueries({ queryKey: qk.leader(address) });
  void queryClient.invalidateQueries({ queryKey: studioKeys.leader(address) });
  void queryClient.invalidateQueries({ queryKey: studioKeys.openPositions(address) });
  void queryClient.invalidateQueries({ queryKey: posk.leader(address, "closed") });
}

/**
 * Read the leader's record and finished trades again, not the open trades (for when a read of the
 * open trades shows a change the studio did not make: a follower left, a trade ended).
 */
export function invalidateRecord(queryClient: ReturnType<typeof useQueryClient>, address: string) {
  void queryClient.invalidateQueries({ queryKey: qk.leader(address) });
  void queryClient.invalidateQueries({ queryKey: studioKeys.leader(address) });
  void queryClient.invalidateQueries({ queryKey: posk.leader(address, "closed") });
}

/** How often the studio reads its open trades again while the relay's index catches up with a run. */
export const INDEX_POLL_MS = 4_000;

/**
 * How often the studio reads its open trades again otherwise, while the private view is unlocked:
 * a follower can exit on their own at any time (Exit now, a withdrawal), and the trade must leave
 * the list without a reload.
 */
export const OPEN_TRADES_REFRESH_MS = 30_000;

/**
 * The leader's open trades (the leader's own session: `run` adds the token and signs in again once
 * on a 401). Read again every few seconds while `polling` (a run's swaps are not indexed yet), every
 * `OPEN_TRADES_REFRESH_MS` otherwise, and when the window gets focus again (this query only; the
 * app's default stays off).
 */
export function useOpenTrades(address: string, run: <T>(fn: (token: string) => Promise<T>) => Promise<T>, enabled: boolean, polling: boolean) {
  return useQuery({
    queryKey: studioKeys.openPositions(address),
    queryFn: ({ signal }) => run((token) => fetchLeaderPositions(address, "open", { token, signal })),
    enabled,
    staleTime: 15_000,
    retry: (count, e) => e instanceof RelayError && e.status === 503 && count < 3,
    retryDelay: 5_000,
    refetchInterval: enabled ? (polling ? INDEX_POLL_MS : OPEN_TRADES_REFRESH_MS) : false,
    refetchOnWindowFocus: enabled,
  });
}

/**
 * What changes when a follower leaves a trade (or a trade ends): which trades are open, and how
 * many vaults are still in each. Compared between reads of the open trades, so the finished
 * trades and the record are read again when it changes, not on every refresh.
 */
export function openTradesSignature(positions: readonly LeaderPosition[] | null | undefined): string | null {
  if (!positions) return null;
  return positions
    .map((p) => `${p.id}:${p.vaultsOpen}:${p.holding ?? ""}:${p.exits.length}`)
    .sort()
    .join("|");
}

/**
 * What the chain index must count before a settled run's swaps are in the leader's record and
 * open trades: `copiedTrades` at least `count` (the count when the run started, plus the vaults it
 * copied into). `at`: when it settled (the wait ends after `INDEX_GRACE_MS` whatever happens).
 */
export interface IndexWait {
  count: number;
  /** The run that is waited for. */
  commitment: string;
  kind: "entry" | "close";
  base: string;
  /** Vaults that traded in it. */
  copied: number;
  /** A close of all of the asset (not a partial close): its trade is expected to end. */
  full?: boolean;
  at: number;
}

/** True while the index has not counted `wait`'s swaps (and the wait is recent). */
export function indexLagging(wait: IndexWait | null, copiedTrades: number | undefined, now = Date.now()): boolean {
  if (!wait || copiedTrades === undefined) return false;
  return now - wait.at < INDEX_GRACE_MS && copiedTrades < wait.count;
}

/**
 * The count to wait for after a run that copied into `copied` vaults: what the index counted when
 * the run started, or a previous wait's target when that one is still ahead of it (two runs in a
 * row before the index caught up), plus this run's copies.
 */
export function nextIndexWait(previous: IndexWait | null, startCount: number, run: Omit<IndexWait, "count">, now = Date.now()): IndexWait {
  // The same run again (its job read once more): keep the wait as it is.
  if (previous && previous.commitment === run.commitment) return previous;
  const base = previous && now - previous.at < INDEX_GRACE_MS ? Math.max(previous.count, startCount) : startCount;
  return { ...run, count: base + run.copied };
}

// -- an open trade in the studio ---------------------------------------------------------------------

/** The deployment's pool that holds both tokens, with their indices in it (a close sells there); null when none does. */
export function closePool(asset: string, funding: string): { pool: string; inIdx: number; outIdx: number; feeBps: number | null } | null {
  for (const v of deployment.venues) {
    const inIdx = v.tokens.indexOf(asset);
    const outIdx = v.tokens.indexOf(funding);
    if (inIdx >= 0 && outIdx >= 0 && inIdx !== outIdx) return { pool: v.pool, inIdx, outIdx, feeBps: typeof v.feeBps === "number" ? v.feeBps : null };
  }
  return null;
}

const big = (v: string | null | undefined): bigint | null => {
  if (typeof v !== "string" || !/^\d+$/.test(v)) return null;
  return BigInt(v);
};

/**
 * The result a full close would realize now, in percent: the pool's own quote (`estimate_swap`,
 * which is net of the pool's fee) for everything the follower vaults still hold, plus what earlier
 * sells received, over what the entries paid. That is the relay's realized result once such a close
 * is indexed (average exit price over average entry price, less 1):
 *   (received + quote) / (sold + holding)  over  spent / bought.
 * Null when a figure is missing or zero.
 */
export function ifClosedNowPct(p: Pick<LeaderPosition, "spent" | "bought" | "sold" | "received" | "holding">, quoteOut: bigint | null | undefined): number | null {
  const spent = big(p.spent);
  const bought = big(p.bought);
  const sold = big(p.sold) ?? 0n;
  const received = big(p.received) ?? 0n;
  const holding = big(p.holding);
  if (quoteOut === null || quoteOut === undefined || quoteOut < 0n || !spent || !bought || !holding) return null;
  const num = (received + quoteOut) * bought;
  const den = (sold + holding) * spent;
  if (den <= 0n) return null;
  const SCALE = 100_000_000n;
  return (Number((num * SCALE) / den) / Number(SCALE) - 1) * 100;
}

/** How often the pool's quote for an open trade is read again while its card is on screen. */
export const CLOSE_QUOTE_REFRESH_MS = 30_000;

/**
 * The pool's quote for selling everything the follower vaults hold of an open trade's asset, in base
 * units of the funding asset, after the pool's fee (the same key as the exit dialog's quote, so the
 * two share a read). `data` undefined while unknown; the query fails when the pool cannot quote.
 */
export function useCloseQuote(p: Pick<LeaderPosition, "asset" | "fundingAsset" | "holding" | "state">, enabled = true) {
  const pool = closePool(p.asset, p.fundingAsset);
  const amount = big(p.holding) ?? 0n;
  const on = enabled && p.state === "open" && !!pool && amount > 0n;
  return useQuery({
    queryKey: ["chain", "pool", pool?.pool ?? "", "quote", pool?.inIdx ?? 0, pool?.outIdx ?? 0, amount.toString()],
    queryFn: () => chain.estimateSwap(pool!.pool, pool!.inIdx, pool!.outIdx, amount),
    enabled: on,
    staleTime: 15_000,
    retry: 1,
    refetchInterval: on ? CLOSE_QUOTE_REFRESH_MS : false,
  });
}

/**
 * A trade that a close from this studio is ending: from its commit until the relay's index has read
 * the sells and the open trades were read again after that. `full`: a close of all of it (the card
 * reads "Closing" and offers nothing); otherwise a partial close (its figures are about to change).
 * `copied`: vaults that sold, once the run settled (0 while it is copying).
 */
export interface TradeClosing {
  full: boolean;
  copied: number;
}

/**
 * Whether the trade in `symbol` is being closed: a close of it is copying right now (`run`), or a
 * settled close of it (`wait`) is still `pending` (the index has not counted its sells, or the open
 * trades have not been read since it did).
 */
export function tradeClosing(
  symbol: string,
  run: Pick<PublishRun, "kind" | "step" | "base" | "closeBps">,
  wait: IndexWait | null,
  pending: boolean,
): TradeClosing | null {
  if (run.kind === "close" && run.step === "copying" && run.base === symbol) return { full: (run.closeBps ?? 10_000) >= 10_000, copied: 0 };
  if (wait && pending && wait.kind === "close" && wait.base === symbol) return { full: wait.full !== false, copied: wait.copied };
  return null;
}

// -- finished trades ----------------------------------------------------------------------------------

/** `finishedTrades` as the relay sends it on `GET /leaders/:address` (trades a signal closed); null from older relays. */
export function relayFinishedTrades(detail: LeaderDetail | undefined): number | null {
  const n = (detail as (LeaderDetail & { finishedTrades?: unknown }) | undefined)?.finishedTrades;
  return typeof n === "number" && Number.isInteger(n) && n >= 0 ? n : null;
}

/**
 * The leader's finished trades as the public page counts them: the relay's `finishedTrades` when it
 * sends it, else the signal-closed trades of the closed list (capped at the relay's page size:
 * `capped`). Null while neither is known.
 */
export function finishedCount(detail: LeaderDetail | undefined, closed: readonly LeaderPosition[] | null | undefined, limit: number): { count: number; capped: boolean } | null {
  const n = relayFinishedTrades(detail);
  if (n !== null) return { count: n, capped: false };
  if (!closed) return null;
  return { count: splitFinished(closed).bySignal.length, capped: closed.length >= limit };
}

// -- a close's verdict, from its rows ---------------------------------------------------------------

/**
 * Where a vault that did not sell stands after a close: `none` (it held nothing of the asset: the
 * relay said `no_balance`, or the chain reads 0), `holds` (it still holds some), `unknown` (its
 * balance is not read yet), `unreadable` (the read failed).
 */
export type MissHolding = "none" | "holds" | "unknown" | "unreadable";

export interface CloseVerdict {
  /** Vaults that sold. */
  sold: number;
  /** Vaults that did not sell because they held none of the asset. */
  heldNone: number;
  /** Vaults that did not sell and still hold the asset. */
  stillHolding: number;
  /**
   * Of `stillHolding`: vaults a second close may still sell in, because what stopped this one can
   * change (the pool's depth or price, a failed transaction, an unknown reason).
   */
  retryable: number;
  /** Of `stillHolding`: vaults whose copying is paused, so no close sells there until the owner resumes. */
  paused: number;
  /** Of `stillHolding`: vaults past their copying period. */
  expired: number;
  /** Vaults that did not sell and whose holding is not read yet. */
  unknown: number;
  /** Vaults that did not sell and whose holding could not be read. */
  unreadable: number;
  /**
   * `sold-all`: every vault that held the asset sold it (some may have held none). `nothing`: no
   * vault held the asset, so nothing was sold. `holding`: at least one vault still holds it (amber,
   * with "Close again"). `reading`: a vault that did not sell is being read. `unread`: what such a
   * vault holds could not be read. `empty`: no vault result.
   */
  tone: "sold-all" | "nothing" | "holding" | "reading" | "unread" | "empty";
}

/** One vault that did not sell: `none` from the relay's `no_balance`, else from its balance (undefined: not read yet; null: could not be read). */
export function missHolding(reason: string | null | undefined, balance: bigint | null | undefined): MissHolding {
  if (reason === "no_balance") return "none";
  if (balance === undefined) return "unknown";
  if (balance === null) return "unreadable";
  return balance > 0n ? "holds" : "none";
}

/** The close's verdict from its rows and what each vault that did not sell holds now (`balanceOf`). */
export function closeVerdict(results: readonly VaultResult[], balanceOf: (vault: string) => bigint | null | undefined): CloseVerdict {
  const v = { sold: 0, heldNone: 0, stillHolding: 0, retryable: 0, paused: 0, expired: 0, unknown: 0, unreadable: 0 };
  for (const r of results) {
    if (r.status === "submitted") {
      v.sold++;
      continue;
    }
    const h = missHolding(r.reason, balanceOf(r.vault));
    if (h === "none") v.heldNone++;
    else if (h === "holds") {
      v.stillHolding++;
      if (closeMayRetry(r)) v.retryable++;
      else if (r.reason === "paused") v.paused++;
      else if (r.reason === "expired") v.expired++;
    } else if (h === "unreadable") v.unreadable++;
    else v.unknown++;
  }
  const tone: CloseVerdict["tone"] =
    results.length === 0
      ? "empty"
      : v.stillHolding > 0
        ? "holding"
        : v.unknown > 0
          ? "reading"
          : v.unreadable > 0
            ? "unread"
            : v.sold > 0
              ? "sold-all"
              : "nothing";
  return { ...v, tone };
}

/** Reasons a second close can get past: the pool's depth or price may change, an unknown reason may not repeat. */
const RETRY_REASONS: ReadonlySet<string> = new Set(["pool_depth", "price_band", "other"]);

/**
 * True when closing again may sell in a vault that did not sell: it failed (a transaction that
 * may go through next time), or was skipped for a reason that can change. Never for a vault that
 * is paused or past its period: a second close would only add a public signal that it skips again.
 */
export function closeMayRetry(r: Pick<VaultResult, "status" | "reason">): boolean {
  if (r.status === "submitted") return false;
  if (r.status === "failed") return true;
  // A code this app does not know reads as "other" everywhere else, so it is retried like one.
  return !r.reason || !(r.reason in REASON_TEXT) || RETRY_REASONS.has(r.reason);
}

/**
 * Why closing again would not help the vaults that still hold the asset, in words, or null when
 * closing again may sell in one of them (or none still holds it).
 */
export function stuckHoldersText(v: Pick<CloseVerdict, "stillHolding" | "retryable" | "paused" | "expired">, symbol: string): string | null {
  if (v.stillHolding === 0 || v.retryable > 0) return null;
  const one = v.stillHolding === 1;
  const keeps = one ? `Their vault keeps the ${symbol} until they exit it from their vault page.` : `Their vaults keep the ${symbol} until each owner exits it from their vault page.`;
  if (v.paused === v.stillHolding) return `${one ? "That follower" : "Those followers"} paused copying. ${keeps}`;
  if (v.expired === v.stillHolding) return `${one ? "That follower's" : "Those followers'"} copying period has ended. ${keeps}`;
  if (v.paused + v.expired === v.stillHolding) return `Those followers paused copying or their copying period has ended. ${keeps}`;
  return `Closing again would not sell there: each row gives the reason. ${keeps}`;
}

/**
 * What each of `vaults` holds of `token` now, read from the chain (shares `useTokenBalance`'s
 * cache). `undefined`: not read yet; `null`: could not be read.
 */
export function useBalances(token: string | null, vaults: readonly string[]): Map<string, bigint | null | undefined> {
  const reads = useQueries({
    queries: vaults.map((vault) => ({
      queryKey: qk.balance(token ?? "", vault),
      queryFn: async () => {
        try {
          return await chain.tokenBalance(token!, vault);
        } catch (e) {
          if (/trustline|#13/i.test(errorMessage(e))) return 0n;
          throw e;
        }
      },
      enabled: !!token,
      staleTime: 15_000,
    })),
  });
  return new Map(vaults.map((v, i) => [v, reads[i]?.isError ? null : reads[i]?.data]));
}

// -- the leader's private view -----------------------------------------------------------------------

/**
 * `locked`: no session (nothing private shows). `trades`: the session is open, the notebook is not
 * (open trades show, signal details do not: after a reload, or when the key signature was
 * declined). `on`: both.
 */
export type PrivateViewState = "locked" | "trades" | "on";

/**
 * One unlock for everything the leader alone sees: the session (open trades, amounts), then the
 * notebook key (each signal's details). Two wallet prompts in a row; a decline at the first stops
 * there. `step`: which prompt is waiting (1 or 2), 0 when none.
 */
export function usePrivateView(session: Pick<Session, "status" | "start">, notebook: { status: NotebookStatus; unlock: () => Promise<boolean> }) {
  const [step, setStep] = useState<0 | 1 | 2>(0);
  const { start, status: sessionStatus } = session;
  const { unlock: unlockNotebook, status: notebookStatus } = notebook;
  const unlock = useCallback(async (): Promise<boolean> => {
    try {
      if (sessionStatus !== "unlocked") {
        setStep(1);
        if (!(await start())) return false;
      }
      if (notebookStatus !== "open") {
        setStep(2);
        return await unlockNotebook();
      }
      return true;
    } finally {
      setStep(0);
    }
  }, [start, sessionStatus, unlockNotebook, notebookStatus]);
  const state: PrivateViewState = sessionStatus !== "unlocked" ? "locked" : notebookStatus === "open" ? "on" : "trades";
  const busy = step !== 0 || sessionStatus === "unlocking" || notebookStatus === "unlocking";
  return { state, step, busy, unlock };
}

// -- layout --------------------------------------------------------------------------------------

/** True while `query` matches (for example `(min-width: 64rem)`, Tailwind's `lg`); false without `matchMedia`. */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const m = typeof window !== "undefined" && window.matchMedia ? window.matchMedia(query) : null;
      m?.addEventListener("change", onChange);
      return () => m?.removeEventListener("change", onChange);
    },
    () => (typeof window !== "undefined" && window.matchMedia ? window.matchMedia(query).matches : false),
    () => false,
  );
}

/** Tailwind's `lg` breakpoint: the studio's two-column layout. */
export const WIDE = "(min-width: 64rem)";

// -- the publish run -----------------------------------------------------------------------------

/** How often a sealed signal is posted again when the relay did not finish it. */
export const MAX_REPOSTS = 2;

/**
 * `sealing` → `sending` → `signing` → `copying` → `settled`, or `error` from any of the first
 * three (then nothing is committed, or the wallet refused). `settled`: the job reached `done`, or
 * it is final and the re-posts are used up, or the relay lost it with nothing left to post.
 */
export type PublishStep = "idle" | "sealing" | "sending" | "signing" | "copying" | "settled" | "error";

export interface PublishRun {
  step: PublishStep;
  kind: "entry" | "close";
  /** Set once the ciphertext is with the relay. */
  commitment: string | null;
  /** The commit transaction, once the network confirmed it: the signal is on the record. */
  commitTx: string | null;
  /** The commit's hash as soon as the wallet signed it, before the network confirms (for the link only). */
  signedTx: string | null;
  reposts: number;
  error: TxProblem | null;
  /** The relay's job, polled while copying. */
  job: SignalJob | undefined;
  /** The step that was under way when `error` happened. */
  failedStep: PublishStep | null;
  /** The job query failed (e.g. the relay restarted and forgot it), and nothing is left to re-post. */
  jobLost: boolean;
  /** The pair, kept in memory for this run's words ("still holds 16.7 XLM"); public once vaults trade. */
  base: string;
  quote: string;
  /** Close only: the share of each vault's asset it sells, in basis points (10 000: all of it). */
  closeBps: number | null;
}

const IDLE: Omit<PublishRun, "job"> = {
  step: "idle",
  kind: "entry",
  commitment: null,
  commitTx: null,
  signedTx: null,
  reposts: 0,
  error: null,
  failedStep: null,
  jobLost: false,
  base: "",
  quote: "",
  closeBps: null,
};

/** The details a published signal had, for the leader's notebook. */
export function signalNote(v: PublishInput, sizeBps: number, commitment: string, at: number, entryRef?: string, commitTx?: string): SignalNote {
  const note: SignalNote = { commitment, kind: v.kind, base: v.base, quote: v.quote, sizeBps, at };
  if (v.kind === "entry") {
    const tp = v.takeProfit.trim();
    const sl = v.stopLoss.trim();
    if (tp) note.takeProfit = tp;
    if (sl) note.stopLoss = sl;
  } else if (entryRef) note.entryRef = entryRef;
  if (commitTx) note.commitTx = commitTx;
  return note;
}

export interface PublishOptions {
  /** The leader's session token, when unlocked: the job then keeps each vault's amounts. */
  token?: string | null;
  /** `copiedTrades` as the chain index counts it now: the baseline a run's copies are added to (`IndexWait`). */
  copiedTrades?: number;
  /** The commit is on-chain: the signal's full details, for the leader's own notebook. Never logged or sent in the clear. */
  onCommitted?: (note: SignalNote) => void;
}

/**
 * One leader's publishing. Mount it under a component keyed by the leader's address: another
 * account then starts from its own history and nothing of the previous account's run.
 */
export function usePublish(leader: string | null, signer: Parameters<typeof chain.commitSignal>[1], opts: PublishOptions = {}) {
  const token = opts.token ?? null;
  const onCommitted = useRef(opts.onCommitted);
  onCommitted.current = opts.onCommitted;
  const queryClient = useQueryClient();
  const [run, setRun] = useState(IDLE);
  const [history, setHistory] = useState<SentSignal[]>(() => (leader ? loadHistory(leader) : []));
  /** The sealed signal, while a run may still need to post it again. Never rendered or stored. */
  const sealed = useRef<{ commitmentHex: string; ciphertextHex: string } | null>(null);
  const reposting = useRef(false);
  /** The latest entry this page published per pair, for a close's reference. Memory only. */
  const sessionEntries = useRef(new Map<string, string>());
  /** The index's `copiedTrades` when the current run started, and what to wait for once it settled. */
  const copiedNow = useRef(opts.copiedTrades);
  copiedNow.current = opts.copiedTrades;
  const startTrades = useRef<number | undefined>(undefined);
  const [indexWait, setIndexWait] = useState<IndexWait | null>(null);
  /** Runs already added to the wait: the job is read again (other key after Lock or unlock), never counted twice. */
  const counted = useRef(new Set<string>());

  // Polled while copying; kept (final, so no longer polled) once settled, unless the relay lost it.
  const job = useOwnJob(run.step === "copying" || (run.step === "settled" && !run.jobLost) ? run.commitment : null, token);
  const jobKey = useCallback((commitment: string) => studioKeys.job(commitment, !!token), [token]);

  const settle = useCallback((lost = false) => {
    sealed.current = null;
    setRun((r) => (r.step === "copying" ? { ...r, step: "settled", jobLost: lost } : r));
  }, []);

  // Watch the job: settle when it is done; post again while it is final but unfinished, or lost.
  useEffect(() => {
    if (run.step !== "copying" || !run.commitment || reposting.current) return;
    const status = job.data?.status;
    const lost = job.isError;
    const final = status !== undefined && FINAL_JOB_STATUSES.includes(status);
    if (!lost && !final) return;
    if (status === "done" && !lost) return settle();
    const held = sealed.current;
    if (!held || held.commitmentHex !== run.commitment || run.reposts >= MAX_REPOSTS) return settle(lost && !job.data);

    reposting.current = true;
    const commitment = run.commitment;
    void relay
      .postSignal(held.commitmentHex, held.ciphertextHex, { token })
      .then((fresh) => {
        // Seed the cache with the re-opened job, so polling resumes from a non-final status.
        queryClient.setQueryData(jobKey(commitment), fresh);
        setRun((r) => (r.commitment === commitment ? { ...r, reposts: r.reposts + 1 } : r));
      })
      .catch(() => {
        setRun((r) => (r.commitment === commitment ? { ...r, reposts: r.reposts + 1 } : r));
        void queryClient.invalidateQueries({ queryKey: jobKey(commitment) });
      })
      .finally(() => {
        reposting.current = false;
      });
  }, [run.step, run.commitment, run.reposts, job.data?.status, job.isError, job.dataUpdatedAt, job.errorUpdatedAt, queryClient, settle, token, jobKey]);

  /** `latestCommitment`: the leader's latest signal on the relay, the close's fallback reference. */
  const publish = useCallback(
    async (v: PublishInput, latestCommitment?: string | null) => {
      if (!leader) return;
      const sizeBps = signalSizeBps(v);
      if (sizeBps === null) return;
      const isClose = v.kind === "close";
      sealed.current = null;
      startTrades.current = copiedNow.current;
      const pair = pairKey(v.base, v.quote);
      setRun({ ...IDLE, step: "sealing", kind: v.kind, base: v.base, quote: v.quote, closeBps: isClose ? sizeBps : null });
      const entryRef = isClose ? closeEntryRef(pair, sessionEntries.current, latestCommitment) : undefined;
      try {
        const input: SignalInput = {
          kind: v.kind,
          leader,
          base: v.base,
          quote: v.quote,
          sizeBps,
          takeProfit: isClose ? undefined : v.takeProfit.trim() || undefined,
          stopLoss: isClose ? undefined : v.stopLoss.trim() || undefined,
          entryRef,
        };
        // Read fresh, not from the cache: a key rotated a minute ago must not get this signal.
        const key = await chain.enclaveEncryptionKey();
        if (!key) throw new Error("No enclave key is registered in the Enclave Registry, so there is nothing to seal to. Try again later.");
        const prepared = prepareSignal(input, key);
        sealed.current = { commitmentHex: prepared.commitmentHex, ciphertextHex: prepared.ciphertextHex };

        setRun((r) => ({ ...r, step: "sending" }));
        const first = await relay.postSignal(prepared.commitmentHex, prepared.ciphertextHex, { token });
        queryClient.setQueryData(jobKey(prepared.commitmentHex), first);
        setRun((r) => ({ ...r, commitment: prepared.commitmentHex }));

        // The wallet commits sha256(plaintext) and sha256(ciphertext); the registry stores the
        // record under the leader-bound commitment, which `commitSignal` checks.
        setRun((r) => ({ ...r, step: "signing" }));
        const tracked = trackSigner(signer, (phase, hash) => {
          if (phase === "submitted" && hash) setRun((r) => (r.commitment === prepared.commitmentHex ? { ...r, signedTx: hash } : r));
        });
        const sent = await chain.commitSignal(leader, tracked, prepared);
        if (!isClose) sessionEntries.current.set(pair, prepared.commitmentHex);
        const at = Date.now();
        setHistory(rememberSignal(leader, { commitment: prepared.commitmentHex, kind: v.kind, at, commitTx: sent.hash }));
        setRun((r) => ({ ...r, step: "copying", commitTx: sent.hash }));
        invalidateLeader(queryClient, leader);
        // The commit is on-chain: now, not before, the details go to the leader's notebook.
        onCommitted.current?.(signalNote(v, sizeBps, prepared.commitmentHex, at, entryRef, sent.hash));
      } catch (e) {
        sealed.current = null;
        setRun((r) => ({ ...r, step: "error", failedStep: r.step, error: publishProblem(e, r.step) }));
      }
    },
    [leader, signer, queryClient, token, jobKey],
  );

  // A finished run keeps its outcome in this browser's history (the last close's outcome, the
  // record's rows until the index catches up) and refreshes the leader's record.
  const settledResults = run.step === "settled" ? job.data?.results : undefined;
  useEffect(() => {
    if (run.step !== "settled" || !leader) return;
    if (run.commitment && settledResults) {
      setHistory(rememberOutcome(leader, run.commitment, settledResults));
      // Vaults traded: the record, open trades and history wait for the index to count the swaps.
      const copied = countResults(settledResults).submitted;
      const start = startTrades.current ?? copiedNow.current;
      if (copied > 0 && start !== undefined && !counted.current.has(run.commitment)) {
        const commitment = run.commitment;
        counted.current.add(commitment);
        const full = run.kind === "close" && (run.closeBps ?? 10_000) >= 10_000;
        setIndexWait((prev) => nextIndexWait(prev, start, { commitment, kind: run.kind, base: run.base, copied, full, at: Date.now() }));
      }
    }
    invalidateLeader(queryClient, leader);
  }, [run.step, run.commitment, run.kind, run.base, run.closeBps, settledResults, leader, queryClient]);

  const reset = useCallback(() => {
    sealed.current = null;
    setRun(IDLE);
  }, []);

  return {
    run: { ...run, job: job.data } satisfies PublishRun,
    history,
    /** The last settled run that copied into vaults, until the index counts its swaps (`indexLagging`). */
    indexWait,
    publish,
    reset,
    busy: run.step === "sealing" || run.step === "sending" || run.step === "signing" || run.step === "copying",
  };
}

/**
 * A publish error in words for the leader, with the raw cause kept for "Details". Relay errors and
 * problems before signing say themselves; an error while signing the commit goes through the
 * app's one transaction-error table (`describeTxError`).
 */
export function publishProblem(e: unknown, step: PublishStep): TxProblem {
  const detail = errorMessage(e);
  const say = (message: string): TxProblem => ({ message, detail });
  if (e instanceof RelayError) {
    if (e.status === 0) return say("The Sigmax relay did not answer, so nothing was committed. Check your connection and publish again.");
    if (e.status === 429) return say("The relay is busy with requests from this address. Nothing was committed. Wait a minute and publish again.");
    if (e.status === 503) return say("The relay is busy with other signals waiting for their commit. Nothing was committed. Try again shortly.");
    return say(`The relay refused the sealed signal, so nothing was committed: ${e.message}`);
  }
  if (step === "signing") {
    const p = describeTxError(e, "commit");
    return /^You declined/.test(p.message) ? say("You declined in your wallet, so nothing was committed. Publish again when you are ready.") : p;
  }
  return say(detail);
}

// -- outcomes in plain words ---------------------------------------------------------------------

/**
 * A vault's reason as a sentence for the leader. The relay serves a fixed reason code (never its
 * own or the enclave's text); anything else, including a raw string from an older relay, reads as
 * "the copy did not go through" (`reasonText`), so no free text reaches the page.
 */
export function vaultReason(reason: string | null | undefined): string {
  const t = reasonText(reason, "vault");
  return `${t.charAt(0).toUpperCase()}${t.slice(1)}.`;
}

export interface ResultCounts {
  submitted: number;
  skipped: number;
  failed: number;
}

export function countResults(results: VaultResult[]): ResultCounts {
  const c = { submitted: 0, skipped: 0, failed: 0 };
  for (const r of results) c[r.status]++;
  return c;
}

// -- a run's outcome ----------------------------------------------------------------------------

/**
 * How a settled run ended, for its title, tone and copy step:
 * - `copied`: every vault that follows the leader copied it;
 * - `some`: at least one copied, at least one skipped or failed;
 * - `reached-none`: vaults follow the leader, and none copied it;
 * - `no-followers`: no vault follows the leader, so there was nothing to copy;
 * - `relay-failed`: the relay could not run the signal at all;
 * - `lost`: the relay no longer knows the signal.
 * Null while the run is not settled.
 */
export type RunOutcome = "copied" | "some" | "reached-none" | "no-followers" | "relay-failed" | "lost";

export function runOutcome(run: Pick<PublishRun, "step" | "job" | "jobLost">): RunOutcome | null {
  if (run.step !== "settled") return null;
  if (!run.job) return "lost";
  const c = countResults(run.job.results);
  const total = c.submitted + c.skipped + c.failed;
  if (total === 0) return run.job.status === "failed" ? "relay-failed" : "no-followers";
  if (c.submitted === 0) return "reached-none";
  return c.submitted === total ? "copied" : "some";
}

/** Outcomes the leader must act on or know about: shown amber. */
export const WARNING_OUTCOMES: readonly RunOutcome[] = ["reached-none", "relay-failed", "lost"];

// -- where followers stand, per pair -----------------------------------------------------------

/**
 * Fields of `GET /leaders/:address` that newer relays add (TRIAGE decisions 5 and 6). Read through
 * these helpers so an older relay, which sends neither, simply hides what needs them.
 */
type NewerLeaderFields = { holdings?: unknown; signalsTotal?: unknown };

/** How many of the leader's follower vaults hold some of `symbol` now (the relay's snapshot), or null when the relay does not say. */
export function vaultsHolding(data: LeaderDetail | undefined, symbol: string): number | null {
  const holdings = (data as NewerLeaderFields | undefined)?.holdings;
  if (!holdings || typeof holdings !== "object") return null;
  const map = holdings as Record<string, { vaults?: unknown } | undefined>;
  const token = deployment.assets[symbol]?.token;
  const entry = (token ? map[token] : undefined) ?? map[symbol];
  if (entry === undefined) return 0;
  const n = entry?.vaults;
  return typeof n === "number" && Number.isInteger(n) && n >= 0 ? n : null;
}

/** Every signal the leader committed, as the relay counts them (`signalsTotal`, else `signals`). */
export function signalsTotal(data: LeaderDetail): number {
  const t = (data as NewerLeaderFields).signalsTotal;
  return typeof t === "number" && Number.isInteger(t) && t >= 0 ? t : data.signals;
}

/** What the close form says about the pair: who still holds the asset, and how the last close went. */
export interface PairPosition {
  /** Follower vaults holding the asset now; null when the relay does not say. */
  vaultsHolding: number | null;
  /** The relay's index is behind a signal this page just sent: the count may be about to change. */
  updating: boolean;
  /** The latest close sent from this browser, with its outcome once settled. */
  lastClose: SentSignal | null;
  /** A close of this asset is being published or copied right now (it is `lastClose`, outcome not in yet). */
  closing?: boolean;
  /** The leader's open trades (own session) include this asset: Close now on it sells all of it. */
  openTrade?: boolean;
}

export function pairPosition(
  data: LeaderDetail | undefined,
  symbol: string,
  history: SentSignal[],
  updating: boolean,
  extra: { closing?: boolean; openTrade?: boolean } = {},
): PairPosition {
  return { vaultsHolding: vaultsHolding(data, symbol), updating, lastClose: history.find((h) => h.kind === "close") ?? null, ...extra };
}

/**
 * A settled close's outcome in one line, e.g. "sold in 2 vaults, 1 held none, 1 skipped" (a vault
 * that held none of the asset had nothing to sell: said apart from a skip). Null while unknown.
 */
export function closeOutcomeLine(close: SentSignal): string | null {
  if (!close.copied) return null;
  const none = Math.min(close.heldNone ?? 0, close.skipped ?? 0);
  const parts = [close.copied.length ? `sold in ${plural(close.copied.length, "vault")}` : "no vault sold"];
  if (none) parts.push(`${none} held none`);
  if ((close.skipped ?? 0) - none > 0) parts.push(`${(close.skipped ?? 0) - none} skipped`);
  if (close.failed) parts.push(`${close.failed} failed`);
  return parts.join(", ");
}

// -- the record, live ----------------------------------------------------------------------------

/** How long after a publish the record waits for the relay's index before it stops saying "Updating". */
export const INDEX_GRACE_MS = 15 * 60_000;

/** Copies of one signal: from the relay that ran it ("relay", reasons known), or from chain events only. */
export interface Copies {
  submitted: number;
  skipped: number | null;
  failed: number | null;
  source: "relay" | "chain";
}

export interface RecordRow {
  commitment: string;
  /** The Signal Registry's sequence number, once indexed. */
  seq?: number;
  /** Known for signals sent from this browser. */
  kind?: "entry" | "close";
  at: number | string;
  tx?: string;
  /** Null while neither the index nor this browser knows the outcome yet. */
  copies: Copies | null;
  /** Why vaults did not copy it, as the relay recorded (reason codes), when it ran the signal. */
  reasons?: LeaderSignal["reasons"];
  indexed: boolean;
}

export interface RecordView {
  rows: RecordRow[];
  /** A signal sent from here is not in the index yet: the Signals count lags. */
  signalsUpdating: boolean;
  /** Copies seen in a settled run are not in the index's trades yet: the Copied trades count lags. */
  tradesUpdating: boolean;
}

/**
 * The record as the page shows it: the relay's index, plus what this browser saw happen, so the
 * counts never contradict a result on the same page. Counts that the index has not caught up
 * with are flagged as updating, never patched with guesses.
 */
export function recordView(data: LeaderDetail, history: SentSignal[], now = Date.now(), wait: IndexWait | null = null): RecordView {
  const sent = new Map(history.map((h) => [h.commitment, h]));
  const indexedCopies = new Map(data.recentSignals.map((s) => [s.commitment, s.vaults.submitted]));
  const fresh = (h: SentSignal) => now - h.at < INDEX_GRACE_MS;

  const fromBrowser = (h: SentSignal | undefined): Copies | null =>
    h?.copied ? { submitted: h.copied.length, skipped: h.skipped ?? 0, failed: h.failed ?? 0, source: "relay" } : null;

  const rows: RecordRow[] = data.recentSignals.map((s) => {
    const h = sent.get(s.commitment);
    const mine = fromBrowser(h);
    // This browser saw the relay's results: they carry skips and reasons the chain does not.
    const copies: Copies = s.vaults.source === "relay" || !mine || mine.submitted < s.vaults.submitted ? s.vaults : mine;
    const reasons = s.reasons ?? (copies === mine ? browserReasons(h) : undefined);
    return { commitment: s.commitment, seq: s.seq, kind: h?.kind, at: s.committedAt, tx: s.tx, copies, ...(reasons ? { reasons } : {}), indexed: true };
  });
  const known = new Set(rows.map((r) => r.commitment));
  for (const h of history) {
    if (!known.has(h.commitment) && h.commitTx && fresh(h)) {
      const reasons = browserReasons(h);
      rows.push({ commitment: h.commitment, kind: h.kind, at: h.at, tx: h.commitTx, copies: fromBrowser(h), ...(reasons ? { reasons } : {}), indexed: false });
    }
  }
  const time = (r: RecordRow) => (typeof r.at === "number" ? r.at : Date.parse(r.at));
  rows.sort((a, b) => time(b) - time(a));

  const signalsUpdating = history.some((h) => h.commitTx && fresh(h) && !indexedCopies.has(h.commitment));
  // Copies the index has counted for the signal itself (`recentTrades` leaves out the swaps of open
  // trades for anyone but the leader, so it cannot tell whether the index caught up).
  // The relay's job sets a signal's `vaults.submitted` before the chain index counts the swaps, so
  // `copiedTrades` is also checked against what this page waits for (`IndexWait`).
  const tradesUpdating =
    indexLagging(wait, data.copiedTrades, now) ||
    history.some((h) => h.copied && h.copied.length > 0 && fresh(h) && (indexedCopies.get(h.commitment) ?? 0) < h.copied.length);
  return { rows, signalsUpdating, tradesUpdating };
}

/** The one reason this browser keeps for a row: how many vaults held none of the asset a close sold. */
function browserReasons(h: SentSignal | undefined): LeaderSignal["reasons"] | undefined {
  return h?.heldNone ? { no_balance: h.heldNone } : undefined;
}

/**
 * The leader's record for the studio: the relay's index merged with this browser's history. While
 * the index lags behind a publish, it is read again every few seconds (for `INDEX_GRACE_MS` at most).
 */
export function useStudioRecord(address: string, history: SentSignal[], token: string | null = null, wait: IndexWait | null = null) {
  const leader = useStudioLeader(address, token);
  const view = leader.data ? recordView(leader.data, history, Date.now(), wait) : null;
  const lagging = !!view && (view.signalsUpdating || view.tradesUpdating);
  const { refetch } = leader;
  useEffect(() => {
    if (!lagging) return;
    const t = setInterval(() => void refetch(), INDEX_POLL_MS);
    return () => clearInterval(t);
  }, [lagging, refetch]);
  return { leader, view };
}

// -- sharing -------------------------------------------------------------------------------------

/**
 * The one link a leader shares: `<share origin>/l/<address>`. The relay answers it with a page that
 * carries this leader's own preview (title, counts, image) for X, Telegram and chat apps, and sends
 * people on to the profile, `/leaders/<address>`. "Open profile" links keep using the profile path.
 */
export function profileUrl(address: string, origin = SHARE_ORIGIN): string {
  return `${origin}/l/${address}`;
}

export interface ShareCounts {
  signals: number;
  followers: number;
  copiedTrades: number;
  /** The relay's `finishedTrades` (trades a signal closed); absent on older relays. */
  finishedTrades?: number;
}

/**
 * The relay's preview image for the leader, with the same `?v=` its share page puts on `og:image`
 * (`<signals>-<followers>-<copied trades>-<finished trades>`; older relays, which send no finished
 * count, leave the last part out; `new` for an address nothing names yet), so the studio never
 * shows an image cached under older counts.
 */
export function ogImageUrl(address: string, counts: ShareCounts, origin = SHARE_ORIGIN): string {
  const isNew = counts.signals === 0 && counts.followers === 0 && counts.copiedTrades === 0;
  const finished = typeof counts.finishedTrades === "number" ? `-${counts.finishedTrades}` : "";
  const v = isNew ? "new" : `${counts.signals}-${counts.followers}-${counts.copiedTrades}${finished}`;
  return `${origin}/l/${address}/og.png?v=${encodeURIComponent(v)}`;
}

/**
 * The post text: what is true today, nothing more. With a domain whose stellar.toml check passed,
 * it says "as <domain> (verified)". With the record's counts (only when they are settled), the
 * ones above zero go in, so a post carries the leader's real numbers.
 */
export function shareText(counts?: ShareCounts | null, verifiedDomain?: string | null): string {
  const who = verifiedDomain ? ` as ${verifiedDomain} (verified)` : "";
  const lead = `I publish sealed trading signals on Sigmax${who}, on Stellar Testnet`;
  const tail = "Copy my trades from a vault you own, inside limits only you set:";
  const parts = counts
    ? [
        counts.signals > 0 && `${plural(counts.signals, "signal")} on the record`,
        counts.followers > 0 && `${plural(counts.followers, "vault")} following`,
        counts.copiedTrades > 0 && plural(counts.copiedTrades, "copied trade"),
      ].filter((p): p is string => !!p)
    : [];
  return parts.length ? `${lead}: ${parts.join(", ")}. ${tail}` : `${lead}. ${tail}`;
}

/** X's web intent for a post with `text` and `url` (no script, no tracking pixel). */
export function xIntentUrl(text: string, url: string): string {
  return `https://twitter.com/intent/tweet?${new URLSearchParams({ text, url }).toString()}`;
}

/** Telegram's share link for `url` with `text`. */
export function telegramShareUrl(text: string, url: string): string {
  return `https://t.me/share/url?${new URLSearchParams({ url, text }).toString()}`;
}
