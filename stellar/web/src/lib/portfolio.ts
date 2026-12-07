/**
 * The follower's home and vault page, without UI: which vaults an account owns (relay first, the
 * chain as a fallback), how a vault stands, what it is worth at the Reflector price, amount and
 * owner validation that never clamps. Failed writes are described by `lib/tx.ts`.
 */

import type { AssetConfig, TradeMark, VaultCheck } from "@sigmax/stellar-client";
import { useQueries, useQuery, type QueryClient } from "@tanstack/react-query";
import { useState } from "react";

import type { Tone } from "@/components/sigmax/StatusBadge";

import { isAccountAddress } from "./address";
import { COPY_TERMS, reasonText } from "./copy";
import { chain, deploymentAssets, RELAY_URL, symbolFor } from "./deployment";
import { DAY_SECS, delegationState, nowSecs } from "./policy";
import { qk, useOwnedVaults } from "./queries";
import { RelayError, relay, type OutcomeReason, type OwnedVault } from "./relay";
import { checkVault, loadVault, scanOwnedVaults, type VaultView } from "./vault";

const SECOND = 1000;

/** Query keys this module adds. Chain keys start with "chain" so a prefix invalidation reaches them. */
export const pk = {
  scan: (owner: string) => ["chain", "vaults", "owner", owner, "scan"] as const,
  prices: () => ["chain", "oracle", "prices"] as const,
  /** Under the relay's vault prefix, so `qk.vaultActivity`-style invalidations of a vault reach it. */
  summary: (vault: string) => ["relay", "vaults", vault, "summary"] as const,
  /** Local only: a deposit or withdrawal of this vault is confirmed but not yet in the relay's summary. */
  summaryPending: (vault: string) => ["local", "vaults", vault, "summary-pending"] as const,
};

// -- dates --------------------------------------------------------------------------------------

const zoned = new Intl.DateTimeFormat("en-US", { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" });
const dateOnly = new Intl.DateTimeFormat("en-US", { dateStyle: "medium" });

/** "Jan 6, 2027, 12:53 AM UTC": absolute, in the reader's time zone, which it names. */
export const formatDateTimeZone = (d: Date): string => zoned.format(d);

/** "Jan 6, 2027", in the reader's time zone. */
export const formatDateOnly = (d: Date): string => dateOnly.format(d);

// -- status -------------------------------------------------------------------------------------

/**
 * How a vault stands, most urgent first: its policy did not decode (`limited`), it failed the code
 * and registry check (`unverified`), the copying period ended (`expired`), the owner paused it
 * (`paused`), the copying period ends within 7 days (`ending`), or it copies its leader (`copying`).
 */
export type VaultStatusKind = "limited" | "unverified" | "expired" | "paused" | "ending" | "copying";

export const statusLabel: Record<VaultStatusKind, string> = {
  limited: "Limited view",
  unverified: "Not verified",
  expired: COPY_TERMS.ended,
  paused: "Paused",
  ending: COPY_TERMS.endingSoon,
  copying: "Copying",
};

export const statusTone: Record<VaultStatusKind, Tone> = {
  limited: "warning",
  unverified: "danger",
  expired: "danger",
  paused: "warning",
  ending: "warning",
  copying: "success",
};

/** One sentence per status: what it means for the follower's money. */
export const statusHint: Record<VaultStatusKind, string> = {
  limited: "This app could not read the vault's limits. The owner can still withdraw and pause.",
  unverified: "The vault failed the code and registry check. Do not deposit; the owner can still withdraw.",
  expired: "The copying period has ended, so the enclave can no longer trade this vault. Renew to start copying again.",
  paused: "No trade is copied until the owner resumes.",
  ending: "Copying stops when the copying period ends. Renew to keep copying.",
  copying: "Trades of the leader are copied within the vault's limits.",
};

/** `check` is undefined while the verification runs; the status then ignores it. */
export function vaultStatus(view: VaultView, check: VaultCheck | undefined, now = nowSecs()): VaultStatusKind {
  if (!view.state) return "limited";
  if (check && !check.ok) return "unverified";
  const d = delegationState(view.state.policy.expiresAt, now);
  if (d.expired) return "expired";
  if (view.paused) return "paused";
  if (d.endsSoon) return "ending";
  return "copying";
}

/** Entries the vault recorded in its rolling 24-hour window (exits are not recorded), and their USD. */
export function entriesLast24h(recent: TradeMark[], now = nowSecs()): { count: number; usd: bigint } {
  const live = recent.filter((m) => Number(m.timestamp) > now - DAY_SECS);
  return { count: live.length, usd: live.reduce((a, m) => a + m.usd, 0n) };
}

/** Copied trades (entries and exits) closed within the last 24 hours. `at` is ISO-8601. */
export function tradesLast24h(trades: { at: string }[], nowMs = Date.now()): number {
  return trades.filter((t) => nowMs - new Date(t.at).getTime() < DAY_SECS * SECOND).length;
}

// -- valuation ----------------------------------------------------------------------------------

/** Reflector prices by ticker, in the oracle's own decimals. */
export interface Prices {
  decimals: number;
  bySymbol: Record<string, bigint>;
}

/** USD has 7 decimals on-chain, like every amount in the deployment. */
const USD_DECIMALS = 7n;

/**
 * Balances at the oracle's price, as 7-decimal USD, by the relay's own formula
 * (`agent/src/vault-snapshot.ts`). Assets without a price count as 0 and are listed in `unpriced`
 * when the vault holds some, so the page can say the total is partial.
 */
export function valueUsd(balances: Record<string, bigint>, assets: AssetConfig[], prices: Prices): { usd: bigint; unpriced: string[]; byToken: Record<string, bigint | null> } {
  let usd = 0n;
  const unpriced: string[] = [];
  const byToken: Record<string, bigint | null> = {};
  for (const a of assets) {
    const balance = balances[a.token] ?? 0n;
    const price = prices.bySymbol[a.symbol];
    if (price === undefined) {
      byToken[a.token] = null;
      if (balance > 0n) unpriced.push(a.symbol);
      continue;
    }
    const v = (balance * price * 10n ** USD_DECIMALS) / 10n ** BigInt(a.decimals + prices.decimals);
    byToken[a.token] = v;
    usd += v;
  }
  return { usd, unpriced, byToken };
}

/** The assets a view's balances are in: the policy's, or the deployment's for a limited view. */
export const viewAssets = (view: VaultView): AssetConfig[] => view.state?.policy.assets ?? deploymentAssets();

/** Reflector prices of every deployment asset. */
export const useOraclePrices = () =>
  useQuery({
    queryKey: pk.prices(),
    queryFn: async (): Promise<Prices> => {
      const symbols = deploymentAssets().map((a) => a.symbol);
      const o = await chain.oracleState(symbols);
      return { decimals: o.decimals, bySymbol: Object.fromEntries(Object.entries(o.prices).map(([s, p]) => [s, p.price])) };
    },
    staleTime: 60 * SECOND,
  });

// -- my vaults ----------------------------------------------------------------------------------

export interface MyVault {
  vault: string;
  /** The leader the relay saw in the policy; null when unknown (chain scan, unreadable policy). */
  leader: string | null;
  /**
   * Deposits minus withdrawals at the relay's USD valuation, 7-decimal integer string. Undefined
   * when the relay does not report it (an older relay, or a vault found by the chain scan); null
   * when the relay could not value it.
   */
  netDepositedUsd?: string | null;
  /** False when deposits or withdrawals may predate the relay's history (undefined: not reported). */
  historyComplete?: boolean;
}

/** `GET /vaults?owner=` items, with the fields newer relays add. */
type OwnedVaultItem = OwnedVault & { netDepositedUsd?: string | null; historyComplete?: boolean };

/** A relay answer that means "ask the chain instead": no answer, still indexing, or a server error. */
export const relayUnavailable = (e: unknown) => e instanceof RelayError && (e.status === 0 || e.status >= 500);

/**
 * The vaults `owner` owns. The relay's index answers first; when the relay is unavailable (or the
 * user asks, since its snapshot of owners refreshes every two minutes) every factory vault's owner
 * is read on-chain instead. Both lists are merged, relay entries first.
 */
export function useMyVaults(owner: string | null) {
  const relayQ = useOwnedVaults(owner);
  const [scanAsked, setScanAsked] = useState<string | null>(null);
  const fallback = relayQ.isError && relayUnavailable(relayQ.error);
  const scanQ = useQuery({
    queryKey: pk.scan(owner ?? ""),
    queryFn: () => scanOwnedVaults(owner!),
    enabled: !!owner && (fallback || scanAsked === owner),
    staleTime: 60 * SECOND,
  });

  const merged = new Map<string, MyVault>();
  for (const v of (relayQ.data ?? []) as OwnedVaultItem[]) merged.set(v.vault, { vault: v.vault, leader: v.leader, netDepositedUsd: v.netDepositedUsd, historyComplete: v.historyComplete });
  for (const v of scanQ.data ?? []) if (!merged.has(v)) merged.set(v, { vault: v, leader: null });

  const relayReady = relayQ.isSuccess;
  const scanReady = scanQ.isSuccess;
  const source = relayReady ? ("relay" as const) : scanReady ? ("chain" as const) : null;
  /** The relay failed in a way the chain cannot replace (for example a 400), or both failed. */
  const error = relayQ.isError && !fallback ? relayQ.error : fallback && scanQ.isError ? scanQ.error : null;
  return {
    vaults: [...merged.values()],
    /** True until some list is known or both sources failed. */
    isPending: !!owner && !source && !error,
    error,
    /** The relay answered 503: it is still reading the chain. */
    indexing: relayQ.error instanceof RelayError && relayQ.error.status === 503,
    source,
    relayDown: fallback,
    scanning: scanQ.isFetching,
    scanned: scanReady,
    /** Read every factory vault's owner on-chain now. */
    scan: () => {
      if (scanAsked === owner) void scanQ.refetch();
      else setScanAsked(owner);
    },
    refetch: () => {
      void relayQ.refetch();
      if (scanQ.isFetched) void scanQ.refetch();
    },
  };
}

/** Each vault read on-chain, sharing the vault page's cache (`qk.vault`). */
export const useVaultViews = (vaults: string[]) =>
  useQueries({ queries: vaults.map((v) => ({ queryKey: qk.vault(v), queryFn: () => loadVault(v), staleTime: 15 * SECOND })) });

/** Verification of each loaded view (`qk.vaultCheck`). */
export const useVaultChecks = (views: (VaultView | undefined)[]) =>
  useQueries({
    queries: views.map((view, i) => ({
      queryKey: qk.vaultCheck(view?.vault ?? `pending-${i}`),
      queryFn: () => checkVault(view!),
      enabled: !!view,
      staleTime: 5 * 60 * SECOND,
    })),
  });

/** Each vault's copied trades from the relay (`qk.vaultActivity`). */
export const useActivities = (vaults: string[]) =>
  useQueries({
    queries: vaults.map((v) => ({
      queryKey: qk.vaultActivity(v),
      queryFn: ({ signal }: { signal: AbortSignal }) => relay.vaultActivity(v, { signal }),
      staleTime: 30 * SECOND,
      retry: 0,
    })),
  });

// -- validation (reports, never clamps) ---------------------------------------------------------

export type FundsAction = "deposit" | "withdraw";

/** Why `text` cannot be proposed as the vault's next owner, or null when it can (empty is not an error). */
export function newOwnerError(text: string, owner: string, pending: string | null): string | null {
  const t = text.trim();
  if (t === "") return null;
  if (!isAccountAddress(t)) return "Enter a Stellar account address: 56 characters starting with G.";
  if (t === owner) return "That account already owns this vault.";
  if (t === pending) return "That account is already the proposed owner.";
  return null;
}

// -- net deposited ------------------------------------------------------------------------------

/** One deposit or withdrawal call the relay indexed. `amount` is base units; `at` is ISO-8601. */
export interface VaultFlow {
  token: string;
  amount: string;
  /** Deposits: the account that paid in. */
  from?: string;
  /** Withdrawals: the account paid out to. */
  to?: string;
  tx: string;
  ledger: number;
  at: string;
}

/**
 * `GET /vaults/:vault/summary`: the vault's own deposit and withdraw calls (plain token transfers
 * into the vault are not counted) and what they net to, per token (base units) and in USD
 * (7 decimals, at the latest Reflector prices, like the vault's total value; null when a token is
 * unpriced). `historyComplete` false: the relay's history starts after the vault was created, so
 * only calls `since` that time are counted.
 */
export interface VaultSummary {
  vault: string;
  deposits: VaultFlow[];
  withdrawals: VaultFlow[];
  netDeposited: Record<string, string>;
  netDepositedUsd: string | null;
  historyComplete: boolean;
  /** Close time (ISO-8601) of the first ledger whose deposits and withdrawals are indexed; null when unknown. */
  since: string | null;
}

const isIntString = (v: unknown): v is string => typeof v === "string" && /^-?\d+$/.test(v);

/** The summary when `json` has its shape, otherwise null (an answer this app cannot read is not shown). */
export function parseVaultSummary(json: unknown): VaultSummary | null {
  if (!json || typeof json !== "object") return null;
  const o = json as Record<string, unknown>;
  if (typeof o.vault !== "string" || !Array.isArray(o.deposits) || !Array.isArray(o.withdrawals) || typeof o.historyComplete !== "boolean") return null;
  if (!o.netDeposited || typeof o.netDeposited !== "object" || !Object.values(o.netDeposited).every(isIntString)) return null;
  if (o.netDepositedUsd !== null && !isIntString(o.netDepositedUsd)) return null;
  return {
    vault: o.vault,
    deposits: o.deposits as VaultFlow[],
    withdrawals: o.withdrawals as VaultFlow[],
    netDeposited: o.netDeposited as Record<string, string>,
    netDepositedUsd: o.netDepositedUsd as string | null,
    historyComplete: o.historyComplete,
    since: typeof o.since === "string" ? o.since : null,
  };
}

/**
 * Fetch a vault's summary. Resolves null when the relay has no such route or does not index the
 * vault (404), or answers in a shape this app cannot read: the page then leaves the line out.
 * Throws `RelayError` otherwise (status 0: no answer; 503: still indexing).
 */
export async function fetchVaultSummary(vault: string, opts?: { signal?: AbortSignal }): Promise<VaultSummary | null> {
  let res: Response;
  try {
    res = await fetch(`${RELAY_URL}/vaults/${encodeURIComponent(vault)}/summary`, { signal: opts?.signal });
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") throw e;
    throw new RelayError("The Sigmax relay did not answer.", 0);
  }
  if (res.status === 404) return null;
  const json: unknown = await res.json().catch(() => null);
  if (!res.ok) throw new RelayError((json as { error?: string } | null)?.error ?? `The relay answered HTTP ${res.status}.`, res.status);
  return parseVaultSummary(json);
}

/** A vault's net deposits from the relay. `data` null: not available here, hide the line. */
export const useVaultSummary = (vault: string) =>
  useQuery({
    queryKey: pk.summary(vault),
    queryFn: ({ signal }) => fetchVaultSummary(vault, { signal }),
    staleTime: 30 * SECOND,
    // Only "still indexing" is worth asking again soon.
    retry: (count, e) => e instanceof RelayError && e.status === 503 && count < 3,
    retryDelay: 5 * SECOND,
  });

/** True while a confirmed deposit or withdrawal is not yet in the relay's summary (see `awaitSummaryChange`). */
export const useSummaryPending = (vault: string) =>
  useQuery({ queryKey: pk.summaryPending(vault), queryFn: () => false, initialData: false, staleTime: Infinity }).data;

/**
 * After a confirmed deposit or withdrawal of `token`, ask the relay again until its net for that
 * token moves away from `before` (the relay trails the chain by a few ledgers), at most `tries`
 * times. Meanwhile `useSummaryPending` is true, so the page does not set a stale figure beside the
 * new balance. Stops early when this relay serves no summary.
 */
export async function awaitSummaryChange(
  qc: QueryClient,
  vault: string,
  token: string,
  before: string | undefined,
  opts: { tries?: number; everyMs?: number } = {},
): Promise<boolean> {
  const { tries = 15, everyMs = 4 * SECOND } = opts;
  qc.setQueryData(pk.summaryPending(vault), true);
  try {
    for (let i = 0; i < tries; i++) {
      if (i > 0) await new Promise((r) => setTimeout(r, everyMs));
      const s = await qc
        .fetchQuery({ queryKey: pk.summary(vault), queryFn: ({ signal }) => fetchVaultSummary(vault, { signal }), staleTime: 0 })
        .catch(() => undefined);
      if (s === null) return false;
      if (s && (s.netDeposited[token] ?? "0") !== (before ?? "0")) return true;
    }
    return false;
  } finally {
    qc.setQueryData(pk.summaryPending(vault), false);
  }
}

/** Net deposits per asset, funding asset first, zero entries dropped. Tokens outside `assets` keep their contract id as symbol. */
export function netDepositedLines(summary: VaultSummary, assets: AssetConfig[], funding?: string): { token: string; symbol: string; amount: bigint }[] {
  const lines = Object.entries(summary.netDeposited)
    .map(([token, amount]) => ({ token, symbol: assets.find((a) => a.token === token)?.symbol ?? symbolFor(token), amount: BigInt(amount) }))
    .filter((l) => l.amount !== 0n);
  return lines.sort((a, b) => (a.token === funding ? -1 : b.token === funding ? 1 : a.symbol.localeCompare(b.symbol)));
}

/** Each vault's summary, sharing the vault page's cache (`pk.summary`). */
export const useVaultSummaries = (vaults: string[]) =>
  useQueries({
    queries: vaults.map((v) => ({
      queryKey: pk.summary(v),
      queryFn: ({ signal }: { signal: AbortSignal }) => fetchVaultSummary(v, { signal }),
      staleTime: 30 * SECOND,
      retry: (count: number, e: unknown) => e instanceof RelayError && e.status === 503 && count < 3,
      retryDelay: 5 * SECOND,
    })),
  });

/**
 * Net deposited, as every page shows it: the token amounts first (funding asset first), and the USD
 * figure only when it adds something, that is when the net is in more than one asset or in another
 * asset than the funding one. A USDC-only net is said once, in USDC.
 */
export interface NetDeposited {
  lines: { token: string; symbol: string; amount: bigint }[];
  /** At today's Reflector prices, 7-decimal; null when some asset is unpriced. */
  usd: bigint | null;
  /** Show `usd` beside the amounts. */
  showUsd: boolean;
  /** False when some deposits may predate the relay's history. */
  complete: boolean;
  /** The funding asset's ticker, for a zero net ("0.00 USDC"). */
  fundingSymbol: string;
}

function netShape(lines: NetDeposited["lines"], usd: bigint | null, funding: string | undefined, complete: boolean, fundingSymbol: string): NetDeposited {
  const showUsd = usd !== null && (lines.length > 1 || (lines.length === 1 && lines[0]!.token !== funding));
  return { lines, usd, showUsd, complete, fundingSymbol };
}

const symbolIn = (assets: AssetConfig[], token: string | undefined): string | undefined => assets.find((a) => a.token === token)?.symbol;

/** One vault's net deposited, for display. */
export function netDeposited(summary: VaultSummary, assets: AssetConfig[], funding?: string): NetDeposited {
  const fundingSymbol = symbolIn(assets, funding) ?? (funding ? symbolFor(funding) : (assets[0]?.symbol ?? ""));
  return netShape(netDepositedLines(summary, assets, funding), summary.netDepositedUsd === null ? null : BigInt(summary.netDepositedUsd), funding, summary.historyComplete, fundingSymbol);
}

/**
 * Every vault's net deposited added up, per asset, or null until every vault's summary is known (a
 * vault whose relay serves no summary leaves the total out). The funding asset is the one all the
 * vaults share; vaults funded in different assets always show the USD figure.
 */
export function combinedNetDeposited(items: { summary: VaultSummary | null | undefined; assets: AssetConfig[]; funding?: string }[]): NetDeposited | null {
  if (items.length === 0 || items.some((i) => !i.summary)) return null;
  const fundings = new Set(items.map((i) => i.funding));
  const funding = fundings.size === 1 ? items[0]!.funding : undefined;
  const byToken = new Map<string, { token: string; symbol: string; amount: bigint }>();
  let usd: bigint | null = 0n;
  for (const { summary, assets } of items) {
    for (const l of netDepositedLines(summary!, assets)) {
      const cur = byToken.get(l.token);
      byToken.set(l.token, { ...l, amount: (cur?.amount ?? 0n) + l.amount });
    }
    usd = usd === null || summary!.netDepositedUsd === null ? null : usd + BigInt(summary!.netDepositedUsd);
  }
  const lines = [...byToken.values()]
    .filter((l) => l.amount !== 0n)
    .sort((a, b) => (a.token === funding ? -1 : b.token === funding ? 1 : a.symbol.localeCompare(b.symbol)));
  const fundingSymbol = symbolIn(items[0]!.assets, funding) ?? (funding ? symbolFor(funding) : (items[0]!.assets[0]?.symbol ?? ""));
  return netShape(lines, usd, funding, items.every((i) => i.summary!.historyComplete), fundingSymbol);
}

/** The one sentence that invites the comparison, said the same way on the portfolio and the vault page. */
export const COMPARE_NET = "Compare Total value with Net deposited.";

// -- outcomes -----------------------------------------------------------------------------------

/**
 * `GET /vaults/:vault/outcomes`: what this vault did with each signal the relay ran itself, newest
 * first. `reason` is one of a fixed set of codes (null for `copied`); nothing about the sealed
 * signal is in it.
 */
export interface VaultOutcome {
  /** Commitment, lowercase hex. */
  signal: string;
  /** The signal's number in its leader's record ("Signal 7"). */
  signalSeq: number;
  status: "copied" | "skipped" | "failed";
  reason: OutcomeReason | null;
  /** When the relay recorded it, ISO-8601. */
  at: string;
}

const REASONS: readonly OutcomeReason[] = [
  "below_min_size",
  "limit_per_buy",
  "limit_daily",
  "limit_buys_per_day",
  "price_band",
  "paused",
  "expired",
  "no_balance",
  "already_traded",
  "unsupported",
  "pool_depth",
  "other",
];

/** The outcomes when `json` has their shape, otherwise null. An unknown reason code reads as `other`. */
export function parseVaultOutcomes(json: unknown): VaultOutcome[] | null {
  if (!Array.isArray(json)) return null;
  const out: VaultOutcome[] = [];
  for (const o of json as Record<string, unknown>[]) {
    if (!o || typeof o !== "object") return null;
    const { signal, signalSeq, status, reason, at } = o;
    if (typeof signal !== "string" || typeof signalSeq !== "number" || typeof at !== "string") return null;
    if (status !== "copied" && status !== "skipped" && status !== "failed") return null;
    const code = status === "copied" ? null : REASONS.includes(reason as OutcomeReason) ? (reason as OutcomeReason) : "other";
    out.push({ signal, signalSeq, status, reason: code, at });
  }
  return out;
}

/**
 * Fetch a vault's outcomes. Resolves null when the relay has no such route or does not index the
 * vault (404), or answers in a shape this app cannot read: the page then shows copied trades only.
 */
export async function fetchVaultOutcomes(vault: string, opts?: { signal?: AbortSignal }): Promise<VaultOutcome[] | null> {
  let res: Response;
  try {
    res = await fetch(`${RELAY_URL}/vaults/${encodeURIComponent(vault)}/outcomes`, { signal: opts?.signal });
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") throw e;
    throw new RelayError("The Sigmax relay did not answer.", 0);
  }
  if (res.status === 404) return null;
  const json: unknown = await res.json().catch(() => null);
  if (!res.ok) throw new RelayError((json as { error?: string } | null)?.error ?? `The relay answered HTTP ${res.status}.`, res.status);
  return parseVaultOutcomes(json);
}

/** A vault's outcomes from the relay (under its vault prefix, so activity invalidations reach it). */
export const useVaultOutcomes = (vault: string) =>
  useQuery({
    queryKey: [...qk.vaultActivity(vault), "outcomes"] as const,
    queryFn: ({ signal }) => fetchVaultOutcomes(vault, { signal }),
    staleTime: 30 * SECOND,
    retry: (count, e) => e instanceof RelayError && e.status === 503 && count < 3,
    retryDelay: 5 * SECOND,
  });

/** "Signal 7 skipped: the trade was below this vault's minimum size." (wording: `reasonText` in lib/copy.ts) */
export function outcomeSentence(o: VaultOutcome): string {
  return `Signal ${o.signalSeq} ${o.status === "failed" ? "failed" : "skipped"}: ${reasonText(o.reason, "vault")}.`;
}

/** The outcomes a vault page lists beside its trades: skips and failures (a copy is already a trade row). */
export const missedOutcomes = (outcomes: VaultOutcome[] | null | undefined): VaultOutcome[] => (outcomes ?? []).filter((o) => o.status !== "copied");

// -- copying period -----------------------------------------------------------------------------

/** What a renewal changes: the end before and after, both Unix seconds. Computed once, before signing. */
export function renewal(expiresAt: bigint, days: number, now = nowSecs()): { from: bigint; to: bigint } {
  return { from: expiresAt, to: BigInt(now + days * DAY_SECS) };
}

// -- who is looking -----------------------------------------------------------------------------

/**
 * Who is looking at a vault page: its owner (on the right network or not), the account proposed as
 * its next owner, another connected account, or a visitor without a wallet. Only the owner sees
 * the controls; everyone else gets one read-only summary.
 */
export type Viewer = "owner" | "owner-wrong-network" | "pending-owner" | "other" | "guest";

export function vaultViewer(owner: string, me: string | null, networkOk: boolean, pending: string | null | undefined): Viewer {
  if (!me) return "guest";
  if (me === owner) return networkOk ? "owner" : "owner-wrong-network";
  if (pending && me === pending) return "pending-owner";
  return "other";
}

/** The owner's layout, controls included (off while the wallet is on another network). */
export const managesVault = (v: Viewer): boolean => v === "owner" || v === "owner-wrong-network";
