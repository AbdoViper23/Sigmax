/**
 * Leader index: which vaults follow which leader.
 *
 * The Vault Factory's on-chain index only grows, so a lookup reads just the entries it has not seen
 * yet and the policy leader of each new vault. An owner can change the leader with `set_policy`,
 * so once per `refreshIntervalMs` a lookup reads the leader of every vault again.
 *
 * Between refreshes an entry can be stale. The relay re-reads a vault before trading it and drops
 * one whose leader no longer matches, so a vault that left a leader costs one read, never a trade.
 * A vault that joined a leader is served from the next refresh on.
 */

import { ChainError, VAULT_PAGE, type Chain } from "@sigmax/stellar-client";

import { mapLimit } from "./concurrency.js";

export interface VaultIndexOptions {
  /** How often every vault's leader is read again, in ms (default 10 minutes). */
  refreshIntervalMs?: number;
  /** Policy reads in flight (default 4). */
  concurrency?: number;
  log?: (line: string) => void;
}

export class VaultIndex {
  /** Vault -> leader, in factory order. Undefined while the vault's policy cannot be read. */
  private readonly leaders = new Map<string, string | undefined>();
  /** Factory indices read so far. */
  private seen = 0;
  private refreshedAt = Number.NEGATIVE_INFINITY;
  private syncing: Promise<void> = Promise.resolve();
  private readonly refreshIntervalMs: number;
  private readonly concurrency: number;
  private readonly log: (line: string) => void;

  constructor(
    private readonly chain: Pick<Chain, "vaultCount" | "vaultPage" | "vaultPolicy">,
    opts: VaultIndexOptions = {},
  ) {
    this.refreshIntervalMs = opts.refreshIntervalMs ?? 10 * 60_000;
    this.concurrency = opts.concurrency ?? 4;
    this.log = opts.log ?? ((line) => console.log(line));
  }

  /** Vaults whose policy names `leader`, in the order the factory deployed them. */
  async followers(leader: string): Promise<string[]> {
    await this.sync();
    return [...this.leaders].filter(([, follows]) => follows === leader).map(([vault]) => vault);
  }

  /** One sync at a time: a second caller waits for the first, then looks for anything newer. */
  private sync(): Promise<void> {
    const run = this.syncing.then(() => this.syncOnce());
    this.syncing = run.catch(() => undefined);
    return run;
  }

  /**
   * Read what the index is missing: new factory entries, plus every known vault when a refresh is
   * due. The index changes only after every read succeeded, so a failed sync leaves it as it was.
   */
  private async syncOnce(): Promise<void> {
    const now = Date.now();
    const refresh = now - this.refreshedAt >= this.refreshIntervalMs;
    const count = await this.chain.vaultCount();
    const added: string[] = [];
    for (let start = this.seen; start < count; start += VAULT_PAGE) {
      added.push(...(await this.chain.vaultPage(start, VAULT_PAGE)));
    }
    const vaults = [...new Set([...(refresh ? this.leaders.keys() : []), ...added])];
    const leaders = await mapLimit(vaults, this.concurrency, (vault) => this.leaderOf(vault));

    vaults.forEach((vault, i) => this.leaders.set(vault, leaders[i]));
    this.seen = Math.max(this.seen, count);
    if (refresh) this.refreshedAt = now;
  }

  /**
   * The leader a vault follows now. A vault whose policy read fails in simulation is indexed
   * without a leader and tried again at the next refresh, so one broken vault cannot stop every
   * signal. Any other error (a dropped connection, an RPC outage) fails the sync instead.
   */
  private async leaderOf(vault: string): Promise<string | undefined> {
    try {
      return (await this.chain.vaultPolicy(vault)).leader;
    } catch (e) {
      if (!(e instanceof ChainError)) throw e;
      this.log(`vault ${vault.slice(0, 8)}… cannot be indexed: ${e.message}`);
      return undefined;
    }
  }
}
