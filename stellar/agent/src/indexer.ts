/**
 * Indexer for the read API: follows the chain's events and keeps the vault snapshot fresh.
 *
 * Events. Each ledger window is read in two steps. First the Signal Registry and the Vault Factory
 * by contract id (`signal_committed`, `vault_created`); a vault created in the window is added to
 * the factory index before the next step. Then the factory vaults' own events, by contract id:
 * `swap_authorized`, `deposited` and `withdrawn` (one topic filter each, in the same request). A
 * filter takes at most 5 contract ids and a request at most 5 filters, so 25 vaults per request.
 * Scans scoped to contracts are cheap for the RPC (about 0.2 s for 10,000 ledgers on Testnet). Past
 * `maxVaultsByContract` vaults the indexer instead asks for those events from any contract by
 * topic, which the RPC finds much more expensive (seconds per window, and refused as "request
 * exceeded processing limit threshold" above a few thousand ledgers), and keeps only events of
 * factory vaults, so a look-alike event from another contract is dropped either way.
 *
 * Deposits and withdrawals are the vault's `Deposited` and `Withdrawn` events, published by its
 * `deposit` and `withdraw` calls. A plain token transfer to the vault publishes no vault event and
 * is not counted.
 *
 * Back-fill. A data file migrated from schema 1 had read its ledgers without deposits and
 * withdrawals. Before the main cursor moves on, the indexer reads those ledgers once more for
 * `deposited` and `withdrawn` alone, from the file's first ledger or the oldest the RPC still keeps,
 * whichever is later, in the same windows and request budget. It is not caught up until that is
 * done, so the read API never serves a net deposited from half a history.
 *
 * Paging. The indexer reads explicit ledger windows `[nextLedger, end)`, so the RPC never scans
 * more than one window per request. A window starts at 10,000 ledgers; when the RPC refuses one as
 * too expensive (which on Testnet can take a minute to come back) the window is halved and that
 * size becomes its ceiling, so it is not tried again right away. The ceiling doubles after 20
 * windows in a row succeed. A page that comes back full is continued from the ledger of its last
 * event; a ledger that alone fills a page is read again on its own at the RPC's largest page. A
 * window's events are stored in id order once all of them are in, and events at or below the last
 * stored id are skipped, so nothing is stored twice or missed. Position and events are saved
 * together, every few seconds during a catch-up and after every poll.
 *
 * Window. On first run the indexer starts a minute's worth of ledgers above the oldest ledger the
 * RPC still keeps (about seven days on Testnet). If it was down longer than the RPC keeps events,
 * it records the ledgers it missed as a gap and carries on from the oldest one available.
 *
 * Fills. The vault event carries `min_amount_out`, not what the pool paid. The pool's output is
 * the swap transaction's return value, so each new swap is looked up with `getTransaction` in a
 * separate step that never holds up the event cursor. An output below `min_amount_out`, a failed
 * transaction or one the RPC no longer keeps leaves `amountOut` null.
 *
 * Errors back off exponentially up to a minute; `stop()` ends the loops and writes the store.
 */

import { rpc, scValToNative, xdr } from "@stellar/stellar-sdk";

import type { Deployment } from "@sigmax/stellar-client";

import { mapLimit } from "./concurrency.js";
import type { IndexStore, RunCounts, StoredOutcome, StoredTransfer } from "./index-store.js";
import { outcomeOf } from "./outcomes.js";
import type { Relay } from "./relay.js";
import type { VaultSnapshot } from "./vault-snapshot.js";

/** One event as the RPC returns it (`xdrFormat` base64). */
export interface RawEvent {
  id: string;
  ledger: number;
  ledgerClosedAt: string;
  contractId: string;
  txHash: string;
  topic?: string[];
  value: string;
}

export interface EventFilter {
  type?: "contract" | "system";
  contractIds?: string[];
  topics?: string[][];
}

/** The RPC calls the indexer makes. */
export interface IndexerRpc {
  /** Oldest and latest ledger the RPC keeps. */
  ledgers(): Promise<{ oldest: number; latest: number }>;
  /** Events in `[startLedger, endLedger)`, ascending, at most `limit`. */
  events(req: { startLedger: number; endLedger: number; filters: EventFilter[]; limit: number }): Promise<RawEvent[]>;
  /**
   * A transaction's outcome: `missing` when the RPC does not have it (not yet, or no longer),
   * otherwise whether it succeeded and its return value.
   */
  transaction(hash: string): Promise<{ status: "missing" } | { status: "success" | "failed"; returnValue?: xdr.ScVal }>;
  /** Close time of `ledger`, ISO-8601, or null when the RPC does not keep it. */
  ledgerTime(ledger: number): Promise<string | null>;
}

/** `IndexerRpc` over a Stellar RPC server. */
export function rpcIndexerSource(server: rpc.Server): IndexerRpc {
  return {
    async ledgers() {
      const h = await server.getHealth();
      return { oldest: h.oldestLedger, latest: h.latestLedger };
    },
    async events(req) {
      const res = await server._getEvents({
        startLedger: req.startLedger,
        endLedger: req.endLedger,
        filters: req.filters as rpc.Api.EventFilter[],
        limit: req.limit,
      });
      return res.events as RawEvent[];
    },
    async transaction(hash) {
      const tx = await server.getTransaction(hash);
      if (tx.status === rpc.Api.GetTransactionStatus.NOT_FOUND) return { status: "missing" };
      if (tx.status === rpc.Api.GetTransactionStatus.SUCCESS) return { status: "success", returnValue: tx.returnValue };
      return { status: "failed" };
    },
    async ledgerTime(ledger) {
      const res = await server._getLedgers({ startLedger: ledger, pagination: { limit: 1 } });
      const l = res.ledgers[0];
      if (!l || l.sequence !== ledger) return null;
      return new Date(Number(l.ledgerCloseTime) * 1000).toISOString();
    },
  };
}

export interface IndexerOptions {
  /** Pause between polls once caught up, in ms (default 5 s, about one ledger). */
  pollIntervalMs?: number;
  /** How often the vault snapshot is read again, in ms (default 2 minutes). */
  snapshotIntervalMs?: number;
  /** Largest ledger window per request (default 10,000). */
  maxWindow?: number;
  /** Smallest window the indexer halves down to before it gives up on a tick (default 50). */
  minWindow?: number;
  /**
   * Most factory vaults whose swaps are read by contract id (default 500, 20 requests a window);
   * with more, swaps are read by topic from any contract.
   */
  maxVaultsByContract?: number;
  /** Events per page (default 1,000; the RPC allows up to 10,000). */
  pageLimit?: number;
  /** Ledgers kept above the RPC's oldest ledger when starting there, as it moves on meanwhile (default 12). */
  startMargin?: number;
  /** Most requests one tick makes before it yields (default 200). */
  maxRequestsPerTick?: number;
  /** Transactions looked up per tick, 4 at a time (default 100). */
  fillsPerTick?: number;
  /** Lookups before a swap's output is given up as unknown (default 3). */
  fillTries?: number;
  /** Longest pause after errors, in ms (default 60 s). */
  maxBackoffMs?: number;
  log?: (line: string) => void;
}

/** `getTransaction` calls in flight while looking up fills. */
const FILL_CONCURRENCY = 4;

/** Longest a catch-up runs without writing the data file, in ms. */
const SAVE_EVERY_MS = 5_000;

/** Largest page the RPC serves. */
const MAX_PAGE_LIMIT = 10_000;

const sym = (name: string) => xdr.ScVal.scvSymbol(name).toXDR("base64");
const SWAP_AUTHORIZED = sym("swap_authorized");
const DEPOSITED = sym("deposited");
const WITHDRAWN = sym("withdrawn");
const VAULT_CREATED = sym("vault_created");
/** Topic filters for deposits and withdrawals: the event name and the token. */
const TRANSFER_TOPICS = [
  [DEPOSITED, "*"],
  [WITHDRAWN, "*"],
];
/** Topic filters for every vault event the indexer keeps: the RPC matches the segment count exactly. */
const VAULT_TOPICS = [[SWAP_AUTHORIZED, "*", "*"], ...TRANSFER_TOPICS];
const VAULT_EVENTS = new Set([SWAP_AUTHORIZED, DEPOSITED, WITHDRAWN]);
const decode = (b64: string): unknown => scValToNative(xdr.ScVal.fromXDR(b64, "base64"));
const hex = (v: unknown) => Buffer.from(v as Uint8Array).toString("hex");
const byId = (a: RawEvent, b: RawEvent) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** A decoded `Deposited` or `Withdrawn` event as stored. */
function transferOf(e: RawEvent, name: "deposited" | "withdrawn", value: Record<string, unknown>): StoredTransfer {
  const deposit = name === "deposited";
  return {
    id: e.id,
    vault: e.contractId,
    kind: deposit ? "deposit" : "withdraw",
    token: String(decode(e.topic![1]!)),
    account: String(deposit ? value.from : value.to),
    amount: BigInt(value.amount as bigint).toString(),
    ledger: e.ledger,
    at: e.ledgerClosedAt,
    tx: e.txHash,
  };
}

const messageOf = (e: unknown) =>
  e instanceof Error ? e.message : typeof e === "object" && e !== null && "message" in e ? String((e as { message: unknown }).message) : String(e);

/** The RPC refused a request as too expensive: retry it over fewer ledgers. */
function isTooBig(e: unknown): boolean {
  const code = typeof e === "object" && e !== null ? (e as { code?: unknown }).code : undefined;
  return code === -32001 || /processing limit/i.test(messageOf(e));
}

export class Indexer {
  /** The Signal Registry and the Vault Factory, by contract id. */
  private readonly own: EventFilter;
  private window: number;
  /** Largest window since the RPC last refused one as too expensive. */
  private ceiling: number;
  /** Windows read in a row since the last refusal. */
  private streak = 0;
  private savedAt = 0;
  /** Vaults named by the factory's `VaultCreated` events, which may be ahead of its index reads. */
  private readonly created = new Set<string>();
  private failures = 0;
  /** True while the loops run (between `start` and `stop`). */
  private running = false;
  /** Set by `stop`: a tick under way stops after the request in flight. */
  private stopped = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private snapshotTimer: ReturnType<typeof setTimeout> | undefined;
  private ticking: Promise<void> = Promise.resolve();
  private snapshotting: Promise<void> = Promise.resolve();
  private readonly opts: Required<Omit<IndexerOptions, "log">>;
  private readonly log: (line: string) => void;
  /** Latest ledger the RPC reported at the last poll. */
  latestLedger: number | null = null;
  oldestLedger: number | null = null;
  /** True once the indexer has read up to the RPC's latest ledger at least once. */
  caughtUp = false;
  lastError: string | null = null;

  constructor(
    deployment: Pick<Deployment, "contracts">,
    private readonly rpc: IndexerRpc,
    private readonly store: IndexStore,
    private readonly snapshot: VaultSnapshot,
    private readonly relay?: Pick<Relay, "list">,
    opts: IndexerOptions = {},
  ) {
    this.own = { type: "contract", contractIds: [deployment.contracts.signalRegistry, deployment.contracts.vaultFactory] };
    this.opts = {
      pollIntervalMs: opts.pollIntervalMs ?? 5_000,
      snapshotIntervalMs: opts.snapshotIntervalMs ?? 120_000,
      maxWindow: opts.maxWindow ?? 10_000,
      maxVaultsByContract: opts.maxVaultsByContract ?? 500,
      minWindow: opts.minWindow ?? 50,
      pageLimit: opts.pageLimit ?? 1_000,
      startMargin: opts.startMargin ?? 12,
      maxRequestsPerTick: opts.maxRequestsPerTick ?? 200,
      fillsPerTick: opts.fillsPerTick ?? 100,
      fillTries: opts.fillTries ?? 3,
      maxBackoffMs: opts.maxBackoffMs ?? 60_000,
    };
    this.window = this.opts.maxWindow;
    this.ceiling = this.opts.maxWindow;
    this.log = opts.log ?? ((line) => console.log(line));
  }

  /** True when both the events and the snapshot have been read once: the read API serves from then on. */
  get ready(): boolean {
    return this.caughtUp && this.snapshot.state.at !== null;
  }

  /** Start polling events and refreshing the snapshot. */
  start(): void {
    if (this.running) return;
    this.running = true;
    this.stopped = false;
    this.schedule(0);
    this.scheduleSnapshot(0);
  }

  /**
   * Stop both loops and write the store. Waits up to `waitMs` for the request under way: an RPC
   * call cannot be cancelled, and one the RPC is about to refuse can take a minute. The store is
   * consistent at every await, so writing it while a request is still out loses nothing; that
   * window is read again after a restart and its events are skipped by id.
   */
  async stop(waitMs = 5_000): Promise<void> {
    this.running = false;
    this.stopped = true;
    clearTimeout(this.timer);
    clearTimeout(this.snapshotTimer);
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.all([this.ticking, this.snapshotting]),
      new Promise<void>((r) => (timer = setTimeout(r, waitMs))),
    ]);
    clearTimeout(timer);
    this.keepRuns();
    await this.store.save();
  }

  // -- event loop --------------------------------------------------------------------------

  private schedule(ms: number): void {
    if (!this.running) return;
    this.timer = setTimeout(() => {
      this.ticking = this.tick().then(
        (more) => {
          this.failures = 0;
          this.lastError = null;
          this.schedule(more ? 0 : this.opts.pollIntervalMs);
        },
        (e: unknown) => {
          this.failures++;
          this.lastError = messageOf(e);
          const wait = Math.min(this.opts.maxBackoffMs, this.opts.pollIntervalMs * 2 ** this.failures);
          this.log(`indexer: ${this.lastError}; retrying in ${Math.round(wait / 1000)} s`);
          this.schedule(wait);
        },
      );
    }, ms);
  }

  /**
   * One poll: read windows until caught up or out of requests for this tick, look up a few fills,
   * keep the relay's run counts, and save. Resolves true when there is more to read right away.
   */
  async tick(): Promise<boolean> {
    try {
      const { oldest, latest } = await this.rpc.ledgers();
      this.latestLedger = latest;
      this.oldestLedger = oldest;
      const floor = oldest + this.opts.startMargin;
      const saved = this.store.nextLedger;
      let next: number;
      if (saved === null) {
        next = Math.min(floor, latest);
        this.store.begin(next);
        this.log(`indexer: first run, reading from ledger ${next} (the oldest the RPC keeps is ${oldest})`);
      } else if (saved < oldest) {
        next = Math.min(floor, latest);
        this.log(`indexer: ledgers ${saved} to ${next - 1} are no longer kept by the RPC; recording a gap`);
        this.store.skip(saved, next);
      } else {
        next = saved;
      }

      const budget = { requests: 0 };
      const backfill = this.store.backfill;
      if (backfill) {
        const start = Math.max(this.store.historyFrom ?? backfill.until, floor);
        if (backfill.next === null) this.log(`indexer: back-filling deposits and withdrawals of ledgers ${start} to ${backfill.until - 1}`);
        this.store.startBackfill(start);
        await this.readWindows(this.store.backfill?.next ?? backfill.until, backfill.until, budget, async (from, end) => {
          await this.ingestBackfill(await this.readVaults(from, end, TRANSFER_TOPICS, () => budget.requests++));
          this.store.advanceBackfill(end);
        });
        if (!this.store.backfill) this.log(`indexer: back-fill done, ${this.store.transfers.length} deposits and withdrawals`);
      }
      await this.lookUpTransfersFrom();

      if (!this.store.backfill) {
        next = await this.readWindows(next, latest + 1, budget, async (from, end) => {
          await this.ingest(await this.readWindow(from, end, () => budget.requests++));
          this.store.advance(end);
        });
      }
      if (next > latest && !this.store.backfill && !this.caughtUp) {
        this.caughtUp = true;
        this.log(
          `indexer: caught up at ledger ${latest}: ${this.store.signals.length} signals, ${this.store.swaps.length} swaps, ` +
            `${this.store.transfers.length} deposits and withdrawals`,
        );
      }
      await this.fills();
      this.keepRuns();
      return (next <= latest || this.store.backfill !== null) && !this.stopped;
    } finally {
      await this.save();
    }
  }

  /**
   * Read `[from, until)` window by window with `read`, within the tick's request budget, halving
   * the window when the RPC finds a request too expensive. Returns the first ledger not read.
   */
  private async readWindows(
    from: number,
    until: number,
    budget: { requests: number },
    read: (start: number, end: number) => Promise<void>,
  ): Promise<number> {
    let next = from;
    while (next < until && budget.requests < this.opts.maxRequestsPerTick && !this.stopped) {
      const end = Math.min(next + this.window, until);
      try {
        await read(next, end);
      } catch (e) {
        if (!isTooBig(e) || this.window <= this.opts.minWindow) throw e;
        this.window = Math.max(this.opts.minWindow, Math.floor(this.window / 2));
        this.ceiling = this.window;
        this.streak = 0;
        continue;
      }
      next = end;
      if (++this.streak >= 20) {
        this.ceiling = Math.min(this.opts.maxWindow, this.ceiling * 2);
        this.streak = 0;
      }
      this.window = Math.min(this.ceiling, this.window * 2);
      // A long catch-up saves as it goes, so a restart does not read the same windows again.
      if (Date.now() - this.savedAt >= SAVE_EVERY_MS) await this.save();
    }
    return next;
  }

  /** Look up the close time of the first ledger with deposits and withdrawals, once; failures wait for the next poll. */
  private async lookUpTransfersFrom(): Promise<void> {
    const from = this.store.transfersFrom;
    if (from === null || this.store.transfersFromAt !== null || this.oldestLedger === null || from < this.oldestLedger) return;
    try {
      const at = await this.rpc.ledgerTime(from);
      if (at) this.store.setTransfersFromAt(at);
    } catch (e) {
      this.log(`indexer: close time of ledger ${from} not read: ${messageOf(e)}`);
    }
  }

  /**
   * Every event of the window `[start, end)`, in id order: registry and factory first, then the
   * swaps, deposits and withdrawals of the factory's vaults, including vaults the window created.
   */
  private async readWindow(start: number, end: number, count: () => void): Promise<RawEvent[]> {
    const own = await this.readAll(start, end, [this.own], count);
    // A vault created in this window is known from the factory's own event, even when the
    // factory index read below comes from an RPC node that has not seen it yet.
    let createdNow = false;
    for (const e of own) {
      if (e.topic?.[0] !== VAULT_CREATED || e.contractId !== this.contracts.vaultFactory) continue;
      try {
        this.created.add(String((decode(e.value) as Record<string, unknown>).vault));
        createdNow = true;
      } catch {
        // `ingest` logs the event that does not decode.
      }
    }
    if (createdNow) await this.snapshot.syncIndex();
    const swaps = await this.readVaults(start, end, VAULT_TOPICS, count);
    return [...own, ...swaps].sort(byId);
  }

  /**
   * The events matching `topics` that the factory's vaults published in `[start, end)`, in id
   * order: by contract id 25 vaults a request, or by topic from any contract past
   * `maxVaultsByContract` vaults (the caller keeps only factory vaults' events).
   */
  private async readVaults(start: number, end: number, topics: string[][], count: () => void): Promise<RawEvent[]> {
    if (this.snapshot.vaults.length === 0) await this.snapshot.syncIndex();
    const vaults = [...new Set([...this.snapshot.vaults, ...this.created])];
    const out: RawEvent[] = [];
    if (vaults.length > this.opts.maxVaultsByContract) {
      out.push(...(await this.readAll(start, end, [{ type: "contract", topics }], count)));
    } else {
      for (let i = 0; i < vaults.length; i += 25) {
        const filters: EventFilter[] = [];
        for (let j = i; j < Math.min(i + 25, vaults.length); j += 5) {
          filters.push({ type: "contract", contractIds: vaults.slice(j, Math.min(j + 5, i + 25)), topics });
        }
        out.push(...(await this.readAll(start, end, filters, count)));
      }
    }
    return out.sort(byId);
  }

  /** All events matching `filters` in `[start, end)`, page by page. */
  private async readAll(start: number, end: number, filters: EventFilter[], count: () => void): Promise<RawEvent[]> {
    const out = new Map<string, RawEvent>();
    let from = start;
    while (from < end) {
      count();
      const page = await this.rpc.events({ startLedger: from, endLedger: end, filters, limit: this.opts.pageLimit });
      for (const e of page) out.set(e.id, e);
      if (page.length < this.opts.pageLimit) break;
      const last = page[page.length - 1]!.ledger;
      if (last > from) {
        // The page may stop inside ledger `last`: read on from there; the map drops the overlap.
        from = last;
        continue;
      }
      // Ledger `from` alone fills a page: read it on its own at the largest page.
      count();
      const crowded = await this.rpc.events({ startLedger: from, endLedger: from + 1, filters, limit: MAX_PAGE_LIMIT });
      if (crowded.length >= MAX_PAGE_LIMIT) throw new Error(`more than ${MAX_PAGE_LIMIT} matching events in ledger ${from}`);
      for (const e of crowded) out.set(e.id, e);
      from += 1;
    }
    return [...out.values()];
  }

  private async save(): Promise<void> {
    this.savedAt = Date.now();
    await this.store.save().catch((e: unknown) => this.log(`indexer: data file not written: ${messageOf(e)}`));
  }

  /** Decode and store one page. An event that does not decode is logged and skipped, never retried. */
  private async ingest(events: RawEvent[]): Promise<void> {
    const fresh = events.filter((e) => !this.store.seen(e.id));
    if (fresh.length === 0) return;
    await this.syncForUnknownVaults(fresh);

    const { signalRegistry, vaultFactory } = this.contracts;
    for (const e of fresh) {
      try {
        const name = e.topic?.[0] ? decode(e.topic[0]) : undefined;
        const value = decode(e.value) as Record<string, unknown>;
        const base = { id: e.id, ledger: e.ledger, at: e.ledgerClosedAt, tx: e.txHash };
        if (name === "signal_committed" && e.contractId === signalRegistry) {
          this.store.addSignal({ ...base, leader: String(decode(e.topic![1]!)), commitment: hex(value.commitment), seq: Number(value.seq) });
        } else if (name === "vault_created" && e.contractId === vaultFactory) {
          this.store.addVault({
            ...base,
            owner: String(decode(e.topic![1]!)),
            leader: String(decode(e.topic![2]!)),
            vault: String(value.vault),
            index: Number(value.index),
          });
        } else if (name === "swap_authorized" && this.isVault(e.contractId)) {
          this.store.addSwap({
            ...base,
            vault: e.contractId,
            signal: hex(decode(e.topic![1]!)),
            leader: String(decode(e.topic![2]!)),
            pool: String(value.pool),
            tokenIn: String(value.token_in),
            tokenOut: String(value.token_out),
            amountIn: BigInt(value.amount_in as bigint).toString(),
            minOut: BigInt(value.min_amount_out as bigint).toString(),
            usdValue: BigInt(value.usd_value as bigint).toString(),
            amountOut: null,
            fillPending: true,
          });
        } else if ((name === "deposited" || name === "withdrawn") && this.isVault(e.contractId)) {
          this.store.addTransfer(transferOf(e, name, value));
        }
      } catch (err) {
        this.log(`indexer: event ${e.id} skipped, it does not decode: ${messageOf(err)}`);
      }
      this.store.passed(e.id);
    }
  }

  /** Store the deposits and withdrawals a back-fill window read; the store drops any it has. */
  private async ingestBackfill(events: RawEvent[]): Promise<void> {
    await this.syncForUnknownVaults(events);
    for (const e of events) {
      try {
        const name = e.topic?.[0] ? decode(e.topic[0]) : undefined;
        if ((name !== "deposited" && name !== "withdrawn") || !this.isVault(e.contractId)) continue;
        this.store.addTransfer(transferOf(e, name, decode(e.value) as Record<string, unknown>), true);
      } catch (err) {
        this.log(`indexer: event ${e.id} skipped, it does not decode: ${messageOf(err)}`);
      }
    }
  }

  /** Read by topic, a vault event may come from a vault the index has not read yet: read it once more. */
  private async syncForUnknownVaults(events: RawEvent[]): Promise<void> {
    if (events.some((e) => VAULT_EVENTS.has(e.topic?.[0] ?? "") && !this.isVault(e.contractId))) await this.snapshot.syncIndex();
  }

  /** A vault of the factory: in its index, or named by one of its `VaultCreated` events. */
  private isVault(contract: string): boolean {
    if (this.snapshot.isFactoryVault(contract) || this.created.has(contract)) return true;
    if (this.created.size < this.store.vaults.length) for (const v of this.store.vaults) this.created.add(v.vault);
    return this.created.has(contract);
  }

  private get contracts() {
    return { signalRegistry: this.own.contractIds![0]!, vaultFactory: this.own.contractIds![1]! };
  }

  /** Look up the output of swaps whose transaction has not been read yet, a few at a time. */
  private async fills(): Promise<void> {
    const swaps = this.store.pendingFills(this.opts.fillsPerTick);
    await mapLimit(swaps, FILL_CONCURRENCY, async (swap) => {
      if (this.stopped) return;
      try {
        const tx = await this.rpc.transaction(swap.tx);
        if (tx.status === "missing") {
          this.store.failFill(swap, this.opts.fillTries);
          return;
        }
        let out: string | null = null;
        if (tx.status === "success" && tx.returnValue) {
          const v = scValToNative(tx.returnValue) as unknown;
          if (typeof v === "bigint" && v >= BigInt(swap.minOut)) out = v.toString();
        }
        this.store.settleFill(swap, out);
      } catch (e) {
        this.log(`indexer: transaction ${swap.tx.slice(0, 12)}… not read: ${messageOf(e)}`);
        this.store.failFill(swap, this.opts.fillTries);
      }
    });
  }

  /**
   * Copy the per-vault counts and outcomes (status and reason code, never the reason's text) of
   * every run the relay finished into the store.
   */
  private keepRuns(): void {
    if (!this.relay) return;
    for (const job of this.relay.list(1_000)) {
      if (job.status !== "done" && job.status !== "partial") continue;
      const counts: RunCounts = { submitted: 0, skipped: 0, failed: 0 };
      const outcomes: Record<string, StoredOutcome> = {};
      const fallback = new Date(job.finishedAt ?? job.receivedAt).toISOString();
      for (const r of job.results) {
        counts[r.status]++;
        outcomes[r.vault] = { ...outcomeOf(r), at: r.at === undefined ? fallback : new Date(r.at).toISOString() };
      }
      this.store.setRun(job.commitment, counts);
      this.store.setOutcomes(job.commitment, outcomes);
    }
  }

  // -- snapshot loop -----------------------------------------------------------------------

  private scheduleSnapshot(ms: number): void {
    if (!this.running) return;
    this.snapshotTimer = setTimeout(() => {
      const leaders = new Set(this.store.signals.map((s) => s.leader));
      this.snapshotting = this.snapshot.refresh(leaders).then(
        () => this.scheduleSnapshot(this.opts.snapshotIntervalMs),
        (e: unknown) => {
          this.log(`indexer: vault snapshot not refreshed: ${messageOf(e)}`);
          this.scheduleSnapshot(Math.min(this.opts.snapshotIntervalMs, 30_000));
        },
      );
    }, ms);
  }
}
