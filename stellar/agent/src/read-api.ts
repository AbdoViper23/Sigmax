/**
 * The relay's read-only data API: leaders, their signals and copied trades, and vaults by owner,
 * computed from the indexer's event history and vault snapshot. Nothing here touches the RPC: a
 * request is answered from memory.
 *
 *   GET /leaders                  every leader with its stats
 *   GET /leaders/:address         one leader's stats, recent signals and recent copied trades
 *   GET /vaults?owner=G...        factory vaults the account owns now
 *   GET /vaults/:vault/activity   one vault's copied trades
 *   GET /index/status             how far the indexer has read (always served)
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
 * - `copiedTrades`: `SwapAuthorized` events of factory vaults that name the leader.
 */

import { StrKey } from "@stellar/stellar-sdk";

import type { IndexStore, StoredSwap } from "./index-store.js";
import type { Indexer } from "./indexer.js";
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
}

export interface Trade {
  vault: string;
  signal: string;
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
  recentSignals: SignalSummary[];
  recentTrades: Trade[];
}

export interface OwnedVault {
  vault: string;
  /** Leader of the current policy; null when it cannot be read. */
  leader: string | null;
  /** Close time of the ledger the vault was created in; null when outside the indexed history. */
  createdAt: string | null;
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
  /** Signals in a leader's `recentSignals` (default 20). */
  recentSignals?: number;
  /** Trades in a leader's `recentTrades` (default 50). */
  recentTrades?: number;
  /** Trades in a vault's activity (default 200). */
  vaultActivity?: number;
}

/** A vault as the read API sees it: the snapshot, or its `VaultCreated` event if newer than the snapshot. */
interface VaultView {
  vault: string;
  owner: string | null;
  leader: string | null;
  usd: bigint;
}

export class ReadApi {
  private cache: { key: string; leaders: Map<string, LeaderSummary> } | undefined;

  constructor(private readonly o: ReadApiOptions) {}

  /**
   * The handler for `path`, or undefined when the path is not a read route. Returning a thunk
   * lets the HTTP layer apply the rate limit before any work is done.
   */
  route(path: string, query: URLSearchParams): (() => ReadResult) | undefined {
    if (path === "/index/status") return () => ({ status: 200, body: this.status() });
    if (path === "/leaders") return this.gate(() => ({ status: 200, body: this.leaders() }));
    let m = /^\/leaders\/([^/]+)$/.exec(path);
    if (m) {
      const address = decodeURIComponent(m[1]!);
      return this.gate(() =>
        StrKey.isValidEd25519PublicKey(address) ? { status: 200, body: this.leader(address) } : bad("not a G... account address"),
      );
    }
    if (path === "/vaults") {
      return this.gate(() => {
        const owner = query.get("owner") ?? "";
        if (!StrKey.isValidEd25519PublicKey(owner) && !StrKey.isValidContract(owner)) return bad("owner must be a G... or C... address");
        return { status: 200, body: this.vaultsOf(owner) };
      });
    }
    m = /^\/vaults\/([^/]+)\/activity$/.exec(path);
    if (m) {
      const vault = decodeURIComponent(m[1]!);
      return this.gate(() => {
        if (!StrKey.isValidContract(vault)) return bad("not a C... contract address");
        if (!this.isVault(vault)) return { status: 404, body: { error: "not a vault of this deployment's factory" } };
        return { status: 200, body: this.activity(vault) };
      });
    }
    return undefined;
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

  leader(address: string): LeaderDetail {
    const { store } = this.o;
    const summary = this.summaries().get(address) ?? zero(address);
    const signals = store.signals.filter((s) => s.leader === address).slice(-(this.o.recentSignals ?? 20)).reverse();
    const recentSignals = signals.map((s): SignalSummary => {
      const base = { commitment: s.commitment, seq: s.seq, committedAt: s.at, ledger: s.ledger, tx: s.tx };
      const run = this.runCounts(s.commitment);
      if (run) return { ...base, vaults: { ...run, source: "relay" } };
      const vaults = new Set(store.swaps.filter((w) => w.signal === s.commitment).map((w) => w.vault));
      return { ...base, vaults: { submitted: vaults.size, skipped: null, failed: null, source: "chain" } };
    });
    const trades = store.swaps.filter((w) => w.leader === address).slice(-(this.o.recentTrades ?? 50)).reverse();
    return { ...summary, recentSignals, recentTrades: trades.map((w) => this.trade(w)) };
  }

  vaultsOf(owner: string): OwnedVault[] {
    const created = new Map(this.o.store.vaults.map((v) => [v.vault, v.at]));
    return [...this.views().values()]
      .filter((v) => v.owner === owner)
      .map((v) => ({ vault: v.vault, leader: v.leader, createdAt: created.get(v.vault) ?? null }));
  }

  activity(vault: string): Trade[] {
    return this.o.store.swaps
      .filter((w) => w.vault === vault)
      .slice(-(this.o.vaultActivity ?? 200))
      .reverse()
      .map((w) => this.trade(w));
  }

  // -- internals ---------------------------------------------------------------------------

  /** Answer 503 until the indexer is ready. */
  private gate(f: () => ReadResult): () => ReadResult {
    return () => (this.o.indexer.ready ? f() : { status: 503, body: { error: "the relay is still reading the chain; try again shortly", ...this.status() } });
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
