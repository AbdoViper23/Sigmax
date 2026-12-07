/**
 * The follower's home and vault page, without UI: which vaults an account owns (relay first, the
 * chain as a fallback), how a vault stands, what it is worth at the Reflector price, amount and
 * owner validation that never clamps. Failed writes are described by `lib/tx.ts`.
 */

import { swapArgs, type AssetConfig, type Policy, type TradeMark, type VaultCheck } from "@sigmax/stellar-client";
import { Address, nativeToScVal, type xdr } from "@stellar/stellar-sdk";
import { useQueries, useQuery, type QueryClient } from "@tanstack/react-query";
import { useMemo, useState, useSyncExternalStore } from "react";

import type { Tone } from "@/components/sigmax/StatusBadge";

import { isAccountAddress } from "./address";
import { COPY_TERMS, reasonText } from "./copy";
import { chain, deployment, deploymentAssets, RELAY_URL, symbolFor } from "./deployment";
import { formatToken } from "./format";
import { DAY_SECS, delegationState, nowSecs } from "./policy";
import { qk, useOwnedVaults } from "./queries";
import { RelayError, relay, type OutcomeReason, type OwnedVault } from "./relay";
import { SessionLockedError, type Session } from "./session";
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
  limited: "This app could not read the vault's limits.",
  unverified: "The vault failed the code and registry check.",
  expired: "The copying period has ended, so the enclave can no longer trade this vault.",
  paused: "No trade is copied until the owner resumes.",
  ending: "Copying stops when the copying period ends.",
  copying: "Trades of the leader are copied within the vault's limits.",
};

/** What to do about a status, said in the hint beside "Copying" (the page's alerts say it too). */
export const statusMore: Partial<Record<VaultStatusKind, string>> = {
  limited: "The owner can still withdraw and pause.",
  unverified: "Do not deposit; the owner can still withdraw.",
  expired: "Renew to start copying again.",
  ending: "Renew to keep copying.",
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

export interface LimitUsage {
  buys: { used: number; max: number; ratio: number; near: boolean };
  usd: { used: bigint; max: bigint; ratio: number; near: boolean };
}

const NEAR_LIMIT = 0.8;

/** What the vault used of its rolling 24 h limits. `near` from 80%. A zero limit gives ratio 1. The ratio is not clamped. */
export function limitUsage(recent: TradeMark[], policy: Pick<Policy, "maxDailyTrades" | "maxDailyUsd">, now = nowSecs()): LimitUsage {
  const { count, usd } = entriesLast24h(recent, now);
  const buys = policy.maxDailyTrades === 0 ? 1 : count / policy.maxDailyTrades;
  const dollars = policy.maxDailyUsd === 0n ? 1 : Number((usd * 10n ** 9n) / policy.maxDailyUsd) / 1e9;
  return {
    buys: { used: count, max: policy.maxDailyTrades, ratio: buys, near: buys >= NEAR_LIMIT },
    usd: { used: usd, max: policy.maxDailyUsd, ratio: dollars, near: dollars >= NEAR_LIMIT },
  };
}

/** Each part's share of the total, in the order given; zero parts dropped; [] when the total is 0. */
export function allocation(parts: readonly { symbol: string; usd: bigint }[]): { symbol: string; share: number }[] {
  const total = parts.reduce((a, p) => a + p.usd, 0n);
  if (total <= 0n) return [];
  return parts.filter((p) => p.usd > 0n).map((p) => ({ symbol: p.symbol, share: Number(p.usd) / Number(total) }));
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

/** What the owner-only reads need from `useSession(owner)` (`lib/session.ts`). */
export type OwnerSession = Pick<Session, "status" | "run">;

/**
 * Each vault's copied trades from the relay. Without the owner's session the relay leaves out the
 * swaps of trades still open, so with an unlocked `session` the owner's own read (with the token,
 * under its own key below `qk.vaultActivity`) is used instead; locked, the public read.
 */
export const useActivities = (vaults: string[], session?: OwnerSession) => {
  const owner = session?.status === "unlocked";
  return useQueries({
    queries: vaults.map((v) => ({
      queryKey: owner ? ([...qk.vaultActivity(v), "owner"] as const) : qk.vaultActivity(v),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        owner ? session!.run((token) => relay.vaultActivity(v, { token, signal })) : relay.vaultActivity(v, { signal }),
      staleTime: 30 * SECOND,
      retry: 0,
    })),
  });
};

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
 *
 * Never a negative amount of a traded asset (round 4): after an Exit now the owner has withdrawn
 * XLM that copied trades bought, not XLM they deposited, so "-4.97 XLM deposited" would be false.
 * Such an asset leaves `lines` for `fromTrades` ("plus trades"), and the USD figure, which the relay
 * computes over every asset, is then left out.
 */
export interface NetDeposited {
  lines: { token: string; symbol: string; amount: bigint }[];
  /** Traded assets withdrawn beyond what was deposited of them (positive amounts): they came from trades. */
  fromTrades: { token: string; symbol: string; amount: bigint }[];
  /** At today's Reflector prices, 7-decimal; null when some asset is unpriced or `fromTrades` is not empty. */
  usd: bigint | null;
  /** Show `usd` beside the amounts. */
  showUsd: boolean;
  /** False when some deposits may predate the relay's history. */
  complete: boolean;
  /** The funding asset's ticker, for a zero net ("0.00 USDC"). */
  fundingSymbol: string;
}

type NetLine = NetDeposited["lines"][number];

/** Split a vault's net lines: a traded asset (not `funding`) below zero came from trades. */
function splitFromTrades(lines: NetLine[], funding: string | undefined): { kept: NetLine[]; fromTrades: NetLine[] } {
  const kept: NetLine[] = [];
  const fromTrades: NetLine[] = [];
  for (const l of lines) {
    if (l.amount < 0n && funding !== undefined && l.token !== funding) fromTrades.push({ ...l, amount: -l.amount });
    else kept.push(l);
  }
  return { kept, fromTrades };
}

function netShape(lines: NetLine[], fromTrades: NetLine[], usd: bigint | null, funding: string | undefined, complete: boolean, fundingSymbol: string): NetDeposited {
  const u = fromTrades.length ? null : usd;
  const showUsd = u !== null && (lines.length > 1 || (lines.length === 1 && lines[0]!.token !== funding));
  return { lines, fromTrades, usd: u, showUsd, complete, fundingSymbol };
}

const symbolIn = (assets: AssetConfig[], token: string | undefined): string | undefined => assets.find((a) => a.token === token)?.symbol;

/** One vault's net deposited, for display. */
export function netDeposited(summary: VaultSummary, assets: AssetConfig[], funding?: string): NetDeposited {
  const fundingSymbol = symbolIn(assets, funding) ?? (funding ? symbolFor(funding) : (assets[0]?.symbol ?? ""));
  const { kept, fromTrades } = splitFromTrades(netDepositedLines(summary, assets, funding), funding);
  return netShape(kept, fromTrades, summary.netDepositedUsd === null ? null : BigInt(summary.netDepositedUsd), funding, summary.historyComplete, fundingSymbol);
}

/**
 * Every vault's net deposited added up, per asset, or null until every vault's summary is known (a
 * vault whose relay serves no summary leaves the total out). The funding asset is the one all the
 * vaults share; vaults funded in different assets always show the USD figure. Each vault's traded
 * assets below zero go to `fromTrades` before the sum, so one vault's exit never cancels another's deposit.
 */
export function combinedNetDeposited(items: { summary: VaultSummary | null | undefined; assets: AssetConfig[]; funding?: string }[]): NetDeposited | null {
  if (items.length === 0 || items.some((i) => !i.summary)) return null;
  const fundings = new Set(items.map((i) => i.funding));
  const funding = fundings.size === 1 ? items[0]!.funding : undefined;
  const byToken = new Map<string, NetLine>();
  const tradedByToken = new Map<string, NetLine>();
  const add = (m: Map<string, NetLine>, l: NetLine) => {
    const cur = m.get(l.token);
    m.set(l.token, { ...l, amount: (cur?.amount ?? 0n) + l.amount });
  };
  let usd: bigint | null = 0n;
  for (const { summary, assets, funding: own } of items) {
    const { kept, fromTrades } = splitFromTrades(netDepositedLines(summary!, assets), own);
    for (const l of kept) add(byToken, l);
    for (const l of fromTrades) add(tradedByToken, l);
    usd = usd === null || summary!.netDepositedUsd === null ? null : usd + BigInt(summary!.netDepositedUsd);
  }
  const order = (a: NetLine, b: NetLine) => (a.token === funding ? -1 : b.token === funding ? 1 : a.symbol.localeCompare(b.symbol));
  const lines = [...byToken.values()].filter((l) => l.amount !== 0n).sort(order);
  const fromTrades = [...tradedByToken.values()].sort(order);
  const fundingSymbol = symbolIn(items[0]!.assets, funding) ?? (funding ? symbolFor(funding) : (items[0]!.assets[0]?.symbol ?? ""));
  return netShape(lines, fromTrades, usd, funding, items.every((i) => i.summary!.historyComplete), fundingSymbol);
}

/** The traded assets of `fromTrades` in a list: "4.97 XLM" or "4.97 XLM and 0.01 BTC"; null when there is none. */
export function plusTradesList(net: Pick<NetDeposited, "fromTrades">): string | null {
  if (!net.fromTrades.length) return null;
  return net.fromTrades.map((l) => `${formatToken(l.amount)} ${l.symbol}`).join(" and ");
}

/** The sentence under a net that left traded assets out: what the owner withdrew from trades. */
export function plusTradesSentence(net: Pick<NetDeposited, "fromTrades">): string | null {
  const list = plusTradesList(net);
  return list ? `Plus trades: you also withdrew ${list} that copied trades bought, which is not a deposit, so it is not counted here.` : null;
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
 * Fetch a vault's outcomes, with the vault owner's session `token` (round 3: the relay serves them
 * to the owner only, 401 otherwise). Resolves null when the relay has no such route or does not
 * index the vault (404), or answers in a shape this app cannot read: the page then shows copied
 * trades only.
 */
export async function fetchVaultOutcomes(vault: string, opts?: { token?: string | null; signal?: AbortSignal }): Promise<VaultOutcome[] | null> {
  let res: Response;
  try {
    res = await fetch(`${RELAY_URL}/vaults/${encodeURIComponent(vault)}/outcomes`, {
      headers: opts?.token ? { authorization: `Bearer ${opts.token}` } : undefined,
      signal: opts?.signal,
    });
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") throw e;
    throw new RelayError("The Sigmax relay did not answer.", 0);
  }
  if (res.status === 404) return null;
  const json: unknown = await res.json().catch(() => null);
  if (!res.ok) throw new RelayError((json as { error?: string } | null)?.error ?? `The relay answered HTTP ${res.status}.`, res.status);
  return parseVaultOutcomes(json);
}

/**
 * A vault's outcomes from the relay (under its vault prefix, so activity invalidations reach it).
 * The owner's alone: it runs only while `session` is unlocked, so a guest never asks.
 */
export const useVaultOutcomes = (vault: string, session: OwnerSession) =>
  useQuery({
    queryKey: [...qk.vaultActivity(vault), "outcomes"] as const,
    queryFn: ({ signal }) => session.run((token) => fetchVaultOutcomes(vault, { token, signal })),
    enabled: session.status === "unlocked",
    staleTime: 30 * SECOND,
    retry: (count, e) => e instanceof RelayError && e.status === 503 && count < 3,
    retryDelay: 5 * SECOND,
  });

/** "Signal 7 skipped: the trade was below this vault's minimum size." (wording: `reasonText` in lib/copy.ts) */
export function outcomeSentence(o: VaultOutcome): string {
  return o.status === "failed"
    ? `Signal ${o.signalSeq} failed: ${reasonText(o.reason, "vault")}. Nothing left your vault.`
    : `Signal ${o.signalSeq} skipped: ${reasonText(o.reason, "vault")}.`;
}

/** The outcomes a vault page lists beside its trades: skips and failures (a copy is already a trade row). */
export const missedOutcomes = (outcomes: VaultOutcome[] | null | undefined): VaultOutcome[] => (outcomes ?? []).filter((o) => o.status !== "copied");

// -- recording an exit ---------------------------------------------------------------------------

/**
 * Where recording an Exit now as a sale stands (`POST /vaults/:vault/exits`, decision 2). The sale
 * itself is done either way; this only decides how History lists the trade.
 * - `recorded`: the relay checked both transactions and closed the trade as "Exited: sold from your wallet".
 * - `unsupported`: the relay has no such route (404, an older relay): History lists it as withdrawn.
 * - `rejected`: the relay checked and refused (422, for example `no_open_position`: no copied trade in
 *   that asset; 409: a transaction already recorded with another exit; 403: not the owner): its reason in `message`.
 * - `locked`: the owner's session ended; recording needs one more signature.
 * - `failed`: no answer or a server error: worth trying again.
 */
export type ExitRecordState = "idle" | "recording" | "recorded" | "unsupported" | "rejected" | "locked" | "failed";

export interface ExitRecord {
  state: ExitRecordState;
  /** The relay's own words for `rejected` and `failed`: for a `title` or the console, never the page text. */
  message?: string;
  /** The relay's refusal code (`agent/src/exits.ts` `ExitCode`), when it sent one. */
  code?: string;
  /** `recorded`, but History shows it only once the relay's index has read the withdrawal (a minute or so). */
  pending?: boolean;
}

/** How a failed `POST /vaults/:vault/exits` reads (see `ExitRecordState`). */
export function exitRecordFailure(e: unknown): ExitRecord {
  if (e instanceof SessionLockedError) return { state: "locked", message: e.message };
  if (e instanceof RelayError) {
    if (e.status === 404) return { state: "unsupported" };
    if (e.status === 401) return { state: "locked", message: "Your private session ended." };
    // The relay's RPC can be a ledger behind the wallet: "not found yet" is worth asking again.
    const raw = (e.body as { code?: unknown } | undefined)?.code;
    const code = typeof raw === "string" ? raw : undefined;
    if (code === "withdraw_not_found" || code === "sale_not_found") return { state: "failed", message: e.message, code };
    if (e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 429) return code ? { state: "rejected", message: e.message, code } : { state: "rejected", message: e.message };
    return code ? { state: "failed", message: e.message, code } : { state: "failed", message: e.message };
  }
  return { state: "failed", message: e instanceof Error ? e.message : String(e) };
}

/**
 * Why the relay did not record a sale, in words (never its raw text, which stays in `message`). The
 * sale itself is done either way; this says how History lists the trade.
 */
export function exitRefusalText(record: Pick<ExitRecord, "code">, symbol: string, copied: boolean): string {
  switch (record.code) {
    case "no_open_position":
      return copied
        ? `Sigmax found no open copied trade in ${symbol} for this vault to link the sale to, so History lists it as withdrawn.`
        : `This ${symbol} was not bought by a copied trade, so History does not list the sale.`;
    case "sale_too_late":
      return `The sale came more than an hour after the withdrawal, so it can't be linked to the trade. History lists the ${symbol} as withdrawn.`;
    case "already_recorded":
      return "These transactions are already recorded with another exit.";
    case "not_owner":
      return "Only the vault's owner can record its exits, and this wallet no longer owns it.";
    case "sold_more_than_withdrawn":
      return `The sale sold more ${symbol} than the withdrawal took out, so it can't be linked to the trade. History lists it as withdrawn.`;
    default:
      return copied
        ? `Sigmax could not link the sale to the trade, so History lists the ${symbol} as withdrawn.`
        : `This ${symbol} was not bought by a copied trade, so History does not list the sale.`;
  }
}

/** Post the exit with the owner's session; never throws. */
export async function recordExit(vault: string, exit: { withdrawTx: string; saleTx: string }, session: OwnerSession, opts: { prompt?: boolean } = {}): Promise<ExitRecord> {
  try {
    const answer = await session.run((token) => relay.postVaultExit(vault, exit, token), opts);
    // `pending`: the relay checked both transactions, but its index has not read the withdrawal yet.
    return answer?.pending === true ? { state: "recorded", pending: true } : { state: "recorded" };
  } catch (e) {
    return exitRecordFailure(e);
  }
}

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

// -- exit now -----------------------------------------------------------------------------------
//
// The deployed vault cannot swap for its owner (only enclave-signed swaps pass its `__check_auth`),
// so "Exit now" is two signatures from the owner's wallet: withdraw the asset's whole holding from
// the vault, then sell exactly that amount for the funding asset through the same allowlisted pool
// the vault trades on, with a minimum output from the Reflector price less a slippage the owner
// sees. A spot swap between two whitelisted tokens, nothing else (hard rule 1).

/** Slippage choices the owner picks from (basis points, on top of the pool's fee), up to 5%. */
export const EXIT_SLIPPAGE_BPS = [50, 100, 200, 300, 500] as const;
/** The choice shown before the pool's quote is known: 1% on top of the pool's fee. */
export const DEFAULT_EXIT_SLIPPAGE_BPS = 100;

// -- pool quotes (stable API: the studio imports these for "If closed now") -----------------------

/**
 * POOL QUOTE HELPER. Keep these signatures stable: `routes/studio.tsx` / `components/studio/**`
 * import them.
 *
 * - `sellRoute(asset, funding, venues?)`: the first allowlisted pool that holds both tokens, with
 *   their indices (`ExitRoute`). `venues` defaults to the deployment's (`deployment.venues`), so a
 *   caller without a vault policy (the studio) can use it. Null when no pool holds both.
 * - `fetchSaleQuote(route, asset, funding, amountIn)`: the pool's own `estimate_swap` for selling
 *   `amountIn` base units of `asset`: base units of `funding` it would pay out, NET of the pool's
 *   fee (what a sale of that size receives right now, before price moves). The pool's live token
 *   order is checked first; resolves null when it does not match `route` (never quote a wrong
 *   pair) or `amountIn` is not positive. Throws when the chain cannot be read.
 * - `usePoolSaleQuote({ asset, funding, amount, route?, enabled?, refetchMs? })`: the same as a
 *   TanStack query under `["chain", "pool", ...]` (a `chain` prefix invalidation reaches it).
 *   `data`: bigint, or null (no pool, token order mismatch, nothing to sell). `route` defaults to
 *   `sellRoute(asset, funding)`; pass a vault's own `exitRoute(...)` to quote its policy's pool.
 * - `quoteGapBps(quote, fair)`: how far `quote` is under `fair` (for example the Reflector value
 *   from `fairValue`), in basis points, rounded up; negative when the pool pays more. Null when
 *   `fair` is not positive.
 * - `fairValue(...)`: `amountIn` at the Reflector prices, in base units of the funding asset
 *   (`exitMinOut` with no cuts).
 */
export function sellRoute(asset: string, funding: string, venues: readonly { pool: string; tokens: readonly string[] }[] = deployment.venues): ExitRoute | null {
  return exitRoute(venues, asset, funding);
}

/** See "POOL QUOTE HELPER" above. */
export async function fetchSaleQuote(route: ExitRoute, asset: string, funding: string, amountIn: bigint): Promise<bigint | null> {
  if (amountIn <= 0n) return null;
  const state = await chain.poolState(route.pool);
  if (state.tokens[route.inIdx] !== asset || state.tokens[route.outIdx] !== funding) return null;
  return chain.estimateSwap(route.pool, route.inIdx, route.outIdx, amountIn);
}

/** Query key of a sale quote (under the pool's chain key). */
export const saleQuoteKey = (route: ExitRoute | null, amountIn: bigint) =>
  ["chain", "pool", route?.pool ?? "", "quote", route?.inIdx ?? -1, route?.outIdx ?? -1, amountIn.toString()] as const;

/** See "POOL QUOTE HELPER" above. */
export function usePoolSaleQuote(o: { asset: string; funding: string; amount: bigint | null | undefined; route?: ExitRoute | null; enabled?: boolean; refetchMs?: number | false }) {
  const route = o.route === undefined ? sellRoute(o.asset, o.funding) : o.route;
  const amount = o.amount ?? 0n;
  return useQuery({
    queryKey: saleQuoteKey(route, amount),
    queryFn: () => (route ? fetchSaleQuote(route, o.asset, o.funding, amount) : Promise.resolve(null)),
    enabled: (o.enabled ?? true) && !!route && amount > 0n,
    staleTime: 15 * SECOND,
    refetchInterval: o.refetchMs ?? false,
  });
}

/** See "POOL QUOTE HELPER" above. */
export function fairValue(o: { amountIn: bigint; priceIn: bigint; priceOut: bigint; decimalsIn: number; decimalsOut: number }): bigint {
  return exitMinOut({ ...o, slippageBps: 0, feeBps: 0 });
}

/** See "POOL QUOTE HELPER" above. */
export function quoteGapBps(quote: bigint, fair: bigint): number | null {
  if (fair <= 0n) return null;
  const diff = (fair - quote) * 10_000n;
  // Round away from zero toward "worse": a gap of 2.01% reads as 2.01%, never 2.00%.
  const bps = diff >= 0n ? (diff + fair - 1n) / fair : diff / fair;
  return Number(bps);
}

/**
 * The exit dialog's slippage choice from the pool's live quote (round 4, decision 1): the smallest
 * option whose minimum (`exitMinOut` at that option) the quote meets, so the sale the owner signs
 * is one the pool pays right now. `bps` null: no option up to the largest clears (the pool pays
 * too far under the Reflector price), so selling now would fail. `gapBps`: how far the quote is
 * under the Reflector value, fee included (what the dialog explains).
 */
export function pickExitSlippage(o: {
  quote: bigint;
  amountIn: bigint;
  priceIn: bigint;
  priceOut: bigint;
  decimalsIn: number;
  decimalsOut: number;
  feeBps: number;
  options?: readonly number[];
}): { bps: number | null; gapBps: number | null } {
  const options = [...(o.options ?? EXIT_SLIPPAGE_BPS)].sort((a, b) => a - b);
  const gapBps = quoteGapBps(o.quote, fairValue(o));
  for (const bps of options) {
    const min = exitMinOut({ ...o, slippageBps: bps });
    if (min > 0n && o.quote >= min) return { bps, gapBps };
  }
  return { bps: null, gapBps };
}

/** Where the sell goes: an allowlisted pool holding both tokens, and their indices in it. */
export interface ExitRoute {
  pool: string;
  /** Index of the asset sold in the pool's token list. */
  inIdx: number;
  /** Index of the funding asset. */
  outIdx: number;
  /** The pool's fee in basis points, from the deployment; null when not listed there. */
  feeBps: number | null;
}

/**
 * The vault's own allowlisted pool for selling `asset` into `funding` (the first venue of its
 * policy that holds both), with the token indices the pool uses. Null when no venue holds both:
 * then only the withdrawal is offered.
 */
export function exitRoute(venues: readonly { pool: string; tokens: readonly string[] }[], asset: string, funding: string): ExitRoute | null {
  for (const v of venues) {
    const inIdx = v.tokens.indexOf(asset);
    const outIdx = v.tokens.indexOf(funding);
    if (inIdx < 0 || outIdx < 0 || inIdx === outIdx) continue;
    const listed = deployment.venues.find((d) => d.pool === v.pool);
    return { pool: v.pool, inIdx, outIdx, feeBps: listed?.feeBps ?? null };
  }
  return null;
}

/**
 * The least the sale may return: what `amountIn` is worth at the Reflector prices (`priceIn` for
 * the asset sold, `priceOut` for the funding asset, both in the oracle's decimals, which cancel
 * out), less `feeBps` (the pool's fee) and `slippageBps`. Base units of the funding asset, cut
 * toward zero. 0 when a price is missing or the cuts reach 100%.
 */
export function exitMinOut(o: { amountIn: bigint; priceIn: bigint; priceOut: bigint; decimalsIn: number; decimalsOut: number; slippageBps: number; feeBps: number }): bigint {
  const cut = o.slippageBps + o.feeBps;
  if (o.amountIn <= 0n || o.priceIn <= 0n || o.priceOut <= 0n || cut >= 10_000 || cut < 0) return 0n;
  const fair = (o.amountIn * o.priceIn * 10n ** BigInt(o.decimalsOut)) / (o.priceOut * 10n ** BigInt(o.decimalsIn));
  return (fair * BigInt(10_000 - cut)) / 10_000n;
}

/** One contract call the owner signs: `contract.method(args)`. */
export interface ExitCall {
  contract: string;
  method: string;
  args: xdr.ScVal[];
}

/** Step 1: `vault.withdraw(token, amount, to)`, owner-authorized. */
export function withdrawCall(vault: string, token: string, amount: bigint, to: string): ExitCall {
  return { contract: vault, method: "withdraw", args: [new Address(token).toScVal(), nativeToScVal(amount, { type: "i128" }), new Address(to).toScVal()] };
}

/**
 * Step 2: `pool.swap(account, in_idx, out_idx, amount_in: u128, min_out: u128)` from the owner's
 * own wallet, the call the vault itself makes (`client/src/swap.ts`); the pool pulls `amountIn` of
 * the asset from the account and pays at least `minOut` of the funding asset, or fails.
 */
export function sellCall(account: string, route: ExitRoute, tokenIn: string, tokenOut: string, amountIn: bigint, minOut: bigint): ExitCall {
  return { contract: route.pool, method: "swap", args: swapArgs(account, { pool: route.pool, tokenIn, tokenOut, inIdx: route.inIdx, outIdx: route.outIdx, amountIn, minOut }) };
}

/** Step 3 (optional): `vault.pause()`. */
export const pauseCall = (vault: string): ExitCall => ({ contract: vault, method: "pause", args: [] });

// -- exits kept in this browser (round 4, decision 2) ---------------------------------------------
//
// An Exit now is two transactions, and its record at the relay is a third request. Each step that
// lands is written to localStorage at once, so a reload, a closed tab or a relay that is down
// loses nothing:
// - the withdrawal confirmed, no sale yet: the vault page offers "Sell XLM from your wallet";
// - the sale confirmed: the pair is posted to the relay, and posted again on the owner's next
//   unlocked visit, until the relay records it (201/200) or refuses it for good (422/409/403/404).

/** One Exit now this browser has not finished telling the relay about, or whose sale did not happen yet. */
export interface PendingExit {
  vault: string;
  /** The vault's owner when the exit ran: only that wallet is offered the entry. */
  owner: string;
  /** Token contract of the asset withdrawn. */
  asset: string;
  symbol: string;
  decimals: number;
  /** Base units the withdrawal took out (the most a later sale may sell). */
  amount: string;
  withdrawTx: string;
  /** Null until the sale from the wallet is confirmed. */
  saleTx: string | null;
  /** The asset was a copied trade's (the relay can record its sale). */
  copied: boolean;
  /** When the withdrawal confirmed, ms since the epoch. */
  at: number;
}

/** The storage this store reads (localStorage in the app; a stub in tests). */
export type KeyValueStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const PENDING_EXITS_KEY = "sigmax.exits.pending";
/** How long an entry is kept: past this, a sale is no longer linked and the RPC forgets old transactions. */
export const PENDING_EXIT_TTL_MS = 7 * DAY_SECS * SECOND;
/** The relay links a sale to its withdrawal only within this time (`agent/src/exits.ts`, `sale_too_late`). */
export const SALE_LINK_WINDOW_MS = 3_600 * SECOND;

const HASH = /^[0-9a-f]{64}$/;

function isPendingExit(v: unknown): v is PendingExit {
  if (!v || typeof v !== "object") return false;
  const o = v as Record<string, unknown>;
  return (
    typeof o.vault === "string" &&
    typeof o.owner === "string" &&
    typeof o.asset === "string" &&
    typeof o.symbol === "string" &&
    typeof o.decimals === "number" &&
    typeof o.amount === "string" &&
    /^\d+$/.test(o.amount) &&
    typeof o.withdrawTx === "string" &&
    HASH.test(o.withdrawTx) &&
    (o.saleTx === null || (typeof o.saleTx === "string" && HASH.test(o.saleTx))) &&
    typeof o.copied === "boolean" &&
    typeof o.at === "number"
  );
}

const browserStore = (): KeyValueStore | null => {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
};

/** Every kept exit that is readable and younger than the TTL; anything else is dropped on read. */
export function readPendingExits(store: KeyValueStore | null = browserStore(), now = Date.now()): PendingExit[] {
  if (!store) return [];
  try {
    const v = JSON.parse(store.getItem(PENDING_EXITS_KEY) ?? "[]") as unknown;
    return Array.isArray(v) ? v.filter(isPendingExit).filter((e) => now - e.at < PENDING_EXIT_TTL_MS) : [];
  } catch {
    return [];
  }
}

const exitListeners = new Set<() => void>();
const notifyExits = () => {
  for (const l of exitListeners) l();
};

function writePendingExits(list: PendingExit[], store: KeyValueStore | null) {
  if (!store) return;
  try {
    if (list.length) store.setItem(PENDING_EXITS_KEY, JSON.stringify(list));
    else store.removeItem(PENDING_EXITS_KEY);
  } catch {
    // Storage full or blocked: the exit itself is done; only the reminder is lost.
  }
  notifyExits();
}

/** Keep (or update, by withdrawal) an exit. A known sale is never forgotten by a later write without one. */
export function savePendingExit(e: PendingExit, store: KeyValueStore | null = browserStore(), now = Date.now()): void {
  const list = readPendingExits(store, now);
  const i = list.findIndex((x) => x.withdrawTx === e.withdrawTx);
  if (i >= 0) list[i] = { ...list[i]!, ...e, saleTx: e.saleTx ?? list[i]!.saleTx };
  else list.push(e);
  writePendingExits(list, store);
}

/** Set the sale of a kept exit (no-op when the withdrawal is not kept). */
export function setPendingExitSale(withdrawTx: string, saleTx: string, store: KeyValueStore | null = browserStore(), now = Date.now()): void {
  const list = readPendingExits(store, now);
  const i = list.findIndex((x) => x.withdrawTx === withdrawTx);
  if (i < 0) return;
  list[i] = { ...list[i]!, saleTx };
  writePendingExits(list, store);
}

/** Forget an exit (recorded, refused for good, or the owner keeps the asset). */
export function removePendingExit(withdrawTx: string, store: KeyValueStore | null = browserStore(), now = Date.now()): void {
  const list = readPendingExits(store, now);
  const next = list.filter((x) => x.withdrawTx !== withdrawTx);
  if (next.length !== list.length) writePendingExits(next, store);
}

/** A kept exit's next step, for the vault page: sell the withdrawn asset, or record the sale. */
export const pendingExitStage = (e: PendingExit): "sell" | "record" => (e.saleTx ? "record" : "sell");

/** True when the relay's answer settles the record for good: recorded, or refused in a way a retry cannot change. */
export const exitRecordFinal = (r: ExitRecord): boolean => r.state === "recorded" || r.state === "rejected" || r.state === "unsupported";

/** The kept exits of `vault` for `owner` (none for anyone else), oldest first; re-renders on every change in this tab or another. */
export function usePendingExits(vault: string, owner: string | null): PendingExit[] {
  const raw = useSyncExternalStore(subscribePendingExits, pendingExitsSnapshot, () => "[]");
  return useMemo(() => {
    if (!owner) return [];
    return (JSON.parse(raw) as PendingExit[]).filter((e) => e.vault === vault && e.owner === owner).sort((a, b) => a.at - b.at);
  }, [raw, vault, owner]);
}

function subscribePendingExits(cb: () => void) {
  exitListeners.add(cb);
  const onStorage = (e: StorageEvent) => e.key === PENDING_EXITS_KEY && cb();
  window.addEventListener("storage", onStorage);
  return () => {
    exitListeners.delete(cb);
    window.removeEventListener("storage", onStorage);
  };
}

/** A string snapshot, so React compares by value. */
const pendingExitsSnapshot = () => JSON.stringify(readPendingExits());
