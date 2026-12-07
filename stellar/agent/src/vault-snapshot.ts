/**
 * The read API's picture of the factory's vaults right now: who owns each one, which leader its
 * policy follows, and what its balances are worth at the oracle's price. Also each known leader's
 * signal count from the Signal Registry.
 *
 * It is refreshed on a timer by the indexer, never on a request, so a burst of page loads costs the
 * RPC nothing. Between refreshes it can be up to one interval stale; the indexer fills the gap for
 * vaults created since with what their `VaultCreated` event says.
 */

import { Address, scValToNative } from "@stellar/stellar-sdk";

import { ChainError, VAULT_PAGE, type Chain } from "@sigmax/stellar-client";

import { mapLimit } from "./concurrency.js";

/** USD amounts are 7-decimal fixed point, as in the contracts. */
const USD_DECIMALS = 7n;

export interface VaultEntry {
  vault: string;
  /** Current owner; null while it cannot be read. */
  owner: string | null;
  /** Leader the current policy follows; null when the policy cannot be read or decoded. */
  leader: string | null;
  /** The policy's funding asset (token C...); null when the policy cannot be read or decoded. */
  fundingAsset: string | null;
  /** Token -> balance in base units, for the policy's assets. */
  balances: Record<string, bigint>;
  /** Balances at the oracle's price, 7-decimal USD. */
  usd: bigint;
  /** Assets the oracle had no price for; they count as 0 in `usd`. */
  unpriced: string[];
}

/** A token's oracle price as of the last refresh. */
export interface TokenPrice {
  /** USD per whole token, `oracleDecimals` decimals. */
  price: bigint;
  oracleDecimals: number;
  /** The token's own decimals. */
  decimals: number;
}

export interface SnapshotState {
  /** When the last full refresh finished (ms since the epoch), or null before the first. */
  at: number | null;
  /** Factory vaults in factory order, with what the last refresh read for each. */
  entries: Map<string, VaultEntry>;
  /** Registry `leader_count` per leader, as of the last refresh. */
  leaderCounts: Map<string, number>;
  /**
   * Token -> latest oracle price, for every policy asset the oracle priced. A token no vault's
   * policy names any more keeps the price it had when one last did.
   */
  prices: Map<string, TokenPrice>;
  /**
   * Token -> its oracle symbol and decimals, for every asset a vault's policy listed, priced or not.
   * A token no policy names any more keeps what it had.
   */
  tokens: Map<string, { symbol: string; decimals: number }>;
}

export type SnapshotChain = Pick<Chain, "deployment" | "vaultCount" | "vaultPage" | "vaultPolicy" | "read" | "tokenBalance" | "oracleState">;

export interface VaultSnapshotOptions {
  /** Reads in flight (default 4). */
  concurrency?: number;
  log?: (line: string) => void;
}

export class VaultSnapshot {
  /** Factory index in order. */
  private readonly index: string[] = [];
  private readonly indexed = new Set<string>();
  private indexing: Promise<void> = Promise.resolve();
  private current: SnapshotState = { at: null, entries: new Map(), leaderCounts: new Map(), prices: new Map(), tokens: new Map() };
  private readonly concurrency: number;
  private readonly log: (line: string) => void;
  /** Increases on every change of `state`, so readers can cache what they computed. */
  version = 0;

  constructor(
    private readonly chain: SnapshotChain,
    opts: VaultSnapshotOptions = {},
  ) {
    this.concurrency = opts.concurrency ?? 4;
    this.log = opts.log ?? ((line) => console.log(line));
  }

  get state(): SnapshotState {
    return this.current;
  }

  /** Factory vaults known so far, in factory order. */
  get vaults(): readonly string[] {
    return this.index;
  }

  isFactoryVault(contract: string): boolean {
    return this.indexed.has(contract);
  }

  /** `amount` base units of `token` at the latest oracle price, 7-decimal USD; null when unpriced. */
  usdOf(token: string, amount: bigint): bigint | null {
    const p = this.current.prices.get(token);
    if (!p) return null;
    return (amount * p.price * 10n ** USD_DECIMALS) / 10n ** BigInt(p.decimals + p.oracleDecimals);
  }

  /** Read the factory entries not seen yet (one `vault_count` read when there are none). */
  syncIndex(): Promise<void> {
    const run = this.indexing.then(async () => {
      const count = await this.chain.vaultCount();
      for (let start = this.index.length; start < count; start += VAULT_PAGE) {
        for (const vault of await this.chain.vaultPage(start, VAULT_PAGE)) {
          if (!this.indexed.has(vault)) {
            this.indexed.add(vault);
            this.index.push(vault);
          }
        }
      }
    });
    this.indexing = run.catch(() => undefined);
    return run;
  }

  /**
   * Read every vault's owner, policy and balances, the oracle's prices and the signal count of
   * each of `leaders` (plus every leader a vault follows), then swap the result in at once. A
   * vault whose read fails keeps what the previous refresh had; a vault whose policy does not
   * decode is listed without a leader. Throws only when the factory index or the oracle cannot be
   * read, and then leaves the previous state in place.
   */
  async refresh(leaders: Iterable<string> = []): Promise<void> {
    await this.syncIndex();
    const vaults = [...this.index];
    const previous = this.current.entries;
    const reads = await mapLimit(vaults, this.concurrency, (vault) => this.readVault(vault, previous.get(vault)));

    const symbols = new Map<string, { symbol: string; decimals: number }>();
    for (const r of reads) if (!("kept" in r)) for (const a of r.assets) symbols.set(a.token, { symbol: a.symbol, decimals: a.decimals });
    const oracle = await this.chain.oracleState([...new Set([...symbols.values()].map((s) => s.symbol))]);

    const tokens = new Map(this.current.tokens);
    for (const [token, s] of symbols) tokens.set(token, s);
    const prices = new Map(this.current.prices);
    for (const [token, s] of symbols) {
      const price = oracle.prices[s.symbol]?.price;
      if (price !== undefined) prices.set(token, { price, oracleDecimals: oracle.decimals, decimals: s.decimals });
    }

    const entries = new Map<string, VaultEntry>();
    for (const r of reads) {
      if ("kept" in r) {
        entries.set(r.kept.vault, r.kept);
        continue;
      }
      let usd = 0n;
      const unpriced: string[] = [];
      for (const a of r.assets) {
        const balance = r.entry.balances[a.token] ?? 0n;
        const price = oracle.prices[a.symbol]?.price;
        if (price === undefined) {
          if (balance > 0n) unpriced.push(a.token);
          continue;
        }
        usd += (balance * price * 10n ** USD_DECIMALS) / 10n ** BigInt(a.decimals + oracle.decimals);
      }
      entries.set(r.entry.vault, { ...r.entry, usd, unpriced });
    }

    const wanted = new Set([...leaders, ...[...entries.values()].flatMap((e) => (e.leader ? [e.leader] : []))]);
    const counts = await mapLimit([...wanted], this.concurrency, (leader) => this.leaderCount(leader));
    const leaderCounts = new Map(this.current.leaderCounts);
    [...wanted].forEach((leader, i) => {
      const n = counts[i];
      if (n !== undefined) leaderCounts.set(leader, n);
    });

    this.current = { at: Date.now(), entries, leaderCounts, prices, tokens };
    this.version++;
  }

  /**
   * One vault's owner, policy and balances. A ChainError on the policy (it does not decode, or the
   * vault cannot be simulated) lists the vault without a leader; any other error (the RPC is down)
   * keeps the previous refresh's entry, or lists the vault without a leader if there is none.
   */
  private async readVault(vault: string, previous: VaultEntry | undefined): Promise<VaultRead> {
    let owner: string | null = previous?.owner ?? null;
    try {
      owner = scValToNative(await this.chain.read(vault, "owner")) as string;
    } catch (e) {
      this.log(`snapshot: owner of ${vault.slice(0, 8)}… not read: ${messageOf(e)}`);
    }
    try {
      const policy = await this.chain.vaultPolicy(vault);
      const balances: Record<string, bigint> = {};
      for (const a of policy.assets) balances[a.token] = await this.chain.tokenBalance(a.token, vault);
      return { entry: { vault, owner, leader: policy.leader, fundingAsset: policy.fundingAsset, balances }, assets: policy.assets };
    } catch (e) {
      if (e instanceof ChainError || previous === undefined) {
        if (!(e instanceof ChainError)) this.log(`snapshot: vault ${vault.slice(0, 8)}… not read: ${messageOf(e)}`);
        return { entry: { vault, owner, leader: null, fundingAsset: null, balances: {} }, assets: [] };
      }
      this.log(`snapshot: vault ${vault.slice(0, 8)}… not read, keeping the last read: ${messageOf(e)}`);
      return { kept: { ...previous, owner } };
    }
  }

  /** The registry's `leader_count`, or undefined when it cannot be read. */
  private async leaderCount(leader: string): Promise<number | undefined> {
    try {
      const v = await this.chain.read(this.chain.deployment.contracts.signalRegistry, "leader_count", [new Address(leader).toScVal()]);
      return Number(scValToNative(v));
    } catch (e) {
      this.log(`snapshot: signal count of ${leader.slice(0, 8)}… not read: ${messageOf(e)}`);
      return undefined;
    }
  }
}

type VaultRead =
  | { entry: Omit<VaultEntry, "usd" | "unpriced">; assets: { token: string; symbol: string; decimals: number }[] }
  | { kept: VaultEntry };

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));
