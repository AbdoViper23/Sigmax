/**
 * The read API's event history: signals committed, vaults created and swaps authorized, as the
 * indexer decoded them from `getEvents`, plus the indexer's position in the ledger.
 *
 * Stellar RPC keeps about seven days of events, so the store is written to a JSON file and loaded
 * at start: history outlives the RPC's window and the relay's restarts. A write goes to a temporary
 * file in the same directory and is renamed over the old one, so a crash mid-write leaves the
 * previous file whole. The file is stamped with the network and the registry and factory addresses;
 * a file written for another deployment is ignored and replaced.
 *
 * Memory is bounded: each list keeps its newest `max*` items. Counters that the read API reports
 * as totals (trades per leader) are kept apart from the lists, so trimming old items changes the
 * lists only, never those totals.
 */

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

/** Bumped when the file's shape changes; a file of another version is ignored. */
export const STORE_SCHEMA = 1;

export interface StoredSignal {
  /** `getEvents` id: TOID and event index, fixed width, ascending in ledger order. */
  id: string;
  commitment: string;
  leader: string;
  seq: number;
  ledger: number;
  /** Ledger close time, ISO-8601. */
  at: string;
  tx: string;
}

export interface StoredVault {
  id: string;
  vault: string;
  /** Owner and leader when the vault was created; both can change later. */
  owner: string;
  leader: string;
  index: number;
  ledger: number;
  at: string;
  tx: string;
}

export interface StoredSwap {
  id: string;
  vault: string;
  /** Signal commitment, lowercase hex. */
  signal: string;
  /** The signal's leader, from the event topic. */
  leader: string;
  pool: string;
  tokenIn: string;
  tokenOut: string;
  /** Base units of `tokenIn`. */
  amountIn: string;
  /** Base units of `tokenOut`: the least the vault accepted. */
  minOut: string;
  /** Base units of `tokenOut` the pool paid out, from the transaction's return value; null when unknown. */
  amountOut: string | null;
  /** True while the transaction has not been looked up yet. */
  fillPending?: boolean;
  /** Failed lookups so far. */
  fillTries?: number;
  /** USD value of `amountIn` the vault computed, 7 decimals. */
  usdValue: string;
  ledger: number;
  at: string;
  tx: string;
}

/** A stretch of ledgers the indexer never read (the relay was down longer than the RPC's window). */
export interface Gap {
  fromLedger: number;
  toLedger: number;
}

/** How one signal's run went, from the relay's own job. */
export interface RunCounts {
  submitted: number;
  skipped: number;
  failed: number;
}

export interface StoreStamp {
  network: string;
  signalRegistry: string;
  vaultFactory: string;
}

interface StoreFile extends StoreStamp {
  schema: number;
  /** First ledger the indexer read, or null before it read any. */
  historyFrom: number | null;
  /** Next ledger to read, or null before the first read. */
  nextLedger: number | null;
  /** Id of the last event stored; events at or below it are duplicates. */
  lastEventId: string | null;
  signals: StoredSignal[];
  vaults: StoredVault[];
  swaps: StoredSwap[];
  /** Swaps ever stored per leader, trimmed ones included. */
  swapsByLeader: Record<string, number>;
  /** Signals ever stored per leader, trimmed ones included. */
  signalsByLeader: Record<string, number>;
  runs: Record<string, RunCounts>;
  gaps: Gap[];
}

export interface StoreLimits {
  maxSignals?: number;
  maxVaults?: number;
  maxSwaps?: number;
}

const MAX_GAPS = 50;

export class IndexStore {
  private data: StoreFile;
  /** Ids of the events in the lists, for the dedupe check beside `lastEventId`. */
  private ids = new Set<string>();
  private dirty = false;
  private saving: Promise<void> = Promise.resolve();
  /** Increases on every change, so readers can cache what they computed from the store. */
  version = 0;
  private readonly maxSignals: number;
  private readonly maxVaults: number;
  private readonly maxSwaps: number;

  constructor(
    private readonly stamp: StoreStamp,
    private readonly file?: string,
    limits: StoreLimits = {},
  ) {
    this.data = empty(stamp);
    this.maxSignals = limits.maxSignals ?? 10_000;
    this.maxVaults = limits.maxVaults ?? 10_000;
    this.maxSwaps = limits.maxSwaps ?? 25_000;
  }

  /**
   * Load the file, if there is one for this deployment. Returns what happened, for the log. A file
   * that cannot be parsed or belongs to another deployment is left alone until the next save.
   */
  async load(): Promise<string> {
    if (!this.file) return "no data file";
    let raw: string;
    try {
      raw = await readFile(this.file, "utf-8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return "no data file yet";
      throw e;
    }
    let parsed: StoreFile;
    try {
      parsed = JSON.parse(raw) as StoreFile;
    } catch {
      return "data file is not JSON; starting fresh";
    }
    if (
      parsed.schema !== STORE_SCHEMA ||
      parsed.network !== this.stamp.network ||
      parsed.signalRegistry !== this.stamp.signalRegistry ||
      parsed.vaultFactory !== this.stamp.vaultFactory
    ) {
      return "data file is for another deployment or schema; starting fresh";
    }
    this.data = { ...empty(this.stamp), ...parsed };
    this.ids = new Set([...this.data.signals, ...this.data.vaults, ...this.data.swaps].map((e) => e.id));
    this.version++;
    return `loaded ${this.data.signals.length} signals, ${this.data.vaults.length} vaults, ${this.data.swaps.length} swaps; next ledger ${this.data.nextLedger}`;
  }

  /** Write the file if anything changed since the last write. Writes never overlap. */
  save(): Promise<void> {
    const run = this.saving.then(async () => {
      if (!this.file || !this.dirty) return;
      this.dirty = false;
      const body = JSON.stringify(this.data);
      const dir = dirname(this.file);
      await mkdir(dir, { recursive: true });
      const tmp = join(dir, `.${basename(this.file)}.${process.pid}.tmp`);
      try {
        await writeFile(tmp, body, { mode: 0o600 });
        await rename(tmp, this.file);
      } catch (e) {
        this.dirty = true;
        throw e;
      }
    });
    this.saving = run.catch(() => undefined);
    return run;
  }

  // -- position ----------------------------------------------------------------------------

  get nextLedger(): number | null {
    return this.data.nextLedger;
  }

  get historyFrom(): number | null {
    return this.data.historyFrom;
  }

  get lastEventId(): string | null {
    return this.data.lastEventId;
  }

  get gaps(): readonly Gap[] {
    return this.data.gaps;
  }

  /** Move the position on: every ledger before `ledger` has been read. */
  advance(ledger: number): void {
    if (this.data.historyFrom === null) this.data.historyFrom = this.data.nextLedger ?? ledger;
    if (ledger !== this.data.nextLedger) {
      this.data.nextLedger = ledger;
      this.touch();
    }
  }

  /** Start reading at `ledger` before anything was read. */
  begin(ledger: number): void {
    this.data.nextLedger = ledger;
    this.data.historyFrom = ledger;
    this.touch();
  }

  /** Record that ledgers `fromLedger` up to (not including) `toLedger` were never read, and skip them. */
  skip(fromLedger: number, toLedger: number): void {
    this.data.gaps.push({ fromLedger, toLedger });
    if (this.data.gaps.length > MAX_GAPS) this.data.gaps.splice(0, this.data.gaps.length - MAX_GAPS);
    this.data.nextLedger = toLedger;
    this.touch();
  }

  // -- events ------------------------------------------------------------------------------

  /** True when an event with this id was stored before. */
  seen(id: string): boolean {
    return (this.data.lastEventId !== null && id <= this.data.lastEventId) || this.ids.has(id);
  }

  /** Note that every event up to `id` has been looked at, stored or not. */
  passed(id: string): void {
    if (this.data.lastEventId === null || id > this.data.lastEventId) {
      this.data.lastEventId = id;
      this.touch();
    }
  }

  addSignal(s: StoredSignal): boolean {
    if (this.seen(s.id)) return false;
    this.data.signals.push(s);
    this.data.signalsByLeader[s.leader] = (this.data.signalsByLeader[s.leader] ?? 0) + 1;
    this.added(s.id);
    this.trim(this.data.signals, this.maxSignals, (gone) => delete this.data.runs[gone.commitment]);
    return true;
  }

  addVault(v: StoredVault): boolean {
    if (this.seen(v.id)) return false;
    this.data.vaults.push(v);
    this.added(v.id);
    this.trim(this.data.vaults, this.maxVaults);
    return true;
  }

  addSwap(s: StoredSwap): boolean {
    if (this.seen(s.id)) return false;
    this.data.swaps.push(s);
    this.data.swapsByLeader[s.leader] = (this.data.swapsByLeader[s.leader] ?? 0) + 1;
    this.added(s.id);
    this.trim(this.data.swaps, this.maxSwaps);
    return true;
  }

  /** Swaps whose transaction has not been looked up yet, oldest first. */
  pendingFills(limit: number): StoredSwap[] {
    return this.data.swaps.filter((s) => s.fillPending).slice(0, limit);
  }

  /** Record the outcome of a fill lookup: the output, or null for "unknown for good". */
  settleFill(swap: StoredSwap, amountOut: string | null): void {
    swap.amountOut = amountOut;
    delete swap.fillPending;
    delete swap.fillTries;
    this.touch();
  }

  /** Count a failed fill lookup; after `maxTries` the output stays unknown. */
  failFill(swap: StoredSwap, maxTries: number): void {
    swap.fillTries = (swap.fillTries ?? 0) + 1;
    if (swap.fillTries >= maxTries) this.settleFill(swap, null);
    else this.touch();
  }

  /** Keep the counts of a run the relay finished, for signals in the store. */
  setRun(commitment: string, counts: RunCounts): void {
    const old = this.data.runs[commitment];
    if (old && old.submitted === counts.submitted && old.skipped === counts.skipped && old.failed === counts.failed) return;
    if (!this.data.signals.some((s) => s.commitment === commitment)) return;
    this.data.runs[commitment] = counts;
    this.touch();
  }

  // -- reads -------------------------------------------------------------------------------

  get signals(): readonly StoredSignal[] {
    return this.data.signals;
  }

  get vaults(): readonly StoredVault[] {
    return this.data.vaults;
  }

  get swaps(): readonly StoredSwap[] {
    return this.data.swaps;
  }

  run(commitment: string): RunCounts | undefined {
    return this.data.runs[commitment];
  }

  swapsOf(leader: string): number {
    return this.data.swapsByLeader[leader] ?? 0;
  }

  signalsOf(leader: string): number {
    return this.data.signalsByLeader[leader] ?? 0;
  }

  // -- internals ---------------------------------------------------------------------------

  private added(id: string): void {
    this.ids.add(id);
    this.passed(id);
    this.touch();
  }

  private trim<T extends { id: string }>(list: T[], max: number, onDrop?: (item: T) => void): void {
    if (list.length <= max) return;
    for (const gone of list.splice(0, list.length - max)) {
      this.ids.delete(gone.id);
      onDrop?.(gone);
    }
  }

  private touch(): void {
    this.dirty = true;
    this.version++;
  }
}

function empty(stamp: StoreStamp): StoreFile {
  return {
    schema: STORE_SCHEMA,
    ...stamp,
    historyFrom: null,
    nextLedger: null,
    lastEventId: null,
    signals: [],
    vaults: [],
    swaps: [],
    swapsByLeader: {},
    signalsByLeader: {},
    runs: {},
    gaps: [],
  };
}
