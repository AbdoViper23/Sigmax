/**
 * The relay's read-only data API: leaders, their signals and copied trades, and vaults by owner,
 * computed from the indexer's event history and vault snapshot. Nothing here touches the RPC: a
 * request is answered from memory.
 *
 *   GET /leaders                  every leader Sigmax lists (`isListed`: the approved leaders of
 *                                 `leaders.ts`), with its stats
 *   GET /leaders/:address         one leader's stats, recent signals and recent copied trades of
 *                                 finished positions, its domain identity as last checked (see
 *                                 `identity.ts`) and whether Sigmax lists it (`listed`); with that
 *                                 leader's session, also `holdings` and the trades of its open
 *                                 positions. A leader not listed is still served here, as are its
 *                                 positions and its followers' vaults: they keep working
 *   GET /leaders/:address/positions?state=closed
 *                                 the leader's finished positions (`positions.ts`), at most 200;
 *                                 public. Each says how it ended (`endedBy`): those a signal ended
 *                                 come first, then those that ended when every follower exited on
 *                                 its own, each group newest closed first
 *   GET /leaders/:address/positions?state=open
 *                                 the leader's open positions, newest first, at most 200, and
 *                                 `holdings`; only with that leader's session token (`session.ts`),
 *                                 401 otherwise. `state` defaults to `closed`, never to both
 *   GET /vaults?owner=G...        factory vaults the account owns now, with their net deposited in USD
 *   GET /vaults/:vault/activity   one vault's copied trades. Anyone but the vault's owner gets only
 *                                 the swaps of finished trades: a swap of a leader position still
 *                                 open (in this vault or any other) is left out
 *   GET /vaults/:vault/summary    one vault's deposits, withdrawals and net deposited; public
 *   GET /vaults/:vault/outcomes   one vault's outcome of each signal this relay ran: copied, skipped
 *                                 or failed, with a fixed reason code (`outcomes.ts`); only with the
 *                                 vault owner's session token, 401 otherwise
 *   GET /vaults/:vault/positions?state=closed
 *                                 one vault's finished positions (`positions.ts`), newest closed
 *                                 first, at most 200 (the default `state`). Anyone but the owner gets
 *                                 those of finished leader positions only
 *   GET /vaults/:vault/positions?state=open
 *                                 one vault's open positions, newest opened first, at most 200; only
 *                                 with the vault owner's session token, 401 otherwise
 *   GET /index/status             how far the indexer has read (always served)
 *
 * Who is asking. A session token (`session.ts`) names an address; each route checks the role
 * itself: a leader's own routes compare it with the leader's address, a vault's owner-only routes
 * with the vault's owner now (`isOwner`: read from the chain, `owners.ts`, falling back to the
 * snapshot), so a handover moves the rights with the vault. Open trades are never served to
 * anyone else, at the leader level or the vault level: the public job routes name no vault
 * (`outcomes.ts`), and a vault's public routes leave out every trade of a leader position still
 * open.
 *
 * Until the indexer has read up to the chain's tip once and the snapshot has been read once, every
 * route but `/index/status` answers 503, so partial counts are never served as fact.
 *
 * Definitions (every number comes from the chain):
 * - a leader is an address that committed a signal (`SignalCommitted`) or that a factory vault's
 *   current policy follows;
 * - `signals`: the Signal Registry's `leader_count` (as of the last snapshot), or the indexed
 *   `SignalCommitted` events when that is higher or could not be read;
 * - `followers`: factory vaults whose current policy follows the leader;
 * - `delegatedUsd`: those vaults' balances at the Reflector price, 7-decimal USD as an integer
 *   string (divide by 10^7), as of the last snapshot;
 * - `copiedTrades`: `SwapAuthorized` events of factory vaults that name the leader, all of them,
 *   open positions' included (a count says nothing of what is held);
 * - `finishedTrades`: the leader's closed positions a signal ended (`endedBy: "signal"`), the
 *   leader's finished trades; `endedByFollowers`: its closed positions that ended only because every
 *   vault in them left on its owner's own (`endedBy: "followers"`), never in the leader's results.
 *   Both count every closed position, not only the 200 a positions answer lists;
 * - `recentTrades`: the newest of those swaps that belong to finished leader positions only. A swap
 *   of a leader position still open (in any of its vaults) is never listed publicly: copied swaps
 *   are public on-chain, but Sigmax does not surface a leader's open positions to anyone else;
 * - deposits and withdrawals: the vault's `Deposited` and `Withdrawn` events, published by its
 *   `deposit` and `withdraw` calls only. A plain token transfer to the vault address (not through
 *   `deposit`) publishes no vault event and is not counted, though it shows in the balances;
 * - `netDeposited`: per token, deposited minus withdrawn in base units over the indexed history.
 *   It is negative when more was withdrawn than deposited (gains taken out, or funds that came in
 *   by plain transfer);
 * - `netDepositedUsd`: `netDeposited` at the latest Reflector price of each token (not the price at
 *   the time of each deposit), 7-decimal USD as an integer string, possibly negative; null when a
 *   token with a non-zero net has no price;
 * - `historyComplete`: true when the indexed deposits and withdrawals cover the vault's whole life:
 *   its `VaultCreated` event is indexed at or after `transfersFrom` and no ledger after it was
 *   skipped. Otherwise the figures count only what happened since `since`;
 * - `signalsTotal`: the same number as `signals` (the registry's count, or the indexed signals when
 *   higher), so it is never below `recentSignals.length`; signals before the indexed history count
 *   in it but cannot be listed;
 * - `holdings`: per token (contract id), how many factory vaults that follow the leader now held a
 *   non-zero balance of it at the last snapshot. Every token any of those vaults' policies lists is
 *   a key, with 0 when none holds it; a token no follower lists is absent (read it as 0). It shows
 *   what the leader holds, so it is served only to the leader itself (its session token);
 * - outcomes and `reasons`: kept only for signals this relay ran itself, from the time it began
 *   keeping them; a signal run elsewhere or before then has none. They are codes, never the relay's
 *   or the enclave's text, and carry nothing of the sealed signal: while no vault has copied a
 *   signal (no swap of it is indexed and no kept outcome is `copied`), `no_balance` and
 *   `unsupported` are served as `other` (`maskCode` in `outcomes.ts`).
 */

import { StrKey } from "@stellar/stellar-sdk";

import type { IdentityVerifier } from "./identity.js";
import type { OwnerLookup } from "./owners.js";
import { buildPositions, DEFAULT_DUST_USD, type LeaderPosition, type PositionBook, type VaultPosition } from "./positions.js";
import type { IndexStore, StoredOutcome, StoredSwap } from "./index-store.js";
import type { Indexer } from "./indexer.js";
import { maskCode, outcomeOf, type OutcomeStatus, type ReasonCode } from "./outcomes.js";
import type { Relay } from "./relay.js";
import type { VaultSnapshot } from "./vault-snapshot.js";

export interface LeaderSummary {
  address: string;
  signals: number;
  /** Close time (ISO-8601) of the ledger of the leader's latest indexed signal; null if none is indexed. */
  lastSignalAt: string | null;
  followers: number;
  /** 7-decimal USD, integer string. */
  delegatedUsd: string;
  copiedTrades: number;
}

export interface SignalSummary {
  commitment: string;
  seq: number;
  committedAt: string;
  ledger: number;
  tx: string;
  /**
   * Per-vault outcome. `source: "relay"`: this relay ran the signal and counted every vault.
   * `source: "chain"`: only swaps seen on-chain are known; `skipped` and `failed` are null.
   */
  vaults: { submitted: number; skipped: number | null; failed: number | null; source: "relay" | "chain" };
  /**
   * Vaults that were not copied (skipped or failed), by reason code; a code no vault had is absent,
   * so `{}` means every vault was copied. Absent when this relay kept no per-vault outcomes of the
   * signal (it ran elsewhere, or before outcomes were kept).
   */
  reasons?: Partial<Record<ReasonCode, number>>;
}

export interface Trade {
  vault: string;
  signal: string;
  /** The signal's `seq` for its leader; null when the signal is not in the indexed history. */
  signalSeq: number | null;
  leader: string;
  pool: string;
  tokenIn: string;
  tokenOut: string;
  amountIn: string;
  /** Pool output in base units of `tokenOut`; null when unknown (see `minOut`). */
  amountOut: string | null;
  minOut: string;
  /** 7-decimal USD value of `amountIn` the vault computed. */
  usdValue: string;
  tx: string;
  ledger: number;
  at: string;
}

export interface LeaderDetail extends LeaderSummary {
  /**
   * The account's `home_domain` as last checked (see `identity.ts`); null before the first check
   * completes or when it has none. The first request starts the check in the background.
   */
  homeDomain: string | null;
  /** True when that domain's stellar.toml lists the address in `ACCOUNTS`. False until checked. */
  verified: boolean;
  /** Whether `GET /leaders` lists the leader; absent when the relay keeps no list (every leader is). */
  listed?: boolean;
  /** Every signal of the leader: the same as `signals`. `recentSignals` lists the newest of them. */
  signalsTotal: number;
  /** Closed leader positions a signal ended (see the file comment). */
  finishedTrades: number;
  /** Closed leader positions that ended only because every follower exited on its own. */
  endedByFollowers: number;
  /** Newest first, at most `recentSignals` (default 200). */
  recentSignals: SignalSummary[];
  /**
   * Newest first, at most `recentTrades` (default 50): swaps of finished leader positions only; with
   * the leader's own session, all of its swaps.
   */
  recentTrades: Trade[];
  /**
   * Token contract id -> follower vaults holding a non-zero balance of it (see the file comment).
   * Only in the answer to the leader's own session.
   */
  holdings?: Record<string, { vaults: number }>;
}

export interface LeaderPositions {
  leader: string;
  state: "open" | "closed";
  positions: LeaderPosition[];
  /** Open only: as `LeaderDetail.holdings`. */
  holdings?: Record<string, { vaults: number }>;
}

export interface VaultPositions {
  vault: string;
  state: "open" | "closed";
  positions: VaultPosition[];
}

/** One vault's outcome of one signal this relay ran. */
export interface VaultOutcome {
  /** Signal commitment, lowercase hex. */
  signal: string;
  /** The signal's `seq` for its leader. */
  signalSeq: number;
  status: OutcomeStatus;
  /** Null for `copied`. */
  reason: ReasonCode | null;
  /** When the relay recorded the outcome, ISO-8601. */
  at: string;
}

export interface OwnedVault {
  vault: string;
  /** Leader of the current policy; null when it cannot be read. */
  leader: string | null;
  /** Close time of the ledger the vault was created in; null when outside the indexed history. */
  createdAt: string | null;
  /** 7-decimal USD integer string, possibly negative; null when a token is unpriced. See `VaultSummary`. */
  netDepositedUsd: string | null;
  /** False when deposits or withdrawals may predate the indexed history. See `VaultSummary`. */
  historyComplete: boolean;
}

export interface Deposit {
  token: string;
  /** Base units of `token`. */
  amount: string;
  from: string;
  tx: string;
  ledger: number;
  at: string;
}

export interface Withdrawal {
  token: string;
  /** Base units of `token`. */
  amount: string;
  to: string;
  tx: string;
  ledger: number;
  at: string;
}

export interface VaultSummary {
  vault: string;
  /** Newest first, at most `vaultTransfers`. */
  deposits: Deposit[];
  /** Newest first, at most `vaultTransfers`. */
  withdrawals: Withdrawal[];
  /** Token -> deposited minus withdrawn, base units, possibly negative; every token ever moved. */
  netDeposited: Record<string, string>;
  /** `netDeposited` at the latest oracle prices, 7-decimal USD integer string; null when a token with a non-zero net is unpriced. */
  netDepositedUsd: string | null;
  /** True when the indexed history covers the vault's whole life. */
  historyComplete: boolean;
  /** Close time of the first ledger whose deposits and withdrawals are indexed; null when unknown. */
  since: string | null;
}

export interface ReadResult {
  status: number;
  body: unknown;
}

export interface ReadApiOptions {
  store: IndexStore;
  snapshot: VaultSnapshot;
  indexer: Pick<Indexer, "ready" | "caughtUp" | "latestLedger" | "oldestLedger" | "lastError">;
  relay?: Pick<Relay, "get">;
  /** Domain identity checks; absent, `homeDomain` is null and `verified` false. */
  identity?: Pick<IdentityVerifier, "peek">;
  /** Signals in a leader's `recentSignals` (default 200). */
  recentSignals?: number;
  /** Trades in a leader's `recentTrades` (default 50). */
  recentTrades?: number;
  /** Trades in a vault's activity (default 200). */
  vaultActivity?: number;
  /** Outcomes in a vault's outcomes (default 200). */
  vaultOutcomes?: number;
  /** Deposits, and withdrawals, in a vault's summary (default 200 each). */
  vaultTransfers?: number;
  /** Positions per answer (default 200). */
  positions?: number;
  /** Dust threshold of the position model, 7-decimal USD (default $1; see `positions.ts`). */
  dustUsd?: bigint;
  /** Vaults' owners read from the chain; absent, the snapshot's owner is used. */
  owners?: Pick<OwnerLookup, "ownerOf">;
  /** A pool's fee in basis points from the deployment (`poolFeeBps`); absent, every fee is null. */
  feeBpsOf?: (pool: string) => number | null;
  /** True for a leader `GET /leaders` lists (the approved ones); absent, every leader is listed. */
  isListed?: (address: string) => boolean;
}

/** A read route's handler: an answer, or a promise of one for routes that check a vault's owner. */
export type ReadHandler = () => ReadResult | Promise<ReadResult>;

/** A vault as the read API sees it: the snapshot, or its `VaultCreated` event if newer than the snapshot. */
interface VaultView {
  vault: string;
  owner: string | null;
  leader: string | null;
  usd: bigint;
}

export class ReadApi {
  private cache: { key: string; leaders: Map<string, LeaderSummary> } | undefined;
  private seqCache: { version: number; seqs: Map<string, number> } | undefined;
  private copiedCache: { version: number; copied: Set<string> } | undefined;
  private bookCache: { key: string; book: PositionBook } | undefined;

  constructor(private readonly o: ReadApiOptions) {}

  /**
   * The handler for `path`, or undefined when the path is not a read route. Returning a thunk
   * lets the HTTP layer apply the rate limit before any work is done.
   */
  route(path: string, query: URLSearchParams, viewer: string | null = null): ReadHandler | undefined {
    if (path === "/index/status") return () => ({ status: 200, body: this.status() });
    if (path === "/leaders") return this.gate(() => ({ status: 200, body: this.listedLeaders() }));
    let m = /^\/leaders\/([^/]+)$/.exec(path);
    if (m) {
      const address = decodeURIComponent(m[1]!);
      return this.gate(() =>
        StrKey.isValidEd25519PublicKey(address) ? { status: 200, body: this.leader(address, viewer === address) } : bad("not a G... account address"),
      );
    }
    m = /^\/leaders\/([^/]+)\/positions$/.exec(path);
    if (m) {
      const address = decodeURIComponent(m[1]!);
      const state = query.get("state") ?? "closed";
      return () => {
        if (!StrKey.isValidEd25519PublicKey(address)) return bad("not a G... account address");
        if (state !== "open" && state !== "closed") return bad("state must be open or closed");
        if (state === "open" && viewer !== address) {
          return { status: 401, body: { error: "open positions are served only to the leader: sign in with the leader's wallet" } };
        }
        return this.gate(() => ({ status: 200, body: this.leaderPositions(address, state) }))();
      };
    }
    m = /^\/vaults\/([^/]+)\/positions$/.exec(path);
    if (m) {
      const vault = decodeURIComponent(m[1]!);
      const state = query.get("state") ?? "closed";
      return () => {
        if (!StrKey.isValidContract(vault)) return bad("not a C... contract address");
        if (state !== "open" && state !== "closed") return bad("state must be open or closed");
        if (state === "open") return this.ownerOnly(vault, viewer, () => this.vaultPositions(vault, "open", true));
        return this.forViewer(vault, viewer, (own) => this.vaultPositions(vault, "closed", own));
      };
    }
    if (path === "/vaults") {
      return this.gate(() => {
        const owner = query.get("owner") ?? "";
        if (!StrKey.isValidEd25519PublicKey(owner) && !StrKey.isValidContract(owner)) return bad("owner must be a G... or C... address");
        return { status: 200, body: this.vaultsOf(owner) };
      });
    }
    m = /^\/vaults\/([^/]+)\/(activity|summary|outcomes)$/.exec(path);
    if (m) {
      const vault = decodeURIComponent(m[1]!);
      const what = m[2];
      return () => {
        if (!StrKey.isValidContract(vault)) return bad("not a C... contract address");
        if (what === "outcomes") return this.ownerOnly(vault, viewer, () => this.outcomes(vault));
        if (what === "activity") return this.forViewer(vault, viewer, (own) => this.activity(vault, own));
        return this.gate(() => (this.isVault(vault) ? { status: 200, body: this.summary(vault) } : notVault()))();
      };
    }
    return undefined;
  }

  /**
   * True when `address` owns `vault` now: the owner read from the chain (`owners`), or the
   * snapshot's when the chain cannot be read or no reader is set. Never true for an unknown owner.
   */
  async isOwner(vault: string, address: string): Promise<boolean> {
    let owner = this.views().get(vault)?.owner ?? null;
    if (this.o.owners) {
      try {
        owner = await this.o.owners.ownerOf(vault);
      } catch {
        // the snapshot's owner, as read at most one snapshot interval ago
      }
    }
    return owner !== null && owner === address;
  }

  /** True for a factory vault (as the snapshot or an indexed creation knows it). */
  isVaultAddress(vault: string): boolean {
    return this.isVault(vault);
  }

  /**
   * For `exits.ts`: the vault position the withdrawal `withdrawTx` of `asset` took the asset out
   * of, once the indexer has read past `ledger` (null when no position of the vault was open in the
   * asset then); before that, the vault's position open in `asset` now, if any.
   */
  exitTarget(vault: string, asset: string, withdrawTx: string, ledger: number): { indexed: boolean; position: VaultPosition | null } {
    const book = this.book();
    const mine = book.byVault.get(vault) ?? [];
    const next = this.o.store.nextLedger;
    const indexed = this.o.store.transfers.some((t) => t.tx === withdrawTx && t.vault === vault && t.kind === "withdraw") || (next !== null && ledger < next);
    if (indexed) {
      const id = book.withdrawals.get(withdrawTx);
      return { indexed, position: mine.find((p) => p.id === id && p.asset === asset) ?? null };
    }
    const open = mine.filter((p) => p.state === "open" && p.asset === asset);
    return { indexed, position: open.at(-1) ?? null };
  }

  /** One vault position by id, as its owner sees it; null when there is none. */
  vaultPosition(vault: string, id: string): VaultPosition | null {
    return this.book().byVault.get(vault)?.find((p) => p.id === id) ?? null;
  }

  /** True once the indexer has read up to the chain's tip and the snapshot once. */
  get ready(): boolean {
    return this.o.indexer.ready;
  }

  /** One leader's summary, or undefined when no signal or vault names the address. */
  summaryOf(address: string): LeaderSummary | undefined {
    return this.summaries().get(address);
  }

  /** How many of the leader's closed positions a signal ended, and how many its followers did. */
  finishedOf(address: string): { finishedTrades: number; endedByFollowers: number } {
    let finishedTrades = 0;
    let endedByFollowers = 0;
    for (const p of this.book().byLeader.get(address) ?? []) {
      if (p.state !== "closed") continue;
      if (p.endedBy === "followers") endedByFollowers++;
      else finishedTrades++;
    }
    return { finishedTrades, endedByFollowers };
  }

  status() {
    const { store, snapshot, indexer } = this.o;
    return {
      ready: indexer.ready,
      caughtUp: indexer.caughtUp,
      nextLedger: store.nextLedger,
      latestLedger: indexer.latestLedger,
      oldestRetainedLedger: indexer.oldestLedger,
      historyFromLedger: store.historyFrom,
      transfersFromLedger: store.transfersFrom,
      transfersFrom: store.transfersFromAt,
      backfill: store.backfill,
      gaps: store.gaps,
      snapshotAt: snapshot.state.at === null ? null : new Date(snapshot.state.at).toISOString(),
      factoryVaults: snapshot.vaults.length,
      signals: store.signals.length,
      swaps: store.swaps.length,
      lastError: indexer.lastError,
    };
  }

  leaders(): LeaderSummary[] {
    return [...this.summaries().values()].sort(
      (a, b) => b.followers - a.followers || (b.lastSignalAt ?? "").localeCompare(a.lastSignalAt ?? "") || a.address.localeCompare(b.address),
    );
  }

  /** The leaders `GET /leaders` serves: every one, or only those `isListed` approves. */
  listedLeaders(): LeaderSummary[] {
    const { isListed } = this.o;
    return isListed ? this.leaders().filter((l) => isListed(l.address)) : this.leaders();
  }

  /** One leader's detail; `own` (the leader's own session) adds `holdings` and its open positions' trades. */
  leader(address: string, own = false): LeaderDetail {
    const { store } = this.o;
    const summary = this.summaries().get(address) ?? zero(address);
    const signals = store.signals.filter((s) => s.leader === address).slice(-(this.o.recentSignals ?? 200)).reverse();
    const recentSignals = signals.map((s): SignalSummary => {
      const base = { commitment: s.commitment, seq: s.seq, committedAt: s.at, ledger: s.ledger, tx: s.tx };
      const run = this.runCounts(s.commitment);
      if (run) {
        const reasons = this.reasonsOf(s.commitment);
        return { ...base, vaults: { ...run, source: "relay" }, ...(reasons ? { reasons } : {}) };
      }
      const vaults = new Set(store.swaps.filter((w) => w.signal === s.commitment).map((w) => w.vault));
      return { ...base, vaults: { submitted: vaults.size, skipped: null, failed: null, source: "chain" } };
    });
    // Swaps of open leader positions are left out before the newest are taken, except for the
    // leader's own session.
    const { openSwaps } = this.book();
    const trades = store.swaps
      .filter((w) => w.leader === address && (own || !openSwaps.has(w.id)))
      .slice(-(this.o.recentTrades ?? 50))
      .reverse();
    const identity = this.o.identity?.peek(address);
    return {
      ...summary,
      homeDomain: identity?.homeDomain ?? null,
      verified: identity?.verified ?? false,
      ...(this.o.isListed ? { listed: this.o.isListed(address) } : {}),
      signalsTotal: summary.signals,
      ...this.finishedOf(address),
      recentSignals,
      recentTrades: trades.map((w) => this.trade(w)),
      ...(own ? { holdings: this.holdingsOf(address) } : {}),
    };
  }

  /**
   * A leader's positions in `state`, at most `positions`: open newest opened first; closed those a
   * signal ended first, then those its followers ended, each newest closed first, so the leader's
   * finished trades are never crowded out of the answer. Open ones are for the leader alone:
   * `route` serves them only to its session.
   */
  leaderPositions(address: string, state: "open" | "closed"): LeaderPositions {
    const all = (this.book().byLeader.get(address) ?? []).filter((p) => p.state === state);
    const sorted = newestFirst(all, state);
    const ordered = state === "closed" ? [...sorted.filter((p) => p.endedBy !== "followers"), ...sorted.filter((p) => p.endedBy === "followers")] : sorted;
    const positions = ordered.slice(0, this.o.positions ?? 200);
    return state === "open" ? { leader: address, state, positions, holdings: this.holdingsOf(address) } : { leader: address, state, positions };
  }

  /**
   * A vault's positions in `state`, newest first, at most `positions`. `own` (the vault's owner):
   * every one; anyone else: only those of finished leader positions (`route` serves open ones to
   * the owner alone).
   */
  vaultPositions(vault: string, state: "open" | "closed", own = false): VaultPositions {
    const { byVault, openMembers } = this.book();
    const all = (byVault.get(vault) ?? []).filter((p) => p.state === state && (own || !openMembers.has(p.id)));
    return { vault, state, positions: newestFirst(all, state).slice(0, this.o.positions ?? 200) };
  }


  vaultsOf(owner: string): OwnedVault[] {
    const created = new Map(this.o.store.vaults.map((v) => [v.vault, v]));
    return [...this.views().values()]
      .filter((v) => v.owner === owner)
      .map((v) => ({
        vault: v.vault,
        leader: v.leader,
        createdAt: created.get(v.vault)?.at ?? null,
        netDepositedUsd: this.netUsd(v.vault),
        historyComplete: this.historyComplete(created.get(v.vault)?.ledger),
      }));
  }

  summary(vault: string): VaultSummary {
    const { store } = this.o;
    const limit = this.o.vaultTransfers ?? 200;
    const mine = store.transfers.filter((t) => t.vault === vault);
    const deposits = mine
      .filter((t) => t.kind === "deposit")
      .slice(-limit)
      .reverse()
      .map((t): Deposit => ({ token: t.token, amount: t.amount, from: t.account, tx: t.tx, ledger: t.ledger, at: t.at }));
    const withdrawals = mine
      .filter((t) => t.kind === "withdraw")
      .slice(-limit)
      .reverse()
      .map((t): Withdrawal => ({ token: t.token, amount: t.amount, to: t.account, tx: t.tx, ledger: t.ledger, at: t.at }));
    return {
      vault,
      deposits,
      withdrawals,
      netDeposited: { ...store.netOf(vault) },
      netDepositedUsd: this.netUsd(vault),
      historyComplete: this.historyComplete(store.vaults.find((v) => v.vault === vault)?.ledger),
      since: store.transfersFromAt,
    };
  }

  /** A vault's copied trades, newest first; `own` (the owner) all, anyone else those of finished leader positions. */
  activity(vault: string, own = false): Trade[] {
    const { openSwaps } = this.book();
    return this.o.store.swaps
      .filter((w) => w.vault === vault && (own || !openSwaps.has(w.id)))
      .slice(-(this.o.vaultActivity ?? 200))
      .reverse()
      .map((w) => this.trade(w));
  }

  /** One vault's outcome of each signal this relay ran, newest first, at most `vaultOutcomes`. */
  outcomes(vault: string): VaultOutcome[] {
    const seqs = this.seqs();
    const copied = this.copied();
    const out: VaultOutcome[] = [];
    for (const [signal, byVault] of Object.entries(this.o.store.outcomes)) {
      const o = byVault[vault];
      const signalSeq = seqs.get(signal);
      if (o && signalSeq !== undefined) {
        out.push({ signal, signalSeq, status: o.status, reason: maskCode(o.reason, copied.has(signal)), at: o.at });
      }
    }
    return out.sort((a, b) => b.at.localeCompare(a.at) || b.signalSeq - a.signalSeq).slice(0, this.o.vaultOutcomes ?? 200);
  }

  // -- internals ---------------------------------------------------------------------------

  /** Every position, cached until the store or the snapshot changes. */
  private book(): PositionBook {
    const { store, snapshot } = this.o;
    const key = `${store.version}:${snapshot.version}`;
    if (this.bookCache?.key === key) return this.bookCache.book;
    const seqs = this.seqs();
    const created = new Map(store.vaults.map((v) => [v.vault, v]));
    const horizon = store.trimHorizon;
    const state = snapshot.state;
    const book = buildPositions({
      swaps: store.swaps,
      transfers: store.transfers,
      seqOf: (signal) => seqs.get(signal) ?? null,
      fillOf: (w) => this.trade(w).amountOut,
      snapshot: { at: state.at, entries: state.entries, prices: state.prices, tokens: state.tokens },
      covered: (vault) => {
        const c = created.get(vault);
        return c !== undefined && this.historyComplete(c.ledger) && (horizon === null || c.id > horizon);
      },
      dustUsd: this.o.dustUsd ?? DEFAULT_DUST_USD,
      walletExits: store.ownerExits,
      feeBpsOf: this.o.feeBpsOf,
    });
    this.bookCache = { key, book };
    return book;
  }

  /** Commitment -> seq of every indexed signal, cached until the store changes. */
  private seqs(): Map<string, number> {
    const { store } = this.o;
    if (this.seqCache?.version !== store.version) {
      this.seqCache = { version: store.version, seqs: new Map(store.signals.map((s) => [s.commitment, s.seq])) };
    }
    return this.seqCache.seqs;
  }

  /**
   * Signals some vault has copied, cached until the store changes: an indexed swap names them, or
   * a kept outcome is `copied`. Their pair and direction are public, so their codes go unmasked.
   */
  private copied(): Set<string> {
    const { store } = this.o;
    if (this.copiedCache?.version !== store.version) {
      const copied = new Set(store.swaps.map((w) => w.signal));
      for (const [signal, byVault] of Object.entries(store.outcomes)) {
        if (Object.values(byVault).some((o) => o.status === "copied")) copied.add(signal);
      }
      this.copiedCache = { version: store.version, copied };
    }
    return this.copiedCache.copied;
  }

  /** Per token, the leader's follower vaults with a non-zero balance of it at the last snapshot. */
  private holdingsOf(leader: string): Record<string, { vaults: number }> {
    const out: Record<string, { vaults: number }> = {};
    for (const e of this.o.snapshot.state.entries.values()) {
      if (e.leader !== leader) continue;
      for (const [token, balance] of Object.entries(e.balances)) {
        const h = (out[token] ??= { vaults: 0 });
        if (balance > 0n) h.vaults++;
      }
    }
    return out;
  }

  /**
   * Non-copied vaults of a signal by reason code, from the same source as `runCounts`: the relay's
   * finished job while it has it, else the kept outcomes. Undefined when neither has outcomes.
   */
  private reasonsOf(commitment: string): Partial<Record<ReasonCode, number>> | undefined {
    const job = this.o.relay?.get(commitment);
    let outcomes: Iterable<{ status: OutcomeStatus; reason: ReasonCode | null }>;
    if (job && (job.status === "done" || job.status === "partial")) outcomes = job.results.map((r) => outcomeOf(r));
    else {
      const kept: Readonly<Record<string, StoredOutcome>> | undefined = this.o.store.outcomesOf(commitment);
      if (!kept) return undefined;
      outcomes = Object.values(kept);
    }
    const list = [...outcomes];
    const copied = this.copied().has(commitment) || list.some((o) => o.status === "copied");
    const reasons: Partial<Record<ReasonCode, number>> = {};
    for (const o of list) {
      if (o.status === "copied" || o.reason === null) continue;
      const code = maskCode(o.reason, copied);
      reasons[code] = (reasons[code] ?? 0) + 1;
    }
    return reasons;
  }

  /** Answer 503 until the indexer is ready. */
  private gate(f: () => ReadResult): () => ReadResult {
    return () => (this.o.indexer.ready ? f() : { status: 503, body: { error: "the relay is still reading the chain; try again shortly", ...this.status() } });
  }

  /** `body()` for the vault's owner only: 401 without a session or for anyone else. */
  private ownerOnly(vault: string, viewer: string | null, body: () => unknown): ReadResult | Promise<ReadResult> {
    if (viewer === null) return notOwner();
    if (!this.o.indexer.ready) return this.gate(() => notOwner())();
    if (!this.isVault(vault)) return notVault();
    return this.isOwner(vault, viewer).then((own) => (own ? { status: 200, body: body() } : notOwner()));
  }

  /** `body(own)`, `own` true for the vault's owner; a guest's answer needs no owner lookup. */
  private forViewer(vault: string, viewer: string | null, body: (own: boolean) => unknown): ReadResult | Promise<ReadResult> {
    if (!this.o.indexer.ready) return this.gate(() => notVault())();
    if (!this.isVault(vault)) return notVault();
    if (viewer === null) return { status: 200, body: body(false) };
    return this.isOwner(vault, viewer).then((own) => ({ status: 200, body: body(own) }));
  }

  /** A vault's net deposited at the latest prices, or null when a token with a non-zero net is unpriced. */
  private netUsd(vault: string): string | null {
    let usd = 0n;
    for (const [token, amount] of Object.entries(this.o.store.netOf(vault))) {
      const net = BigInt(amount);
      if (net === 0n) continue;
      const value = this.o.snapshot.usdOf(token, net);
      if (value === null) return null;
      usd += value;
    }
    return usd.toString();
  }

  /**
   * True when deposits and withdrawals are indexed for the vault's whole life: it was created (at
   * `createdLedger`, undefined when its creation is not indexed) at or after the first ledger read
   * for them, the back-fill is done, and no ledger since was skipped.
   */
  private historyComplete(createdLedger: number | undefined): boolean {
    const { store } = this.o;
    if (createdLedger === undefined || store.transfersFrom === null || store.backfill !== null) return false;
    return createdLedger >= store.transfersFrom && !store.gaps.some((g) => g.toLedger > createdLedger);
  }

  private isVault(vault: string): boolean {
    return this.o.snapshot.isFactoryVault(vault) || this.o.store.vaults.some((v) => v.vault === vault);
  }

  /** Every vault, in factory order: the snapshot's view, or the creation event of a vault it has not read yet. */
  private views(): Map<string, VaultView> {
    const out = new Map<string, VaultView>();
    for (const e of this.o.snapshot.state.entries.values()) out.set(e.vault, { vault: e.vault, owner: e.owner, leader: e.leader, usd: e.usd });
    for (const v of this.o.store.vaults) {
      if (!out.has(v.vault)) out.set(v.vault, { vault: v.vault, owner: v.owner, leader: v.leader, usd: 0n });
    }
    return out;
  }

  /** Every leader's summary, cached until the store or the snapshot changes. */
  private summaries(): Map<string, LeaderSummary> {
    const { store, snapshot } = this.o;
    const key = `${store.version}:${snapshot.version}`;
    if (this.cache?.key === key) return this.cache.leaders;

    const out = new Map<string, LeaderSummary>();
    const get = (address: string) => {
      let s = out.get(address);
      if (!s) out.set(address, (s = zero(address)));
      return s;
    };
    const usd = new Map<string, bigint>();
    for (const [address, n] of snapshot.state.leaderCounts) if (n > 0) get(address);
    for (const s of store.signals) get(s.leader).lastSignalAt = s.at;
    for (const v of this.views().values()) {
      if (!v.leader) continue;
      get(v.leader).followers++;
      usd.set(v.leader, (usd.get(v.leader) ?? 0n) + v.usd);
    }
    for (const s of out.values()) {
      const counted = snapshot.state.leaderCounts.get(s.address);
      s.signals = Math.max(counted ?? 0, store.signalsOf(s.address));
      s.delegatedUsd = (usd.get(s.address) ?? 0n).toString();
      s.copiedTrades = store.swapsOf(s.address);
    }
    this.cache = { key, leaders: out };
    return out;
  }

  private runCounts(commitment: string) {
    const job = this.o.relay?.get(commitment);
    if (job && (job.status === "done" || job.status === "partial")) {
      const counts = { submitted: 0, skipped: 0, failed: 0 };
      for (const r of job.results) counts[r.status]++;
      return counts;
    }
    return this.o.store.run(commitment);
  }

  /** A stored swap as served, with the relay's own record of the output when the chain lookup gave none. */
  private trade(w: StoredSwap): Trade {
    let amountOut = w.amountOut;
    if (amountOut === null) amountOut = this.o.relay?.get(w.signal)?.results.find((r) => r.vault === w.vault && r.tx === w.tx)?.amountOut ?? null;
    return {
      vault: w.vault,
      signal: w.signal,
      signalSeq: this.seqs().get(w.signal) ?? null,
      leader: w.leader,
      pool: w.pool,
      tokenIn: w.tokenIn,
      tokenOut: w.tokenOut,
      amountIn: w.amountIn,
      amountOut,
      minOut: w.minOut,
      usdValue: w.usdValue,
      tx: w.tx,
      ledger: w.ledger,
      at: w.at,
    };
  }
}

const zero = (address: string): LeaderSummary => ({
  address,
  signals: 0,
  lastSignalAt: null,
  followers: 0,
  delegatedUsd: "0",
  copiedTrades: 0,
});

const bad = (error: string): ReadResult => ({ status: 400, body: { error } });
const notVault = (): ReadResult => ({ status: 404, body: { error: "not a vault of this deployment's factory" } });
const notOwner = (): ReadResult => ({
  status: 401,
  body: { error: "open trades and outcomes of a vault are served only to its owner: sign in with the owner's wallet" },
});

function newestFirst<T extends { openedAt: string | null; closedAt?: string; id: string }>(list: T[], state: "open" | "closed"): T[] {
  const at = (p: T) => (state === "closed" ? (p.closedAt ?? "") : (p.openedAt ?? ""));
  return [...list].sort((a, b) => at(b).localeCompare(at(a)) || a.id.localeCompare(b.id));
}
