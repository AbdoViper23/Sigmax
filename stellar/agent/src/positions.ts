/**
 * Positions: the copied trades grouped into what a person calls "a trade", from the indexed swaps,
 * deposits and withdrawals (no other chain data), valued with the snapshot's balances and the
 * Reflector prices it read.
 *
 * Vault position: one vault, one asset (any token but the vault's funding asset).
 * - It opens with a buy of the asset (a swap whose output is the asset) while the vault has no open
 *   position in it. A holding the vault already had then (deposited by the owner) is counted in
 *   the position's `deposited`.
 * - Each further buy is another entry; each sell (a swap whose input is the asset) is an exit.
 * - It closes when a sell leaves the vault's holding at dust or below (`closedBy: "signal"`), or when
 *   the owner's `withdraw` does (`closedBy: "withdrawal"`; no realized result, as the asset left
 *   the vault unsold), or when that withdrawal is one the owner reported with the sale of the asset
 *   from the wallet (`closedBy: "owner_exit"`, see `exits.ts`): the sale is the position's last exit,
 *   `via: "wallet"`, and the result is realized with it. A reported withdrawal that leaves more
 *   than dust adds its wallet exit and the position stays open.
 * - A sell while no position is open opens one with no entries: the vault sold asset that was
 *   deposited, or that it held before the indexed history (`complete: false`).
 * - Deposits and withdrawals of the asset while open count in `deposited` and `withdrawn`.
 * Closing is decided by events only, never by the snapshot: the snapshot can be minutes behind
 * the indexer, and a stale zero must never turn an open trade into history.
 *
 * Dust rule. After a sell or withdrawal, the remaining holding is dust when it is worth less than
 * `dustUsd` (default $1, 7-decimal USD 10000000: the enclave's default `ENCLAVE_MIN_TRADE_USD`) at
 * that event's own rate: a sell's `usd_value / amount_in`, or for a withdrawal the rate of the
 * latest earlier swap of the asset. The enclave never authorizes a trade below its minimum size,
 * so no close signal could sell such a remainder: the trade is over. A holding of 0 is always dust.
 * When no rate is known yet, dust is at most 0.1% of the position's peak holding. The rule reads
 * only event data, so it gives the same answer on every run.
 *
 * Completeness (`complete`). False when the position may have begun before what is indexed: the
 * first position of an asset in a vault whose life the history does not cover (created before the
 * indexed history, ledgers skipped since, or older events trimmed), or any position where a sell
 * or withdrawal took more than the indexed holding.
 *
 * Numbers. Amounts are base units as integer strings. `spent` and `bought` sum the entries whose
 * funding amount and fill are both known (`priced` is false when one is not), and `sold` and
 * `received` the exits likewise. A buy whose fill is unknown counts `min_amount_out` in the
 * holding (a floor), never in a price. Prices are funding-asset units per whole asset unit,
 * decimal strings with exactly 7 decimals, truncated toward zero. Percentages are decimal
 * strings with exactly 2 decimals, rounded half away from zero.
 *
 * - `avgEntryPrice` = spent / bought; `avgExitPrice` = received / sold (null without a priced exit).
 * - `currentPrice`: Reflector USD price of the asset over that of the funding asset.
 * - `currentValue`: open positions only, `holding` at `currentPrice`, base units of the funding asset.
 * - `resultPct`: closed by a sell, realized `avgExitPrice / avgEntryPrice - 1`, which equals
 *   `received / spent - 1` when the position sold what it bought; open, unrealized
 *   `currentPrice / avgEntryPrice - 1`; null without the prices it needs, or when closed by a
 *   withdrawal. `realizedPct` is the same on the exits of an open position (a partial close).
 * - `holding`: open, the snapshot's balance when the snapshot was read after the position's last
 *   event, else the indexed holding; closed, the dust left.
 *
 * Leader position: one leader, one asset, one funding asset. It opens with the first vault
 * position the leader's signals opened while the leader had none open in the asset, takes in every
 * vault position that opens while it is open, and closes when all of them are closed. Entries and
 * exits are summed per signal (`signalSeq`) across the vaults. Owners' wallet exits are not the
 * leader's: they are left out of its exits, `sold`, `received` and results, and the vaults that
 * left that way are counted in `exitedByOwner` (their entries stay in the leader's entries, as those
 * of vaults that left by withdrawal do). A closed leader position says how it ended (`endedBy`):
 * `signal` when the leader's signals sold in at least one of its vaults (the leader's result is
 * from those sells), `followers` when every vault left on its owner's own, by withdrawal or wallet
 * exit, so the leader's signals realized nothing and the position has no result.
 *
 * Fees. `poolFeeBps` is the fee of the pool the position's swaps went through, from the
 * deployment's venue list (`feeBpsOf`): every entry and exit paid it, so results include it. Null
 * when a pool is not listed there or the swaps went through pools with different fees.
 */

import { createHash } from "node:crypto";

import type { StoredSwap, StoredTransfer } from "./index-store.js";
import type { TokenPrice, VaultEntry } from "./vault-snapshot.js";

/** Decimals of every price served. */
export const PRICE_DECIMALS = 7;
/** Decimals of every percentage served. */
export const PCT_DECIMALS = 2;
/** Default dust: $1, 7-decimal USD, the enclave's default minimum trade. */
export const DEFAULT_DUST_USD = 10_000_000n;
/** Without a known rate, dust is at most this share of the peak holding, in basis points (0.1%). */
const PEAK_DUST_BPS = 10n;

export type PositionState = "open" | "closed";

export interface PositionEntry {
  /** The signal's `seq` for its leader; null when the signal is not in the indexed history. */
  signalSeq: number | null;
  tx: string;
  at: string;
  /** Base units of the funding asset; null when the swap paid with another asset. */
  spent: string | null;
  /** Base units of the asset: the pool's output, or `min_amount_out` when that is unknown (`exact: false`). */
  bought: string;
  /** False when the pool's output is unknown. */
  exact: boolean;
}

export interface PositionExit {
  /** `signal`: the vault sold by a signal. `wallet`: the owner withdrew and sold from the wallet. */
  via: "signal" | "wallet";
  /** Null for a wallet exit, or a signal outside the indexed history. */
  signalSeq: number | null;
  /** The sale: the vault's swap, or the owner's own swap for a wallet exit. */
  tx: string;
  /** Wallet exits only: the withdrawal from the vault that came before the sale. */
  withdrawTx?: string;
  at: string;
  /** Base units of the asset. */
  sold: string;
  /** Base units of the funding asset; null when unknown or the swap was into another asset. */
  received: string | null;
  exact: boolean;
}

/** Fields shared by vault and leader positions. */
export interface PositionFigures {
  id: string;
  leader: string;
  asset: string;
  fundingAsset: string;
  /** Token decimals, from the policies the snapshot read; null when unknown. */
  assetDecimals: number | null;
  fundingDecimals: number | null;
  state: PositionState;
  /** Close time of the first entry's ledger; null when the position began with a sell. */
  openedAt: string | null;
  closedAt?: string;
  complete: boolean;
  /** True when every entry and exit has a known funding amount and fill. */
  priced: boolean;
  spent: string;
  bought: string;
  sold: string;
  received: string;
  avgEntryPrice: string | null;
  avgExitPrice: string | null;
  holding: string | null;
  currentPrice: string | null;
  currentValue: string | null;
  resultPct: string | null;
  /** Open with priced exits: the realized result of what was sold so far. */
  realizedPct?: string | null;
  /** The pool fee every swap of the position paid, basis points; null when unknown (see the file comment). */
  poolFeeBps: number | null;
}

export interface VaultPosition extends PositionFigures {
  vault: string;
  /**
   * Set when closed: by a signal's sell (`signal`), by the owner's withdrawal (`withdrawal`), or by
   * the owner's withdrawal and sale from the wallet (`owner_exit`).
   */
  closedBy?: "signal" | "withdrawal" | "owner_exit";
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
  /** Earliest swap of the signal in this position. */
  at: string;
  vaults: number;
  /** `spent`/`bought` for entries, `sold`/`received` for exits; priced legs only. */
  amountIn: string;
  amountOut: string;
}

export interface LeaderPosition extends PositionFigures {
  /** Vaults that were in the position. */
  vaults: number;
  /** Of them, still open. */
  vaultsOpen: number;
  /** Of them, closed by the owner's withdrawal, the asset kept. */
  exitedByWithdrawal: number;
  /** Of them, closed by the owner's withdrawal and sale from the wallet: not in the leader's results. */
  exitedByOwner: number;
  /**
   * Closed only: `signal` when a signal's sell closed at least one of its vaults, `followers` when
   * every vault left on its owner's own (withdrawn, or sold from the wallet). See the file comment.
   */
  endedBy?: "signal" | "followers";
  /** Per signal, oldest first: `amountIn` is the funding spent, `amountOut` the asset bought. */
  entries: SignalLeg[];
  /** Per signal, oldest first: `amountIn` is the asset sold, `amountOut` the funding received. */
  exits: SignalLeg[];
}

export interface PositionBook {
  /** Every vault position, by vault, oldest first. */
  byVault: Map<string, VaultPosition[]>;
  /** Every leader position, by leader, oldest first. */
  byLeader: Map<string, LeaderPosition[]>;
  /** Ids of the swaps that belong to an open leader position. */
  openSwaps: Set<string>;
  /** Ids of the vault positions that belong to an open leader position (open or not themselves). */
  openMembers: Set<string>;
  /** Withdrawal transaction -> id of the vault position open when it took the asset out. */
  withdrawals: Map<string, string>;
}

/** An owner's verified exit, as the position model reads it (`OwnerExit` in `index-store.ts`). */
export interface WalletExit {
  vault: string;
  asset: string;
  pool: string;
  withdrawTx: string;
  saleTx: string;
  /** The sale's ledger close time, ISO-8601. */
  saleAt: string;
  sold: string;
  received: string;
}

export interface PositionInputs {
  swaps: readonly StoredSwap[];
  transfers: readonly StoredTransfer[];
  /** A signal's seq, or null when it is not indexed. */
  seqOf(signal: string): number | null;
  /** The pool's output of a swap, or null when unknown. */
  fillOf(swap: StoredSwap): string | null;
  snapshot: {
    at: number | null;
    entries: ReadonlyMap<string, VaultEntry>;
    prices: ReadonlyMap<string, TokenPrice>;
    tokens: ReadonlyMap<string, { decimals: number }>;
  };
  /** True when the indexed history covers the vault's whole life. */
  covered(vault: string): boolean;
  dustUsd?: bigint;
  /** Owners' verified exits, matched to the indexed withdrawal of the same transaction. */
  walletExits?: readonly WalletExit[];
  /** A pool's fee in basis points from the deployment, or null when it is not listed. */
  feeBpsOf?(pool: string): number | null;
}

// -- arithmetic ------------------------------------------------------------------------------

/** `num / den` with `places` decimals, truncated toward zero. */
export function fixedDown(num: bigint, den: bigint, places: number): string {
  const neg = num < 0n !== den < 0n && num !== 0n;
  const a = num < 0n ? -num : num;
  const b = den < 0n ? -den : den;
  const q = (a * 10n ** BigInt(places)) / b;
  return format(q, places, neg);
}

/** `num / den` with `places` decimals, rounded half away from zero. */
export function fixedRound(num: bigint, den: bigint, places: number): string {
  const neg = num < 0n !== den < 0n && num !== 0n;
  const a = num < 0n ? -num : num;
  const b = den < 0n ? -den : den;
  const q = (2n * a * 10n ** BigInt(places) + b) / (2n * b);
  return format(q, places, neg);
}

function format(q: bigint, places: number, neg: boolean): string {
  const s = q.toString().padStart(places + 1, "0");
  const out = places === 0 ? s : `${s.slice(0, -places)}.${s.slice(-places)}`;
  return neg && q !== 0n ? `-${out}` : out;
}

/** `(num / den - 1) * 100` as a percentage string. */
const pct = (num: bigint, den: bigint) => fixedRound((num - den) * 100n, den, PCT_DECIMALS);

const shortId = (...parts: string[]) => createHash("sha256").update(parts.join("|")).digest("hex").slice(0, 32);

// -- vault positions -------------------------------------------------------------------------

interface Working {
  pos: VaultPosition;
  /** First and last event id: the position's span in event order. */
  openKey: string;
  closeKey: string | null;
  lastAt: string;
  swapIds: string[];
  peak: bigint;
  spent: bigint;
  bought: bigint;
  sold: bigint;
  received: bigint;
  deposited: bigint;
  withdrawn: bigint;
  /** The leader's signal commitments, for the per-signal legs ("" for a wallet exit). */
  entrySignals: string[];
  exitSignals: string[];
  /** What the owner sold from the wallet and got for it (not in `sold` and `received`). */
  walletSold: bigint;
  walletReceived: bigint;
  /** Pools of the vault's swaps, and of the owner's wallet sales. */
  pools: Set<string>;
  walletPools: Set<string>;
}

type Ev = { kind: "swap"; e: StoredSwap } | { kind: "transfer"; e: StoredTransfer };

/** USD per base unit of a token, as a ratio `usd / amount`. */
type Rate = { usd: bigint; amount: bigint };

/** Build every position from the indexed history. Pure: the same inputs give the same book. */
export function buildPositions(o: PositionInputs): PositionBook {
  const dustUsd = o.dustUsd ?? DEFAULT_DUST_USD;
  const events: Ev[] = [
    ...o.swaps.map((e): Ev => ({ kind: "swap", e })),
    ...o.transfers.map((e): Ev => ({ kind: "transfer", e })),
  ].sort((a, b) => (a.e.id < b.e.id ? -1 : a.e.id > b.e.id ? 1 : 0));

  // The vault's funding asset: its policy's, else the token of its first deposit, else the input
  // of its first swap (a vault starts with a buy paid in its funding asset).
  const firstDeposit = new Map<string, string>();
  for (const t of o.transfers) if (t.kind === "deposit" && !firstDeposit.has(t.vault)) firstDeposit.set(t.vault, t.token);
  const funding = new Map<string, string>();
  const fundingOf = (vault: string, fallback: string): string => {
    let f = funding.get(vault);
    if (f === undefined) {
      f = o.snapshot.entries.get(vault)?.fundingAsset ?? firstDeposit.get(vault) ?? fallback;
      funding.set(vault, f);
    }
    return f;
  };

  const wallet = new Map<string, WalletExit>();
  for (const x of o.walletExits ?? []) wallet.set(x.withdrawTx, x);
  const withdrawals = new Map<string, string>();

  const balance = new Map<string, bigint>();
  const open = new Map<string, Working>();
  /** (vault, asset) pairs that already had a position: only the first can predate the history. */
  const seen = new Set<string>();
  const rates = new Map<string, Rate>();
  const done: Working[] = [];

  const key = (vault: string, asset: string) => `${vault} ${asset}`;
  const decimalsOf = (token: string) => o.snapshot.tokens.get(token)?.decimals ?? o.snapshot.prices.get(token)?.decimals ?? null;

  const start = (vault: string, asset: string, fundingAsset: string, leader: string, id: string, at: string, entry: boolean): Working => {
    const k = key(vault, asset);
    const first = !seen.has(k);
    seen.add(k);
    const w: Working = {
      pos: {
        id: shortId("vault", vault, asset, id),
        vault,
        leader,
        asset,
        fundingAsset,
        assetDecimals: decimalsOf(asset),
        fundingDecimals: decimalsOf(fundingAsset),
        state: "open",
        openedAt: entry ? at : null,
        complete: !first || o.covered(vault),
        priced: true,
        entries: [],
        exits: [],
        deposited: "0",
        withdrawn: "0",
        spent: "0",
        bought: "0",
        sold: "0",
        received: "0",
        avgEntryPrice: null,
        avgExitPrice: null,
        holding: null,
        currentPrice: null,
        currentValue: null,
        resultPct: null,
        poolFeeBps: null,
      },
      openKey: id,
      closeKey: null,
      lastAt: at,
      swapIds: [],
      peak: 0n,
      spent: 0n,
      bought: 0n,
      sold: 0n,
      received: 0n,
      deposited: 0n,
      withdrawn: 0n,
      entrySignals: [],
      exitSignals: [],
      walletSold: 0n,
      walletReceived: 0n,
      pools: new Set(),
      walletPools: new Set(),
    };
    open.set(k, w);
    return w;
  };

  /** True when `remaining` of `asset` is dust at `rate` (USD per base unit), or by the peak rule without one. */
  const isDust = (remaining: bigint, rate: Rate | undefined, peak: bigint): boolean => {
    if (remaining <= 0n) return true;
    if (rate && rate.amount > 0n && rate.usd > 0n) return remaining * rate.usd < dustUsd * rate.amount;
    return remaining * 10_000n <= peak * PEAK_DUST_BPS;
  };

  const close = (w: Working, by: NonNullable<VaultPosition["closedBy"]>, id: string, at: string, remaining: bigint) => {
    w.pos.state = "closed";
    w.pos.closedBy = by;
    w.pos.closedAt = at;
    w.pos.holding = (remaining > 0n ? remaining : 0n).toString();
    w.closeKey = id;
    open.delete(key(w.pos.vault, w.pos.asset));
    done.push(w);
  };

  for (const ev of events) {
    if (ev.kind === "transfer") {
      const t = ev.e;
      const f = fundingOf(t.vault, t.token);
      if (t.token === f) continue;
      const k = key(t.vault, t.token);
      const before = balance.get(k) ?? 0n;
      const amount = BigInt(t.amount);
      const w = open.get(k);
      if (t.kind === "deposit") {
        balance.set(k, before + amount);
        if (w) {
          w.deposited += amount;
          w.peak = maxOf(w.peak, before + amount);
          w.lastAt = t.at;
        }
        continue;
      }
      let after = before - amount;
      if (after < 0n) {
        after = 0n;
        if (w) w.pos.complete = false;
      }
      balance.set(k, after);
      if (!w) continue;
      w.withdrawn += amount;
      w.lastAt = t.at;
      withdrawals.set(t.tx, w.pos.id);
      const x = wallet.get(t.tx);
      const sale = x && x.vault === t.vault && x.asset === t.token ? x : undefined;
      if (sale) {
        w.pos.exits.push({ via: "wallet", signalSeq: null, tx: sale.saleTx, withdrawTx: t.tx, at: sale.saleAt, sold: sale.sold, received: sale.received, exact: true });
        w.exitSignals.push("");
        w.walletSold += BigInt(sale.sold);
        w.walletReceived += BigInt(sale.received);
        w.walletPools.add(sale.pool);
        if (sale.saleAt > w.lastAt) w.lastAt = sale.saleAt;
      }
      if (isDust(after, rates.get(t.token), w.peak)) close(w, sale ? "owner_exit" : "withdrawal", t.id, sale ? sale.saleAt : t.at, after);
      continue;
    }

    const s = ev.e;
    const f = fundingOf(s.vault, s.tokenIn);
    const out = o.fillOf(s);
    const amountIn = BigInt(s.amountIn);
    const usd = BigInt(s.usdValue);
    if (amountIn > 0n && usd > 0n) rates.set(s.tokenIn, { usd, amount: amountIn });
    if (out !== null && BigInt(out) > 0n && usd > 0n) rates.set(s.tokenOut, { usd, amount: BigInt(out) });
    const seq = o.seqOf(s.signal);

    // The sell side: the swap's input, when it is not the funding asset.
    if (s.tokenIn !== f) {
      const k = key(s.vault, s.tokenIn);
      const before = balance.get(k) ?? 0n;
      let w = open.get(k);
      if (!w) {
        w = start(s.vault, s.tokenIn, f, s.leader, s.id, s.at, false);
        // What it sells was deposited by the owner, or held before the indexed history.
        w.deposited = before;
        w.peak = before;
      }
      let after = before - amountIn;
      if (after < 0n) {
        after = 0n;
        w.pos.complete = false;
        w.peak = maxOf(w.peak, amountIn);
      }
      balance.set(k, after);
      const received = s.tokenOut === f && out !== null ? BigInt(out) : null;
      w.pos.exits.push({ via: "signal", signalSeq: seq, tx: s.tx, at: s.at, sold: s.amountIn, received: received === null ? null : received.toString(), exact: out !== null });
      w.exitSignals.push(s.signal);
      w.swapIds.push(s.id);
      w.pools.add(s.pool);
      w.lastAt = s.at;
      if (received === null) w.pos.priced = false;
      else {
        w.sold += amountIn;
        w.received += received;
      }
      if (isDust(after, rates.get(s.tokenIn), w.peak)) close(w, "signal", s.id, s.at, after);
    }

    // The buy side: the swap's output, when it is not the funding asset.
    if (s.tokenOut !== f) {
      const k = key(s.vault, s.tokenOut);
      const before = balance.get(k) ?? 0n;
      const bought = out !== null ? BigInt(out) : BigInt(s.minOut);
      let w = open.get(k);
      if (!w) {
        w = start(s.vault, s.tokenOut, f, s.leader, s.id, s.at, true);
        // A holding the vault already had (the owner deposited it) is part of what a close sells.
        if (before > 0n) w.deposited += before;
      }
      if (w.pos.openedAt === null) w.pos.openedAt = s.at;
      const after = before + bought;
      balance.set(k, after);
      w.peak = maxOf(w.peak, after);
      const spent = s.tokenIn === f ? amountIn : null;
      w.pos.entries.push({ signalSeq: seq, tx: s.tx, at: s.at, spent: spent === null ? null : spent.toString(), bought: bought.toString(), exact: out !== null });
      w.entrySignals.push(s.signal);
      w.swapIds.push(s.id);
      w.pools.add(s.pool);
      w.lastAt = s.at;
      if (spent === null || out === null) w.pos.priced = false;
      else {
        w.spent += spent;
        w.bought += bought;
      }
    }
  }

  // Still open: value them.
  const snapAt = o.snapshot.at;
  for (const w of open.values()) {
    const k = key(w.pos.vault, w.pos.asset);
    const indexed = balance.get(k) ?? 0n;
    const snap = o.snapshot.entries.get(w.pos.vault)?.balances[w.pos.asset];
    const fresh = snap !== undefined && snapAt !== null && snapAt >= Date.parse(w.lastAt);
    w.pos.holding = (fresh ? snap : indexed).toString();
    done.push(w);
  }

  for (const w of done) finish(w, o);

  const byVault = new Map<string, VaultPosition[]>();
  const sorted = done.sort((a, b) => (a.openKey < b.openKey ? -1 : a.openKey > b.openKey ? 1 : 0));
  for (const w of sorted) push(byVault, w.pos.vault, w.pos);

  const { byLeader, openSwaps, openMembers } = leaderPositions(sorted, o);
  return { byVault, byLeader, openSwaps, openMembers, withdrawals };
}

/** The one fee of `pools` in the deployment, or null when one is unlisted, they differ, or there is none. */
function feeOf(pools: Iterable<string>, o: PositionInputs): number | null {
  let fee: number | null = null;
  for (const pool of pools) {
    const f = o.feeBpsOf?.(pool) ?? null;
    if (f === null || (fee !== null && f !== fee)) return null;
    fee = f;
  }
  return fee;
}

/** Fill in the totals, prices and results of a vault position. */
function finish(w: Working, o: PositionInputs): void {
  const p = w.pos;
  // The vault's own figures count the owner's wallet sales: they are how this vault's trade ended.
  const sold = w.sold + w.walletSold;
  const received = w.received + w.walletReceived;
  p.spent = w.spent.toString();
  p.bought = w.bought.toString();
  p.sold = sold.toString();
  p.received = received.toString();
  p.deposited = w.deposited.toString();
  p.withdrawn = w.withdrawn.toString();
  p.poolFeeBps = feeOf([...w.pools, ...w.walletPools], o);
  Object.assign(p, figures(p, o, w.spent, w.bought, sold, received, p.state === "open" && p.holding !== null ? BigInt(p.holding) : null));
  if (p.state === "closed" && p.closedBy === "withdrawal") p.resultPct = null;
}

/** Average prices, current price and value, and results from the totals. */
function figures(
  p: Pick<PositionFigures, "asset" | "fundingAsset" | "assetDecimals" | "fundingDecimals" | "state">,
  o: PositionInputs,
  spent: bigint,
  bought: bigint,
  sold: bigint,
  received: bigint,
  holding: bigint | null,
): Pick<PositionFigures, "avgEntryPrice" | "avgExitPrice" | "currentPrice" | "currentValue" | "resultPct" | "realizedPct"> {
  const ad = p.assetDecimals;
  const fd = p.fundingDecimals;
  const out: ReturnType<typeof figures> = { avgEntryPrice: null, avgExitPrice: null, currentPrice: null, currentValue: null, resultPct: null };
  if (ad === null || fd === null) return out;
  const unitA = 10n ** BigInt(ad);
  const unitF = 10n ** BigInt(fd);
  // Price = funding whole units per asset whole unit = (f / unitF) / (a / unitA).
  const entry = spent > 0n && bought > 0n ? { num: spent * unitA, den: bought * unitF } : null;
  const exit = sold > 0n && received > 0n ? { num: received * unitA, den: sold * unitF } : null;
  if (entry) out.avgEntryPrice = fixedDown(entry.num, entry.den, PRICE_DECIMALS);
  if (exit) out.avgExitPrice = fixedDown(exit.num, exit.den, PRICE_DECIMALS);

  const pa = o.snapshot.prices.get(p.asset);
  const pf = o.snapshot.prices.get(p.fundingAsset);
  const current =
    pa && pf && pf.price > 0n ? { num: pa.price * 10n ** BigInt(pf.oracleDecimals), den: pf.price * 10n ** BigInt(pa.oracleDecimals) } : null;
  if (current) out.currentPrice = fixedDown(current.num, current.den, PRICE_DECIMALS);

  if (p.state === "closed") {
    if (entry && exit) out.resultPct = pct(exit.num * entry.den, exit.den * entry.num);
    return out;
  }
  if (current && holding !== null) out.currentValue = ((holding * current.num * unitF) / (current.den * unitA)).toString();
  if (current && entry) out.resultPct = pct(current.num * entry.den, current.den * entry.num);
  if (exit) out.realizedPct = entry ? pct(exit.num * entry.den, exit.den * entry.num) : null;
  return out;
}

// -- leader positions ------------------------------------------------------------------------

function leaderPositions(
  vaultPositions: Working[],
  o: PositionInputs,
): { byLeader: Map<string, LeaderPosition[]>; openSwaps: Set<string>; openMembers: Set<string> } {
  const groups = new Map<string, Working[]>();
  for (const w of vaultPositions) push(groups, `${w.pos.leader} ${w.pos.asset} ${w.pos.fundingAsset}`, w);

  const byLeader = new Map<string, LeaderPosition[]>();
  const openSwaps = new Set<string>();
  const openMembers = new Set<string>();
  for (const list of groups.values()) {
    // Already in open-key order. A vault position joins the current cluster when it opens before
    // the cluster's last member closed (or while one is still open).
    let cluster: Working[] = [];
    let until: string | null = "";
    const flush = () => {
      if (cluster.length === 0) return;
      const lp = merge(cluster, o);
      push(byLeader, lp.leader, lp);
      if (lp.state === "open") {
        for (const w of cluster) {
          openMembers.add(w.pos.id);
          for (const id of w.swapIds) openSwaps.add(id);
        }
      }
      cluster = [];
    };
    for (const w of list) {
      const joins = cluster.length > 0 && (until === null || w.openKey < until);
      if (!joins) {
        flush();
        until = "";
      }
      cluster.push(w);
      until = until === null || w.closeKey === null ? null : w.closeKey > until ? w.closeKey : until;
    }
    flush();
  }
  for (const list of byLeader.values()) list.sort((a, b) => (a.openedAt ?? "").localeCompare(b.openedAt ?? "") || a.id.localeCompare(b.id));
  return { byLeader, openSwaps, openMembers };
}

function merge(cluster: Working[], o: PositionInputs): LeaderPosition {
  const first = cluster[0]!;
  const p0 = first.pos;
  const state: PositionState = cluster.some((w) => w.pos.state === "open") ? "open" : "closed";
  let spent = 0n;
  let bought = 0n;
  let sold = 0n;
  let received = 0n;
  let holding: bigint | null = null;
  let value: bigint | null = null;
  const entries = new Map<string, { leg: SignalLeg; vaults: Set<string>; inn: bigint; out: bigint }>();
  const exits = new Map<string, { leg: SignalLeg; vaults: Set<string>; inn: bigint; out: bigint }>();
  const add = (
    into: typeof entries,
    signal: string,
    seq: number | null,
    vault: string,
    at: string,
    inn: string | null,
    out: string | null,
    priced: boolean,
  ) => {
    let g = into.get(signal);
    if (!g) into.set(signal, (g = { leg: { signalSeq: seq, at, vaults: 0, amountIn: "0", amountOut: "0" }, vaults: new Set(), inn: 0n, out: 0n }));
    g.vaults.add(vault);
    if (at < g.leg.at) g.leg.at = at;
    if (priced && inn !== null && out !== null) {
      g.inn += BigInt(inn);
      g.out += BigInt(out);
    }
  };
  for (const w of cluster) {
    spent += w.spent;
    bought += w.bought;
    sold += w.sold;
    received += w.received;
    w.pos.entries.forEach((e, i) => add(entries, w.entrySignals[i]!, e.signalSeq, w.pos.vault, e.at, e.spent, e.bought, e.exact));
    // The owner's wallet sales are not the leader's exits.
    w.pos.exits.forEach((e, i) => {
      if (e.via === "signal") add(exits, w.exitSignals[i]!, e.signalSeq, w.pos.vault, e.at, e.sold, e.received, e.exact);
    });
    if (w.pos.state === "open" && w.pos.holding !== null) holding = (holding ?? 0n) + BigInt(w.pos.holding);
    if (w.pos.currentValue !== null) value = (value ?? 0n) + BigInt(w.pos.currentValue);
  }
  const legs = (m: typeof entries) =>
    [...m.values()]
      .map((g) => ({ ...g.leg, vaults: g.vaults.size, amountIn: g.inn.toString(), amountOut: g.out.toString() }))
      .sort((a, b) => a.at.localeCompare(b.at) || (a.signalSeq ?? 0) - (b.signalSeq ?? 0));
  const openedAt = cluster.map((w) => w.pos.openedAt).filter((a): a is string => a !== null).sort()[0] ?? null;
  const closedAt = state === "closed" ? cluster.map((w) => w.pos.closedAt!).sort().at(-1) : undefined;
  const lp: LeaderPosition = {
    id: shortId("leader", p0.leader, p0.asset, p0.fundingAsset, first.openKey),
    leader: p0.leader,
    asset: p0.asset,
    fundingAsset: p0.fundingAsset,
    assetDecimals: p0.assetDecimals,
    fundingDecimals: p0.fundingDecimals,
    state,
    openedAt,
    ...(closedAt ? { closedAt } : {}),
    complete: cluster.every((w) => w.pos.complete),
    priced: cluster.every((w) => w.pos.priced),
    vaults: new Set(cluster.map((w) => w.pos.vault)).size,
    vaultsOpen: cluster.filter((w) => w.pos.state === "open").length,
    exitedByWithdrawal: cluster.filter((w) => w.pos.closedBy === "withdrawal").length,
    exitedByOwner: cluster.filter((w) => w.pos.closedBy === "owner_exit").length,
    entries: legs(entries),
    exits: legs(exits),
    spent: spent.toString(),
    bought: bought.toString(),
    sold: sold.toString(),
    received: received.toString(),
    avgEntryPrice: null,
    avgExitPrice: null,
    holding: state === "open" ? (holding ?? 0n).toString() : "0",
    currentPrice: null,
    currentValue: null,
    resultPct: null,
    poolFeeBps: feeOf(cluster.flatMap((w) => [...w.pools]), o),
  };
  Object.assign(lp, figures(lp, o, spent, bought, sold, received, state === "open" ? holding : null));
  if (state === "open") lp.currentValue = value === null ? null : value.toString();
  else {
    lp.holding = cluster.reduce((n, w) => n + BigInt(w.pos.holding ?? "0"), 0n).toString();
    // No signal's sell closed any of its vaults: every vault left on its owner's own (withdrawn,
    // or sold from the wallet), and the leader's signals realized nothing.
    lp.endedBy = cluster.some((w) => w.pos.closedBy === "signal") ? "signal" : "followers";
    if (lp.endedBy === "followers") lp.resultPct = null;
  }
  return lp;
}

const maxOf = (a: bigint, b: bigint) => (a > b ? a : b);

function push<K, V>(m: Map<K, V[]>, k: K, v: V): void {
  const list = m.get(k);
  if (list) list.push(v);
  else m.set(k, [v]);
}
