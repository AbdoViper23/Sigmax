/**
 * Who owns a vault now, for the routes only its owner may use (its open trades, its outcomes,
 * recording an exit). The snapshot can be minutes old and the indexer does not read ownership
 * handovers (`OwnerChanged`), so an owner check reads the vault's `owner()` from the chain, kept for
 * `ttlMs` (default 15 s) so a page's few requests cost one read. It is only asked for callers with a
 * valid session token, never for guests. When the chain cannot be read the caller falls back to the
 * snapshot's owner (`ReadApi.isOwner`).
 */

export interface OwnerLookupOptions {
  /** The vault's `owner()` from the chain. */
  read(vault: string): Promise<string>;
  /** How long a read answer is reused, ms (default 15 000). */
  ttlMs?: number;
  /** Vaults kept at most (default 5 000); past it the cache starts over. */
  maxEntries?: number;
  now?: () => number;
}

export class OwnerLookup {
  private readonly cache = new Map<string, { owner: string; at: number }>();
  private readonly inFlight = new Map<string, Promise<string>>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;

  constructor(private readonly o: OwnerLookupOptions) {
    this.ttlMs = o.ttlMs ?? 15_000;
    this.maxEntries = o.maxEntries ?? 5_000;
    this.now = o.now ?? Date.now;
  }

  /** The vault's current owner; rejects when the chain cannot be read. */
  ownerOf(vault: string): Promise<string> {
    const hit = this.cache.get(vault);
    if (hit && this.now() - hit.at < this.ttlMs) return Promise.resolve(hit.owner);
    let p = this.inFlight.get(vault);
    if (!p) {
      p = this.o
        .read(vault)
        .then((owner) => {
          if (this.cache.size >= this.maxEntries) this.cache.clear();
          this.cache.set(vault, { owner, at: this.now() });
          return owner;
        })
        .finally(() => this.inFlight.delete(vault));
      this.inFlight.set(vault, p);
    }
    return p;
  }
}
