/**
 * Positions: copied trades grouped into what a person calls "a trade" (`stellar/agent/src/positions.ts`
 * builds them from indexed swaps). This module holds the wire types of both shapes, the public
 * fetchers and their TanStack Query hooks, and the pure formatters every position view shares:
 * prices, change and result percentages, the result in words, and the "complete" / "since" notes.
 *
 * Routes (relay as built, POSITIONS.md "Relay as built"):
 * - `GET /leaders/:address/positions?state=closed`: public, at most 200: those a signal ended first,
 *   then those that ended when every follower left (`endedBy`), each group newest closed first.
 * - `GET /leaders/:address/positions?state=open`: the leader's own session only
 *   (`Authorization: Bearer <token>`; 401 otherwise), with `holdings`.
 * - `GET /vaults/:vault/positions?state=closed`: public. `?state=open`: the vault owner's session only
 *   (401 otherwise; round 3 decision 1). 404 for a vault outside the factory.
 *
 * Numbers on the wire: amounts are base-unit integer strings; prices are decimal strings with 7
 * decimals, funding-asset units per whole asset unit; percentages are decimal strings with 2
 * decimals. Nothing here rounds a figure up or invents one: a null stays "not known".
 */

import type { AssetConfig } from "@sigmax/stellar-client";
import { useQueries, useQuery } from "@tanstack/react-query";

import { RELAY_URL, symbolFor } from "./deployment";
import { DECIMALS, formatAmount, formatBps, formatPercent, formatPrice, formatToken, plural } from "./format";
import { RelayError } from "./relay";
import type { Session } from "./session";

const SECOND = 1000;

// -- wire types ----------------------------------------------------------------------------------

export type PositionState = "open" | "closed";

/** One buy of a vault position. */
export interface PositionEntry {
  /** The signal's number for its leader; null when the signal is before Sigmax's indexed history. */
  signalSeq: number | null;
  tx: string;
  at: string;
  /** Base units of the funding asset; null when the swap paid with another asset. */
  spent: string | null;
  /** Base units of the asset: the pool's output, or the vault's floor when that is unknown (`exact: false`). */
  bought: string;
  exact: boolean;
}

/** One sell of a vault position. */
export interface PositionExit {
  /** Null for a sale the owner made from their wallet (`via: "wallet"`), or before the indexed history. */
  signalSeq: number | null;
  /** "wallet": the owner withdrew the asset and sold it from their own wallet (Exit now), recorded by the relay. */
  via?: "wallet" | "signal";
  /** The withdrawal that took the asset out of the vault, for a wallet exit (when the relay reports it). */
  withdrawTx?: string;
  tx: string;
  at: string;
  /** Base units of the asset. */
  sold: string;
  /** Base units of the funding asset; null when unknown. */
  received: string | null;
  exact: boolean;
}

/** Figures shared by vault and leader positions. */
export interface PositionFigures {
  id: string;
  leader: string;
  /** Token contract (C...) of the asset traded. */
  asset: string;
  /** Token contract of the funding asset (what was paid and received). */
  fundingAsset: string;
  assetDecimals: number | null;
  fundingDecimals: number | null;
  state: PositionState;
  /** First entry's time; null when the position began with a sell (held before the indexed history). */
  openedAt: string | null;
  closedAt?: string;
  /** False when the position may have begun before what Sigmax has indexed. */
  complete: boolean;
  /** False when some entry or exit has an unknown funding amount or fill. */
  priced: boolean;
  spent: string;
  bought: string;
  sold: string;
  received: string;
  avgEntryPrice: string | null;
  avgExitPrice: string | null;
  holding: string | null;
  currentPrice: string | null;
  /** Open only: `holding` at `currentPrice`, base units of the funding asset. */
  currentValue: string | null;
  /** Closed by a sell: realized. Open: unrealized, at the current price. Null when not known. */
  resultPct: string | null;
  /** Open with priced exits: the realized result of what was sold so far. */
  realizedPct?: string | null;
  /** The pool's fee on each swap, in basis points (from the deployment's pool config); absent on older relays. */
  poolFeeBps?: number | null;
}

/** One vault's position in one asset. */
export interface VaultPosition extends PositionFigures {
  vault: string;
  /**
   * When closed: by a sell on a signal; by the owner's Exit now (withdrawn, then sold from the
   * owner's wallet, recorded by the relay: a realized result); or by the owner's withdrawal with
   * the asset kept (no realized result).
   */
  closedBy?: "signal" | "owner_exit" | "withdrawal";
  entries: PositionEntry[];
  exits: PositionExit[];
  /** Base units of the asset the owner deposited while open (or held when it opened). */
  deposited: string;
  /** Base units of the asset the owner withdrew while open. */
  withdrawn: string;
}

/** A leader position's entries or exits of one signal, summed over the vaults. */
export interface SignalLeg {
  signalSeq: number | null;
  at: string;
  vaults: number;
  /** Entries: funding spent. Exits: asset sold. */
  amountIn: string;
  /** Entries: asset bought. Exits: funding received. */
  amountOut: string;
}

/** One leader's position in one asset, across every follower vault in it. */
export interface LeaderPosition extends PositionFigures {
  vaults: number;
  vaultsOpen: number;
  exitedByWithdrawal: number;
  /** Vaults whose owner exited on their own (Exit now); left out of the leader's realized result. Absent on older relays. */
  exitedByOwner?: number;
  /**
   * Closed only (round 4, decision 5): `signal` when a close signal of the leader ended it (a finished
   * trade of the leader); `followers` when it ended only because every follower left on their own.
   * A `followers` position always has `resultPct: null`, and its totals may include a partial sale
   * on a signal: never compute a result from them. Absent on older relays: `leaderEndedBy` infers it.
   */
  endedBy?: "signal" | "followers";
  entries: SignalLeg[];
  exits: SignalLeg[];
}

export type AnyPosition = VaultPosition | LeaderPosition;

/** Token contract -> follower vaults holding a non-zero balance of it (leader's own session only). */
export type Holdings = Record<string, { vaults: number }>;

export interface LeaderPositions {
  leader: string;
  state: PositionState;
  positions: LeaderPosition[];
  holdings?: Holdings;
}

export interface VaultPositions {
  vault: string;
  state: PositionState;
  positions: VaultPosition[];
}

/** Most positions the relay serves per request; a full page is said as "latest 200". */
export const POSITIONS_LIMIT = 200;

export const isVaultPosition = (p: AnyPosition): p is VaultPosition => "vault" in p && typeof (p as VaultPosition).vault === "string";

// -- fetching ------------------------------------------------------------------------------------

/** Query keys, under the relay's leader and vault prefixes so their invalidations reach them. */
export const posk = {
  leader: (address: string, state: PositionState) => ["relay", "leaders", address, "positions", state] as const,
  vault: (vault: string, state: PositionState) => ["relay", "vaults", vault, "positions", state] as const,
  /** The owner's own read of a vault's open positions (with the session token): never shared with a public read. */
  vaultOwner: (vault: string, state: PositionState) => ["relay", "vaults", vault, "positions", state, "owner"] as const,
};

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object";

/** True when `p` has the fields every view reads. A shape this app cannot read is never shown. */
function looksLikePosition(p: unknown): boolean {
  if (!isObj(p)) return false;
  return (
    typeof p.id === "string" &&
    typeof p.asset === "string" &&
    typeof p.fundingAsset === "string" &&
    (p.state === "open" || p.state === "closed") &&
    Array.isArray(p.entries) &&
    Array.isArray(p.exits) &&
    typeof p.spent === "string" &&
    typeof p.bought === "string"
  );
}

/** The positions when `json` has the relay's shape, otherwise null. */
export function parsePositions<T extends AnyPosition>(json: unknown): T[] | null {
  if (!isObj(json) || !Array.isArray(json.positions)) return null;
  return json.positions.every(looksLikePosition) ? (json.positions as T[]) : null;
}

/**
 * GET a positions route. Resolves null on 404 (no such route, or not a vault of the factory) or an
 * answer this app cannot read; throws `RelayError` otherwise (0: no answer, 401: not the leader's
 * session, 503: still reading the chain).
 */
async function getPositions(path: string, opts: { token?: string | null; signal?: AbortSignal }): Promise<unknown | null> {
  let res: Response;
  try {
    res = await fetch(`${RELAY_URL}${path}`, {
      headers: opts.token ? { authorization: `Bearer ${opts.token}` } : undefined,
      signal: opts.signal,
    });
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") throw e;
    throw new RelayError("The Sigmax relay did not answer. Check your connection, then try again.", 0);
  }
  if (res.status === 404) return null;
  const json: unknown = await res.json().catch(() => null);
  if (!res.ok) throw new RelayError((json as { error?: string } | null)?.error ?? `The relay answered HTTP ${res.status}.`, res.status);
  return json;
}

/**
 * A vault's positions in `state`, newest first; null when the relay does not index the vault.
 * `open` needs the vault owner's session `token` (401 otherwise).
 */
export async function fetchVaultPositions(vault: string, state: PositionState, opts: { token?: string | null; signal?: AbortSignal } = {}): Promise<VaultPosition[] | null> {
  const json = await getPositions(`/vaults/${encodeURIComponent(vault)}/positions?state=${state}`, opts);
  return json === null ? null : parsePositions<VaultPosition>(json);
}

/**
 * A leader's positions in `state` (closed: signal-ended first, then followers-ended, each newest
 * closed first; open: newest first). `open` needs the leader's own session `token`
 * (401 otherwise; the caller signs in again once and retries). `holdings` comes with `open` only.
 */
export async function fetchLeaderPositions(
  address: string,
  state: PositionState,
  opts: { token?: string | null; signal?: AbortSignal } = {},
): Promise<{ positions: LeaderPosition[]; holdings?: Holdings } | null> {
  const json = await getPositions(`/leaders/${encodeURIComponent(address)}/positions?state=${state}`, opts);
  if (json === null) return null;
  const positions = parsePositions<LeaderPosition>(json);
  if (!positions) return null;
  const holdings = isObj(json) && isObj(json.holdings) ? (json.holdings as Holdings) : undefined;
  return holdings ? { positions, holdings } : { positions };
}

/** Only "still reading the chain" is worth asking again soon. */
const retryIndexing = (count: number, e: Error) => e instanceof RelayError && e.status === 503 && count < 3;

/** What an owner-only read needs from `useSession(owner)` (`lib/session.ts`): its status, and `run`, which signs in again once on a 401. */
export type OwnerSessionLike = Pick<Session, "status" | "run">;

/**
 * A vault's positions in `state`. `closed` is public. `open` is the owner's alone: it runs only
 * while the owner's `session` is unlocked (disabled otherwise, so a guest never asks), under its
 * own key. `data` null: the relay does not index this vault.
 */
export const useVaultPositions = (vault: string, state: PositionState, opts: { session?: OwnerSessionLike } = {}) =>
  useQuery({
    queryKey: state === "open" ? posk.vaultOwner(vault, state) : posk.vault(vault, state),
    queryFn: ({ signal }) =>
      state === "open" ? opts.session!.run((token) => fetchVaultPositions(vault, state, { token, signal })) : fetchVaultPositions(vault, state, { signal }),
    enabled: state === "closed" || opts.session?.status === "unlocked",
    staleTime: state === "open" ? 15 * SECOND : 30 * SECOND,
    retry: retryIndexing,
    retryDelay: 5 * SECOND,
  });

/** Each vault's open positions while the owner's `session` is unlocked (disabled otherwise), sharing the vault page's cache. */
export const useVaultsOpenPositions = (vaults: string[], session: OwnerSessionLike) =>
  useQueries({
    queries: vaults.map((v) => ({
      queryKey: posk.vaultOwner(v, "open"),
      queryFn: ({ signal }: { signal: AbortSignal }) => session.run((token) => fetchVaultPositions(v, "open", { token, signal })),
      enabled: session.status === "unlocked",
      staleTime: 15 * SECOND,
      retry: retryIndexing,
      retryDelay: 5 * SECOND,
    })),
  });

/**
 * A leader's positions in `state`. `closed` is public. `open` runs only with the leader's session
 * `token` (disabled without one); the token is not part of the key, so signing in again refetches
 * through `refetch`, not a new cache entry.
 */
export const useLeaderPositions = (address: string, state: PositionState, opts: { token?: string | null; enabled?: boolean } = {}) =>
  useQuery({
    queryKey: posk.leader(address, state),
    queryFn: ({ signal }) => fetchLeaderPositions(address, state, { token: opts.token, signal }),
    enabled: (opts.enabled ?? true) && (state === "closed" || !!opts.token),
    staleTime: state === "open" ? 15 * SECOND : 30 * SECOND,
    retry: retryIndexing,
    retryDelay: 5 * SECOND,
  });

// -- numbers -------------------------------------------------------------------------------------

/** Ticker of the position's asset and of its funding asset. */
export const assetSymbol = (p: Pick<PositionFigures, "asset">) => symbolFor(p.asset);
export const fundingSymbol = (p: Pick<PositionFigures, "fundingAsset">) => symbolFor(p.fundingAsset);

/**
 * A base-unit amount of a token with `decimals` (null: the deployment's 7), by the app's list
 * rules: 2 to 4 decimals, cut, never rounded up.
 */
export function positionAmount(value: string | bigint, decimals: number | null = DECIMALS): string {
  const d = decimals ?? DECIMALS;
  if (d === DECIMALS) return formatToken(value);
  const text = formatAmount(value, { decimals: d, digits: Math.min(4, d), fixed: true });
  const dot = text.indexOf(".");
  if (dot < 0) return text;
  let end = text.length;
  while (end > dot + 3 && text[end - 1] === "0") end--;
  return text.slice(0, end);
}

/** A wire price ("0.1195907") as a number; null when absent or unreadable. */
export function priceNumber(price: string | null | undefined): number | null {
  if (price === null || price === undefined) return null;
  const n = Number(price);
  return Number.isFinite(n) ? n : null;
}

/** A wire price by the app's price rule (4 decimals): "0.1196"; null when not known. */
export function formatPositionPrice(price: string | null | undefined): string | null {
  const n = priceNumber(price);
  return n === null ? null : formatPrice(n, 4);
}

/** "0.1196 USDC per XLM"; null when not known. */
export function priceLine(price: string | null | undefined, p: Pick<PositionFigures, "asset" | "fundingAsset">): string | null {
  const text = formatPositionPrice(price);
  return text === null ? null : `${text} ${fundingSymbol(p)} per ${assetSymbol(p)}`;
}

/** A wire percentage ("-1.99") as a number of percent; null when absent or unreadable. */
export function pctNumber(pct: string | null | undefined): number | null {
  if (pct === null || pct === undefined) return null;
  const n = Number(pct);
  return Number.isFinite(n) ? n : null;
}

/** A wire percentage as signed text: "+1.20%", "-1.99%", "0.00%"; null when not known. */
export function formatChangePct(pct: string | null | undefined): string | null {
  const n = pctNumber(pct);
  return n === null ? null : formatPercent(n / 100, 2);
}

export type PctTone = "gain" | "loss" | "flat";

/** Up, down or flat, for the sign's colour and icon (the sign is always in the text too). */
export function pctTone(pct: string | null | undefined): PctTone | null {
  const n = pctNumber(pct);
  if (n === null) return null;
  return n > 0 ? "gain" : n < 0 ? "loss" : "flat";
}

const PRICE_SCALE = 10n ** 7n;

/** A wire price as an exact 7-decimal integer, or null. */
function scaledPrice(price: string): bigint | null {
  const m = /^(\d+)(?:\.(\d{1,7}))?$/.exec(price.trim());
  if (!m) return null;
  return BigInt(m[1]!) * PRICE_SCALE + BigInt((m[2] ?? "").padEnd(7, "0"));
}

/**
 * What `held` (base units of the asset) is worth at a wire `price`, in base units of the funding
 * asset, cut toward zero. Used to value the vault's on-chain holding, which can be newer than the
 * relay's `holding`. Null when the price is not known.
 */
export function valueAt(held: bigint, price: string | null | undefined, assetDecimals: number | null, fundingDecimals: number | null): bigint | null {
  if (price === null || price === undefined) return null;
  const p = scaledPrice(price);
  if (p === null) return null;
  const ad = BigInt(assetDecimals ?? DECIMALS);
  const fd = BigInt(fundingDecimals ?? DECIMALS);
  return (held * p * 10n ** fd) / (10n ** ad * PRICE_SCALE);
}

// -- words ---------------------------------------------------------------------------------------

/** "Signal 6", or for a signal before the indexed history "An earlier signal". */
export const signalName = (seq: number | null): string => (seq === null ? "An earlier signal" : `Signal ${seq}`);

/** "1 entry", "3 entries". */
export const entriesLabel = (n: number): string => plural(n, "entry", "entries");

export type ResultKind = "realized" | "unrealized" | "withdrawn" | "unknown";

export interface ResultView {
  kind: ResultKind;
  /** The percentage as a wire string, when there is one. */
  pct: string | null;
  /** The cell's text: "+1.20%", "Withdrawn, kept in the wallet", "Not known". */
  text: string;
  /** A short visible line under the figure: "Exited: sold from your wallet". */
  label?: string;
  /** One sentence that explains a missing or partial figure. */
  note?: string;
  tone: PctTone | null;
}

/** What History says for a trade its owner ended with Exit now (withdrawn, then sold from the wallet). */
export const EXITED_LABEL = "Exited: sold from your wallet";
/** What History says for a trade its owner ended by withdrawing the asset and keeping it. */
export const WITHDRAWN_LABEL = "Withdrawn, kept in the wallet";

/** The position's pool fee in words ("1%"), when the relay reports it; null otherwise. */
export function poolFeeText(p: Pick<PositionFigures, "poolFeeBps">): string | null {
  const bps = p.poolFeeBps;
  if (typeof bps !== "number" || !Number.isFinite(bps) || bps < 0) return null;
  return formatBps(bps);
}

/** The pool fee shared by `positions` in words, when every one that reports it agrees; null otherwise. */
export function sharedFeeText(positions: readonly Pick<PositionFigures, "poolFeeBps">[]): string | null {
  const fees = new Set(positions.map(poolFeeText).filter((f): f is string => f !== null));
  return fees.size === 1 ? [...fees][0]! : null;
}

/**
 * The result of a position in words. Closed by a sell: the realized result. Open: the change at
 * the current price, unrealized. Closed by the owner's withdrawal: no result, the asset left the
 * vault unsold. Otherwise "Not known", with the reason.
 */
export function resultOf(p: AnyPosition): ResultView {
  const ownerExit = isVaultPosition(p) && p.state === "closed" && p.closedBy === "owner_exit";
  const ownerLeft = isVaultPosition(p) ? 0 : p.exitedByWithdrawal + (p.exitedByOwner ?? 0);
  const withdrawn = isVaultPosition(p) ? p.closedBy === "withdrawal" : p.state === "closed" && p.vaults > 0 && ownerLeft >= p.vaults;
  if (p.state === "closed" && withdrawn) {
    return {
      kind: "withdrawn",
      pct: null,
      text: isVaultPosition(p) ? WITHDRAWN_LABEL : "Exited by followers",
      note: isVaultPosition(p)
        ? "The owner withdrew the asset before a signal sold it and kept it, so this trade has no result in the vault."
        : "Every follower left this trade on their own before a signal sold it, so it has no result for the leader.",
      tone: null,
    };
  }
  const text = formatChangePct(p.resultPct);
  if (text === null) {
    const why = p.state === "open" ? (p.currentPrice === null ? "The oracle has no current price for it." : "Its entry price is not known.") : "Its entry or exit price is not known.";
    return { kind: "unknown", pct: null, text: "Not known", label: ownerExit ? EXITED_LABEL : undefined, note: why, tone: null };
  }
  const partly = !isVaultPosition(p) && p.state === "closed" && ownerLeft > 0;
  return {
    kind: p.state === "open" ? "unrealized" : "realized",
    pct: p.resultPct,
    text,
    label: ownerExit ? EXITED_LABEL : undefined,
    note: partly ? `Counts the vaults that sold on the leader's signal; ${plural(ownerLeft, "follower")} left on their own and ${ownerLeft === 1 ? "is" : "are"} not counted.` : undefined,
    tone: pctTone(p.resultPct),
  };
}

/**
 * How a closed leader position ended: the relay's `endedBy`, or for an older relay, `followers`
 * when every vault in it left on its own (withdrawn or Exit now) and `signal` otherwise.
 */
export function leaderEndedBy(p: LeaderPosition): "signal" | "followers" {
  if (p.endedBy === "signal" || p.endedBy === "followers") return p.endedBy;
  const left = p.exitedByWithdrawal + (p.exitedByOwner ?? 0);
  return p.vaults > 0 && left >= p.vaults ? "followers" : "signal";
}

/**
 * A leader's closed positions split by how they ended (round 4, decision 5): `bySignal` are the
 * leader's finished trades (counted, listed, with results); `byFollowers` ended only because the
 * followers exited on their own and never count in the leader's record. Open positions are left out.
 */
export function splitFinished<T extends LeaderPosition>(positions: readonly T[]): { bySignal: T[]; byFollowers: T[] } {
  const bySignal: T[] = [];
  const byFollowers: T[] = [];
  for (const p of positions) {
    if (p.state !== "closed") continue;
    (leaderEndedBy(p) === "followers" ? byFollowers : bySignal).push(p);
  }
  return { bySignal, byFollowers };
}

export interface ResultPoint {
  id: string;
  asset: string;
  at: string;
  pct: number;
  total: number;
}

export interface ResultSeries {
  points: ResultPoint[];
  /** Finished trades left out because their result or close time is not known. */
  skipped: number;
  /** The list reached the relay's limit, so older trades may be missing. */
  capped: boolean;
}

/** Finished trades with a known result, oldest first, each with the running sum of results so far. */
export function resultSeries(positions: readonly AnyPosition[], limit = POSITIONS_LIMIT): ResultSeries {
  const rows: { id: string; asset: string; at: string; pct: number }[] = [];
  let skipped = 0;
  for (const p of positions) {
    if (p.state !== "closed") continue;
    if (!isVaultPosition(p) && leaderEndedBy(p) !== "signal") continue;
    const pct = pctNumber(p.resultPct);
    if (pct === null || !p.closedAt) skipped += 1;
    else rows.push({ id: p.id, asset: assetSymbol(p), at: p.closedAt, pct });
  }
  rows.sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  let sum = 0;
  const points = rows.map((r) => {
    sum += r.pct;
    return { ...r, total: Math.round(sum * 100) / 100 };
  });
  return { points, skipped, capped: positions.length >= limit };
}

/** A signed figure with 2 decimals and no unit: "+3.10", "-1.99", "0.00". */
export function formatPoints(n: number): string {
  return new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2, signDisplay: "exceptZero" }).format(n);
}

/** "2 trades ended when followers exited on their own" (`n` > 0). */
export const endedByFollowersLine = (n: number): string => `${plural(n, "trade")} ended when followers exited on their own`;

/** True for a sale the owner made from their own wallet (Exit now), not on a signal. */
export const isWalletExit = (x: Pick<PositionExit, "via">): boolean => x.via === "wallet";

/**
 * Honest caveats for a position, each one sentence, most important first: it may have begun
 * before Sigmax's history, some fills are not known, or the owner moved the asset in or out.
 */
export function positionNotes(p: AnyPosition): string[] {
  const notes: string[] = [];
  if (!p.complete) {
    notes.push(
      p.openedAt === null
        ? "It began before Sigmax's history, so its first entries are missing and its figures cover only what Sigmax has read."
        : "It may have begun before Sigmax's history, so its figures cover only what Sigmax has read.",
    );
  }
  if (!p.priced) notes.push("Some fills are not known, so prices count only the trades whose amounts are known.");
  if (isVaultPosition(p)) {
    const sym = assetSymbol(p);
    if (BigInt(p.deposited || "0") > 0n) notes.push(`Includes ${positionAmount(p.deposited, p.assetDecimals)} ${sym} the owner deposited; prices count only what trades bought.`);
    // An Exit now withdraws the holding before selling it: that withdrawal is the exit, not a note.
    if (BigInt(p.withdrawn || "0") > 0n && p.closedBy !== "owner_exit") notes.push(`The owner withdrew ${positionAmount(p.withdrawn, p.assetDecimals)} ${sym} of it.`);
  }
  return notes;
}

/** When the position opened, for a date line; null when it began before the indexed history. */
export const openedAt = (p: Pick<PositionFigures, "openedAt">): string | null => p.openedAt;

const dayKey = new Intl.DateTimeFormat("en-US", { dateStyle: "medium" });
const timeOnly = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });

/**
 * When a finished trade ran, in the reader's time zone: "Dec 7, 2026, 4:41 → 4:42 AM" on one day
 * (times, since the date would repeat), "Dec 6, 2026 → Dec 7, 2026" across days. Null without both times.
 */
export function tradeSpan(openedAt: string | null | undefined, closedAt: string | null | undefined): { sameDay: boolean; day: string; from: string; to: string } | null {
  if (!openedAt || !closedAt) return null;
  const a = new Date(openedAt);
  const b = new Date(closedAt);
  if (!Number.isFinite(a.getTime()) || !Number.isFinite(b.getTime())) return null;
  const da = dayKey.format(a);
  const db = dayKey.format(b);
  if (da !== db) return { sameDay: false, day: da, from: da, to: db };
  const ta = timeOnly.format(a);
  const tb = timeOnly.format(b);
  // "4:41 AM → 4:42 AM" reads as "4:41 → 4:42 AM" when both share the half of the day.
  const half = (t: string) => t.slice(-2);
  return { sameDay: true, day: da, from: half(ta) === half(tb) ? ta.slice(0, -3) : ta, to: tb };
}

/** "held 3 hours", from open to close (or `now`); null without an open time. */
export function heldFor(p: Pick<PositionFigures, "openedAt" | "closedAt">, now = Date.now()): string | null {
  if (!p.openedAt) return null;
  const end = p.closedAt ? Date.parse(p.closedAt) : now;
  const secs = Math.max(0, Math.round((end - Date.parse(p.openedAt)) / 1000));
  if (!Number.isFinite(secs)) return null;
  if (secs < 60) return plural(secs, "second");
  if (secs < 3600) return plural(Math.floor(secs / 60), "minute");
  if (secs < 86_400) return plural(Math.floor(secs / 3600), "hour");
  return plural(Math.floor(secs / 86_400), "day");
}

/** "3 finished trades", "Latest 200 finished trades" when the relay's page is full, "Finished trades" for none. */
export function finishedHeading(shown: number, limit = POSITIONS_LIMIT): string {
  if (shown === 0) return "Finished trades";
  if (shown >= limit) return `Latest ${shown.toLocaleString("en-US")} finished trades`;
  return plural(shown, "finished trade");
}

// -- open trades on a vault page -----------------------------------------------------------------

/** One card of a vault's "Open trades": a relay position, or a holding no copied trade explains. */
export interface OpenItem {
  asset: string;
  symbol: string;
  decimals: number;
  /** What the vault holds of the asset on-chain now (base units); null when not read. */
  held: bigint | null;
  /** The relay's open position in the asset; null for a holding outside any copied trade. */
  position: VaultPosition | null;
}

/**
 * A vault's open trades for its page: every open position the relay serves (with the on-chain
 * holding beside it, which can be newer), then every other non-funding asset the vault holds on
 * the chain that no open position explains (the owner deposited it, or a trade before the
 * indexed history left it). The funding asset is never a trade.
 */
export function openItems(positions: readonly VaultPosition[] | null | undefined, balances: Record<string, bigint> | null, assets: readonly AssetConfig[], funding: string | undefined): OpenItem[] {
  const open = (positions ?? []).filter((p) => p.state === "open");
  const items: OpenItem[] = open.map((p) => {
    const a = assets.find((x) => x.token === p.asset);
    return {
      asset: p.asset,
      symbol: a?.symbol ?? symbolFor(p.asset),
      decimals: p.assetDecimals ?? a?.decimals ?? DECIMALS,
      held: balances ? (balances[p.asset] ?? 0n) : null,
      position: p,
    };
  });
  // Without a known funding asset (a vault whose policy did not decode) no holding is offered as a trade.
  if (balances && funding) {
    for (const a of assets) {
      if (a.token === funding || items.some((i) => i.asset === a.token)) continue;
      const held = balances[a.token] ?? 0n;
      if (held > 0n) items.push({ asset: a.token, symbol: a.symbol, decimals: a.decimals, held, position: null });
    }
  }
  return items;
}

/** The assets of a vault's open trades, by ticker ("XLM"). */
export const symbolsOfOpen = (positions: readonly VaultPosition[] | null | undefined): string[] => [...new Set((positions ?? []).filter((p) => p.state === "open").map(assetSymbol))];

/** How many open trades a vault is in (relay positions only: a plain holding is not a trade). */
export const openTradeCount = (positions: readonly VaultPosition[] | null | undefined): number => (positions ?? []).filter((p) => p.state === "open").length;
