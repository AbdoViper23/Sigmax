/**
 * The read API's event history: signals committed, vaults created, swaps authorized and the
 * vaults' deposits and withdrawals, as the indexer decoded them from `getEvents`, plus the indexer's
 * position in the ledger.
 *
 * Stellar RPC keeps about seven days of events, so the store is written to a JSON file and loaded
 * at start: history outlives the RPC's window and the relay's restarts. A write goes to a temporary
 * file in the same directory and is renamed over the old one, so a crash mid-write leaves the
 * previous file whole. The file is stamped with the network and the registry and factory addresses;
 * a file written for another deployment is ignored and replaced.
 *
 * Memory is bounded: each list keeps its newest `max*` items. Counters that the read API reports
 * as totals (trades per leader, net deposited per vault and token) are kept apart from the lists,
 * so trimming old items changes the lists only, never those totals.
 *
 * Schema 2 added deposits and withdrawals. A schema 1 file for the same deployment is kept whole
 * and migrated: its signals, vaults, swaps and position stay, and the ledgers it had already read
 * are read once more for deposits and withdrawals only (the back-fill), from the oldest ledger the
 * RPC still keeps or the file's first ledger, whichever is later. `transfersFrom` is the first
 * ledger whose deposits and withdrawals are indexed; it can be later than `historyFrom`.
 *
 * Schema 3 added per-vault outcomes (`outcomes`): for each signal this relay ran, each vault's
 * status and reason code (`outcomes.ts`), never the reason's text. A schema 1 or 2 file is kept
 * whole and migrated with no outcomes: signals run before then simply have none.
 *
 * Schema 4 added the owners' exits (`ownerExits`): a vault owner's withdrawal of a trade's asset and
 * the sale of it from the owner's wallet, as `exits.ts` verified both on-chain. They are not events
 * the indexer reads (the sale is the owner's own swap, outside the vault), so they cannot be read
 * again: they are kept apart from the event lists, the newest 25,000 (`maxOwnerExits`). An older
 * file is migrated with none.
 */

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import type { OutcomeStatus, ReasonCode } from "./outcomes.js";

/** Bumped when the file's shape changes. A schema 1, 2 or 3 file is migrated; a file of any other version is ignored. */
export const STORE_SCHEMA = 4;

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

/** A vault's `Deposited` or `Withdrawn` event: a `deposit` or `withdraw` call, never a plain transfer. */
export interface StoredTransfer {
  id: string;
  vault: string;
  kind: "deposit" | "withdraw";
  token: string;
  /** `from` of a deposit, `to` of a withdrawal. */
  account: string;
  /** Base units of `token`, positive. */
  amount: string;
  ledger: number;
  at: string;
  tx: string;
}

/**
 * Ledgers read again for deposits and withdrawals after a schema 1 file was migrated. `next` is
 * null until the indexer has asked the RPC how far back it keeps events.
 */
export interface Backfill {
  next: number | null;
  /** First ledger the main cursor read with deposits and withdrawals included. */
  until: number;
  /** Id of the last back-filled event looked at. */
  lastId: string | null;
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

/** One vault's outcome of one signal this relay ran. */
export interface StoredOutcome {
  status: OutcomeStatus;
  /** Null for `copied`. */
  reason: ReasonCode | null;
  /** When the relay recorded it, ISO-8601. */
  at: string;
}

/**
 * A vault owner's exit from a trade, verified on-chain (`exits.ts`): the owner's `withdraw` of the
 * asset from the vault, then the owner's sale of it through the vault's allowlisted pool for the
 * vault's funding asset, from the owner's wallet. Amounts are base-unit integer strings.
 */
export interface OwnerExit {
  vault: string;
  /** The vault's owner who withdrew and sold (the withdrawal's `to` and the sale's `user`). */
  owner: string;
  asset: string;
  fundingAsset: string;
  /** The allowlisted pool the sale went through. */
  pool: string;
  withdrawTx: string;
  withdrawLedger: number;
  /** Close time of the withdrawal's ledger, ISO-8601. */
  withdrawAt: string;
  /** Base units of `asset` the withdrawal took out. */
  withdrawn: string;
  saleTx: string;
  saleLedger: number;
  saleAt: string;
  /** Base units of `asset` the sale sold, at most `withdrawn`. */
  sold: string;
  /** Base units of `fundingAsset` the pool paid the owner. */
  received: string;
  /** When the relay recorded it, ISO-8601. */
  recordedAt: string;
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
  transfers: StoredTransfer[];
  /** Vault -> token -> deposited minus withdrawn, base units, trimmed transfers included. */
  netByVault: Record<string, Record<string, string>>;
  /** First ledger whose deposits and withdrawals are indexed, or null before any was read. */
  transfersFrom: number | null;
  /** Close time of `transfersFrom`, ISO-8601, once looked up. */
  transfersFromAt: string | null;
  backfill: Backfill | null;
  /** Swaps ever stored per leader, trimmed ones included. */
  swapsByLeader: Record<string, number>;
  /** Signals ever stored per leader, trimmed ones included. */
  signalsByLeader: Record<string, number>;
  runs: Record<string, RunCounts>;
  /** Commitment -> vault -> outcome, for signals in `signals` this relay ran (schema 3). */
  outcomes: Record<string, Record<string, StoredOutcome>>;
  /** Owners' verified exits, oldest recorded first (schema 4). */
  ownerExits: OwnerExit[];
  gaps: Gap[];
}

export interface StoreLimits {
  maxSignals?: number;
  maxVaults?: number;
  maxSwaps?: number;
  maxTransfers?: number;
  maxOwnerExits?: number;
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
  private readonly maxTransfers: number;
  private readonly maxOwnerExits: number;

  constructor(
    private readonly stamp: StoreStamp,
    private readonly file?: string,
    limits: StoreLimits = {},
  ) {
    this.data = empty(stamp);
    this.maxSignals = limits.maxSignals ?? 10_000;
    this.maxVaults = limits.maxVaults ?? 10_000;
    this.maxSwaps = limits.maxSwaps ?? 25_000;
    this.maxTransfers = limits.maxTransfers ?? 25_000;
    this.maxOwnerExits = limits.maxOwnerExits ?? 25_000;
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
      (parsed.schema !== STORE_SCHEMA && parsed.schema !== 1 && parsed.schema !== 2 && parsed.schema !== 3) ||
      parsed.network !== this.stamp.network ||
      parsed.signalRegistry !== this.stamp.signalRegistry ||
      parsed.vaultFactory !== this.stamp.vaultFactory
    ) {
      return "data file is for another deployment or schema; starting fresh";
    }
    let migrated = "";
    if (parsed.schema === 1) {
      // Schema 1 had no deposits or withdrawals: keep everything, and read the ledgers it had read
      // once more for those alone. Where the back-fill starts is settled at the first poll.
      parsed = {
        ...parsed,
        schema: 2,
        transfers: [],
        netByVault: {},
        transfersFrom: null,
        transfersFromAt: null,
        backfill: parsed.nextLedger === null ? null : { next: null, until: parsed.nextLedger, lastId: null },
      };
      migrated = "; migrated from schema 1, deposits and withdrawals to be back-filled";
    }
    if (parsed.schema === 2) {
      // Schema 2 had no per-vault outcomes: keep everything; signals run before have none.
      parsed = { ...parsed, schema: 3, outcomes: {} };
      migrated += `${migrated ? "; then" : "; migrated"} from schema 2, per-vault outcomes kept from now on`;
    }
    if (parsed.schema === 3) {
      // Schema 3 had no owners' exits: keep everything; none was recorded before.
      parsed = { ...parsed, schema: STORE_SCHEMA, ownerExits: [] };
      migrated += `${migrated ? "; then" : "; migrated"} from schema 3, owners' exits kept from now on`;
    }
    this.data = { ...empty(this.stamp), ...parsed };
    this.ids = new Set([...this.data.signals, ...this.data.vaults, ...this.data.swaps, ...this.data.transfers].map((e) => e.id));
    this.version++;
    if (migrated) this.dirty = true;
    return (
      `loaded ${this.data.signals.length} signals, ${this.data.vaults.length} vaults, ${this.data.swaps.length} swaps, ` +
      `${this.data.transfers.length} deposits and withdrawals, ${Object.keys(this.data.outcomes).length} signals with per-vault outcomes, ` +
      `${this.data.ownerExits.length} owners' exits; ` +
      `next ledger ${this.data.nextLedger}${migrated}`
    );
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
    this.data.transfersFrom = ledger;
    this.data.transfersFromAt = null;
    this.data.backfill = null;
    this.touch();
  }

  get transfersFrom(): number | null {
    return this.data.transfersFrom;
  }

  get transfersFromAt(): string | null {
    return this.data.transfersFromAt;
  }

  setTransfersFromAt(at: string): void {
    this.data.transfersFromAt = at;
    this.touch();
  }

  /** The back-fill still to read after a migration, or null when there is none. */
  get backfill(): Readonly<Backfill> | null {
    return this.data.backfill;
  }

  /**
   * Make sure the back-fill reads from `ledger` at the earliest: where it starts the first time,
   * and later only when the RPC no longer keeps the ledgers it was about to read. Either way
   * deposits and withdrawals count as indexed from there on (a vault created earlier is no longer
   * complete). Ends the back-fill when there is nothing left to read.
   */
  startBackfill(ledger: number): void {
    const b = this.data.backfill;
    if (!b) return;
    const from = Math.min(Math.max(ledger, b.next ?? ledger), b.until);
    if (from === b.next) return;
    b.next = from;
    this.data.transfersFrom = from;
    this.data.transfersFromAt = null;
    if (from >= b.until) this.data.backfill = null;
    this.touch();
  }

  /** Every back-fill ledger before `ledger` has been read. */
  advanceBackfill(ledger: number): void {
    const b = this.data.backfill;
    if (!b) return;
    b.next = ledger;
    if (ledger >= b.until) this.data.backfill = null;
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
    this.trim(this.data.signals, this.maxSignals, (gone) => {
      delete this.data.runs[gone.commitment];
      delete this.data.outcomes[gone.commitment];
    });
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

  /**
   * Store a deposit or withdrawal and update the vault's net. Read by the main cursor it is a
   * duplicate at or below `lastEventId`; read by the back-fill (`backfill`), whose events all lie
   * below it, it is a duplicate when its id was stored or the back-fill already passed it. A
   * back-filled event is put in id order.
   */
  addTransfer(t: StoredTransfer, backfill = false): boolean {
    if (backfill) {
      const b = this.data.backfill;
      if (this.ids.has(t.id) || (b?.lastId != null && t.id <= b.lastId)) return false;
      if (b) b.lastId = t.id;
      let i = this.data.transfers.length;
      while (i > 0 && this.data.transfers[i - 1]!.id > t.id) i--;
      this.data.transfers.splice(i, 0, t);
      this.ids.add(t.id);
      this.touch();
    } else {
      if (this.seen(t.id)) return false;
      this.data.transfers.push(t);
      this.added(t.id);
    }
    const net = (this.data.netByVault[t.vault] ??= {});
    const delta = t.kind === "deposit" ? BigInt(t.amount) : -BigInt(t.amount);
    net[t.token] = (BigInt(net[t.token] ?? "0") + delta).toString();
    this.trim(this.data.transfers, this.maxTransfers);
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

  /**
   * Keep each vault's outcome of a run the relay finished, for signals in the store. Replaces the
   * signal's earlier outcomes whole (a re-run's job holds every vault's latest result). Writes
   * nothing when they are unchanged.
   */
  setOutcomes(commitment: string, outcomes: Record<string, StoredOutcome>): void {
    const old = this.data.outcomes[commitment];
    if (old && sameOutcomes(old, outcomes)) return;
    if (!this.data.signals.some((s) => s.commitment === commitment)) return;
    this.data.outcomes[commitment] = outcomes;
    this.touch();
  }

  /**
   * Keep an owner's verified exit. Returns the record already kept for its withdrawal or its sale,
   * if any (each transaction backs one exit only), else stores `e` and returns it.
   */
  addOwnerExit(e: OwnerExit): OwnerExit {
    const kept = this.ownerExitOf(e.withdrawTx, e.saleTx);
    if (kept) return kept;
    this.data.ownerExits.push(e);
    const over = this.data.ownerExits.length - this.maxOwnerExits;
    if (over > 0) this.data.ownerExits.splice(0, over);
    this.touch();
    return e;
  }

  /** The kept exit whose withdrawal is `withdrawTx` or whose sale is `saleTx`, if any. */
  ownerExitOf(withdrawTx: string, saleTx: string): OwnerExit | undefined {
    return this.data.ownerExits.find((x) => x.withdrawTx === withdrawTx || x.saleTx === saleTx || x.withdrawTx === saleTx || x.saleTx === withdrawTx);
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

  get transfers(): readonly StoredTransfer[] {
    return this.data.transfers;
  }

  /** A vault's deposited minus withdrawn per token, base units; empty when it has neither. */
  netOf(vault: string): Readonly<Record<string, string>> {
    return this.data.netByVault[vault] ?? {};
  }

  run(commitment: string): RunCounts | undefined {
    return this.data.runs[commitment];
  }

  /** Each vault's outcome of a signal this relay ran; undefined when none is kept. */
  outcomesOf(commitment: string): Readonly<Record<string, StoredOutcome>> | undefined {
    return this.data.outcomes[commitment];
  }

  /** Owners' verified exits, oldest recorded first. */
  get ownerExits(): readonly OwnerExit[] {
    return this.data.ownerExits;
  }

  /** Every kept outcome, by commitment then vault. */
  get outcomes(): Readonly<Record<string, Readonly<Record<string, StoredOutcome>>>> {
    return this.data.outcomes;
  }

  /**
   * Id of the oldest event still listed when older swaps or deposits and withdrawals were trimmed
   * (the later of the two lists' horizons), or null when nothing was trimmed: a vault's history
   * before it may be missing.
   */
  get trimHorizon(): string | null {
    let h: string | null = null;
    const total = Object.values(this.data.swapsByLeader).reduce((a, b) => a + b, 0);
    if (total > this.data.swaps.length && this.data.swaps[0]) h = this.data.swaps[0].id;
    const t = this.data.transfers[0];
    if (this.data.transfers.length >= this.maxTransfers && t && (h === null || t.id > h)) h = t.id;
    return h;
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
    transfers: [],
    netByVault: {},
    transfersFrom: null,
    transfersFromAt: null,
    backfill: null,
    swapsByLeader: {},
    signalsByLeader: {},
    runs: {},
    outcomes: {},
    ownerExits: [],
    gaps: [],
  };
}

function sameOutcomes(a: Record<string, StoredOutcome>, b: Record<string, StoredOutcome>): boolean {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((k) => {
    const x = a[k]!;
    const y = b[k];
    return y !== undefined && x.status === y.status && x.reason === y.reason && x.at === y.at;
  });
}
