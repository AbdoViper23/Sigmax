/**
 * Relay and relayer.
 *
 * Holds sealed signals (ciphertext only, never plaintext). A posted signal waits in a pending pool
 * until its commitment is on-chain. One poller watches that pool, so a commitment that never
 * arrives delays nobody else. A committed signal joins the execution queue: it is handed to the
 * enclave, and its vaults are served in three steps.
 *
 * 1. Screen: read every vault that follows the leader and has not traded the signal in an earlier
 *    run, and skip the ones the relayer does not serve or that already traded it on-chain.
 * 2. Plan: ask the enclave once (`/plan`, 200 vaults a request) to allocate the signal across the
 *    rest. The enclave sizes every vault, caps the signal's total by the pool's depth and by the
 *    tightest oracle band among them, and scales every vault by the same fraction when the total
 *    is over that budget. Vaults it skips get its reason in the job.
 * 3. Trade: the allocated vaults go in an order shuffled per signal with a cryptographic RNG, so no
 *    vault is always served first at the best price. For each, the relayer asks the enclave for a
 *    signed authorization under its own nonce (at most the allocation), checks the enclave signed
 *    the same payload this relayer will submit, and submits the swap, paying the fees. A failed
 *    attempt is tried again with a fresh read and a fresh authorization.
 *
 * If `/plan` fails (after asking again on a 502 or 503), the relay says so in its log and in the
 * job, and authorizes every screened vault one at a time in factory order, as before allocation
 * existed: the enclave still caps the signal's total by depth, first come first served.
 *
 * Swaps go out from the relayer's account one at a time, or, with channel accounts configured, up
 * to `maxInFlight` at once, each from a channel account of its own (`submission.ts`). Swaps in
 * flight together move the price for one another: the enclave's `min_out` is never loosened for
 * that, and a swap that misses it is a failed attempt like any other.
 *
 * The leader commits `sha256(ciphertext)` with the signal, so the relay knows which ciphertext is
 * the leader's. When the record appears, a ciphertext that does not match fails the job and is
 * dropped: it never reaches the enclave, and its slot in the pending pool is free again. Once the
 * record is known, a later post of that commitment with a ciphertext that does not match is refused
 * outright. So junk posted under a real commitment cannot keep the signal from running, and the
 * leader may post before or after committing. One delay remains: while junk posted first still
 * waits, the leader's own post returns that waiting job and its ciphertext is not kept; the leader
 * posts again once the job has failed (the web app and the demo re-post a failed job). Posts for
 * commitments that never land still hold a pending slot until their deadline; the rate limit and
 * `maxPending` bound that, as before.
 *
 * Trust: the relayer tells the enclave only which signal, which vault and which nonce. The enclave
 * reads the signal record, the ledger, the vault, the pools and the oracle from Stellar itself, so
 * the relayer cannot change what a trade is sized or priced from, and every vault re-checks the
 * authorization on-chain. What the relayer still controls is delivery: it sees each signed plan
 * before the chain does, it chooses when to ask (within the signal's age limit), and it can order,
 * delay or withhold submissions (docs/stellar/adr/0002-who-submits-the-swap.md).
 */

import { createHash, randomInt } from "node:crypto";

import { scValToNative } from "@stellar/stellar-sdk";

import {
  authPayload,
  isTransient,
  randomNonce,
  sleep,
  swapAuthEntry,
  swapInvocation,
  swapOperation,
  withRetry,
  type Chain,
  type SignalRecord,
  type SwapPlan,
  type VaultState,
} from "@sigmax/stellar-client";

import { mapLimit } from "./concurrency.js";
import { EnclaveError, PLAN_MAX_VAULTS, type AuthorizeInput, type EnclaveClient, type PlanResponse } from "./enclave.js";
import { AccountPool, shuffle, type SubmitAccount } from "./submission.js";
import { unsupportedReason } from "./supported.js";
import { VaultIndex } from "./vault-index.js";

/**
 * Most ledgers ahead of the relay's latest ledger an enclave-chosen signature expiration may be.
 * The enclave picks 20 ahead of the ledger it read; the rest is slack for RPC nodes that lag one
 * another. Anything further means the enclave or its RPC is off, and such a long-lived
 * authorization is not submitted.
 */
const MAX_SIGNATURE_LEDGERS = 30;

/**
 * `waiting-for-commit`: the commitment is not on-chain yet. `executing`: it is, and the signal is
 * queued or running. `done`: it ran and no vault failed (skipped vaults are fine). `partial`: it
 * ran, but at least one vault still failed after its attempts. `failed`: it could not run at all;
 * see the job's `error`.
 */
export type JobStatus = "waiting-for-commit" | "executing" | "done" | "partial" | "failed";

export interface VaultResult {
  vault: string;
  status: "submitted" | "skipped" | "failed";
  reason?: string;
  /** Attempts this result took (see `RelayOptions.vaultAttempts`). */
  attempts: number;
  tx?: string;
  tokenIn?: string;
  tokenOut?: string;
  amountIn?: string;
  minOut?: string;
  /** Output the pool's `swap` returned, in base units of `tokenOut` (absent if the RPC gave no return value). */
  amountOut?: string;
  /** Ledger the swap landed in. */
  ledger?: number;
  /** Position of the vault in this run's submission order, from 0; set for every vault the enclave was asked to authorize. */
  order?: number;
  /** Channel account that submitted the swap; absent when the relayer's own account did. */
  channel?: string;
  /** When the relay recorded this result (ms since the epoch). */
  at?: number;
}

/** How a signal's last run reached its vaults. */
export interface FanOut {
  /**
   * True when `/plan` allocated the signal and the vaults went in shuffled order; false when it
   * failed (see `planError`) and every vault was authorized one at a time in factory order.
   */
  planned: boolean;
  planError?: string;
  /** Each `/plan` request's per-pool budget (base units of the input token), one request per 200 vaults. */
  budgets: Record<string, string>[];
  /** How many vaults `/plan` skipped, by its reason. */
  planSkips: Record<string, number>;
  /** Most swaps the run had in flight at once. */
  maxInFlight: number;
}

export interface SignalJob {
  commitment: string;
  receivedAt: number;
  status: JobStatus;
  leader?: string;
  results: VaultResult[];
  error?: string;
  /** When the job last became `done`, `partial` or `failed` (ms since the epoch). */
  finishedAt?: number;
  /** How the last run reached its vaults; absent while no vault got that far. */
  fanOut?: FanOut;
}

export interface RelayOptions {
  /** How long a posted signal may wait for its leader's commit transaction, in ms (default 10 minutes). */
  commitTimeoutMs?: number;
  /** How often the commitments that are waiting are looked up on-chain, in ms (default 3 s). */
  pollIntervalMs?: number;
  /** Most signals that may wait for their commit at the same time (default 50). */
  maxPending?: number;
  /** How long a finished job stays in memory, in ms (default 24 hours). */
  retentionMs?: number;
  /** Attempts per vault per signal run, whatever made an attempt fail (default 3). */
  vaultAttempts?: number;
  /** Pause before a failed step is tried again, in ms, times the attempts made so far (default 1 s). */
  retryDelayMs?: number;
  /**
   * Tries to hand a signal to the enclave while it answers 409 (its RPC has not seen the commit
   * yet) or 502 (it could not read the chain), before the job fails (default 5).
   */
  signalAttempts?: number;
  /** Pause between those tries, in ms (default 2 s). */
  signalRetryDelayMs?: number;
  /** RPC reads of one kind in flight: pending commitments, vault states, index entries (default 4). */
  readConcurrency?: number;
  /** How often the leader index reads every vault's leader again, in ms (default 10 minutes). */
  indexRefreshMs?: number;
  /**
   * Channel accounts that submit swaps in place of the relayer's account, one transaction each at
   * a time (default none: every swap from the relayer's account, one at a time).
   */
  channels?: SubmitAccount[];
  /** Most swaps in flight at once with channels, at most one per channel (default: one per channel). */
  maxInFlight?: number;
  /**
   * True for a leader Sigmax approved (`leaders.ts`). A committed signal of any other leader fails
   * with `LEADER_NOT_APPROVED` before the enclave sees it. The check is made when the commit is
   * found and again when the run reaches the front of the queue: a run already under way finishes,
   * a queued one of a leader removed meanwhile fails. Absent, every leader is served.
   */
  isApprovedLeader?: (leader: string) => boolean;
  /** Whole number from 0 to n - 1 that orders each signal's vaults (default `crypto.randomInt`). */
  randomInt?: (n: number) => number;
  log?: (line: string) => void;
}

/** Thrown by `accept` when `maxPending` signals already wait for their commit. HTTP maps it to 429. */
export class RelayBusyError extends Error {}

/** A posted signal whose commitment is not on-chain yet. */
interface Waiting {
  job: SignalJob;
  ciphertext: string;
  /** When the job fails if the commitment has still not appeared (ms since the epoch). */
  deadline: number;
}

/** A committed signal on its way through the execution queue. */
interface Run {
  job: SignalJob;
  record: SignalRecord;
  commitment: Uint8Array;
  ciphertext: string;
}

/** What is read from a vault before each attempt to trade it. */
interface VaultRead {
  state: VaultState;
  signalUsed: boolean;
}

const HEX32 = /^[0-9a-f]{64}$/;
const HEX = /^[0-9a-f]+$/;

/** Why a job failed when its ciphertext is not the one the leader committed. */
export const CIPHERTEXT_MISMATCH = "ciphertext does not match the hash the leader committed";
/** Why a job failed when its leader is not on the approved list. */
export const LEADER_NOT_APPROVED = "leader is not approved on Sigmax";

const normalizeHex = (s: string) => s.toLowerCase().replace(/^0x/, "");
/** Lowercase hex sha256 of the bytes `hex` encodes. */
const sha256Hex = (hex: string) => createHash("sha256").update(Buffer.from(hex, "hex")).digest("hex");
const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));
const shortId = (commitment: string) => `${commitment.slice(0, 12)}…`;

export class Relay {
  private readonly jobs = new Map<string, SignalJob>();
  /** Signals waiting for their commit, by commitment. */
  private readonly pending = new Map<string, Waiting>();
  /** Committed signals waiting for their turn: one signal runs at a time. */
  private readonly queue: Run[] = [];
  /** Ciphertexts of `partial` jobs, kept so a re-post can run the vaults that are left. */
  private readonly kept = new Map<string, string>();
  /** Ciphertext hash each on-chain record carries, by commitment, for jobs still in memory. */
  private readonly committedHashes = new Map<string, string>();
  private running = false;
  private polling = false;
  private pollTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly index: VaultIndex;
  private readonly log: (line: string) => void;
  private readonly commitTimeoutMs: number;
  private readonly pollIntervalMs: number;
  private readonly maxPending: number;
  private readonly retentionMs: number;
  private readonly vaultAttempts: number;
  private readonly retryDelayMs: number;
  private readonly signalAttempts: number;
  private readonly signalRetryDelayMs: number;
  private readonly readConcurrency: number;
  /** The accounts swaps are submitted from: the channels, or else the relayer's account alone. */
  private readonly accounts: AccountPool;
  private readonly channelled: boolean;
  private readonly maxInFlight: number;
  private readonly randomInt: (n: number) => number;
  private readonly isApprovedLeader: (leader: string) => boolean;

  constructor(
    private readonly chain: Chain,
    private readonly enclave: EnclaveClient,
    relayer: SubmitAccount,
    opts: RelayOptions = {},
  ) {
    this.log = opts.log ?? ((line) => console.log(line));
    this.commitTimeoutMs = opts.commitTimeoutMs ?? 10 * 60_000;
    this.pollIntervalMs = opts.pollIntervalMs ?? 3_000;
    this.maxPending = opts.maxPending ?? 50;
    this.retentionMs = opts.retentionMs ?? 24 * 3_600_000;
    this.vaultAttempts = Math.max(1, opts.vaultAttempts ?? 3);
    this.retryDelayMs = opts.retryDelayMs ?? 1_000;
    this.signalAttempts = Math.max(1, opts.signalAttempts ?? 5);
    this.signalRetryDelayMs = opts.signalRetryDelayMs ?? 2_000;
    this.readConcurrency = opts.readConcurrency ?? 4;
    const channels = opts.channels ?? [];
    this.channelled = channels.length > 0;
    this.accounts = new AccountPool(this.channelled ? channels : [relayer]);
    this.maxInFlight = this.channelled ? Math.max(1, Math.min(opts.maxInFlight ?? channels.length, channels.length)) : 1;
    this.randomInt = opts.randomInt ?? randomInt;
    this.isApprovedLeader = opts.isApprovedLeader ?? (() => true);
    this.index = new VaultIndex(chain, {
      refreshIntervalMs: opts.indexRefreshMs,
      concurrency: this.readConcurrency,
      log: this.log,
    });
  }

  /**
   * Take a sealed signal. It waits in the pending pool until its commitment is on-chain and never
   * holds up another signal while it waits.
   *
   * Posting a commitment the relay already has returns that job. If the job is `failed` or
   * `partial`, the post also runs it again, only for vaults that have not traded it: results of
   * vaults that did trade stay in the job. A `partial` job re-runs with the ciphertext the enclave
   * already accepted; a `failed` job kept none, so it uses the one posted now, which must match the
   * ciphertext hash on-chain when the record has been seen.
   *
   * Throws `RelayBusyError` when `maxPending` signals already wait for their commit.
   */
  accept(commitment: string, ciphertext: string): SignalJob {
    const c = normalizeHex(commitment);
    const ct = normalizeHex(ciphertext);
    if (!HEX32.test(c)) throw new Error("commitment must be 32 bytes of hex");
    if (!HEX.test(ct) || ct.length % 2 !== 0 || ct.length < 2 * (65 + 16 + 32)) throw new Error("ciphertext must be ECIES hex");
    if (ct.length > 2 * 8_192) throw new Error("ciphertext too large");

    this.prune();
    const existing = this.jobs.get(c);
    if (existing && existing.status !== "failed" && existing.status !== "partial") return existing;
    const committedHash = this.committedHashes.get(c);
    if (committedHash !== undefined && !this.kept.has(c) && sha256Hex(ct) !== committedHash) {
      throw new Error(CIPHERTEXT_MISMATCH);
    }
    if (this.pending.size >= this.maxPending) {
      throw new RelayBusyError("too many signals are waiting for their commit; try again shortly");
    }

    let job = existing;
    if (job) {
      job.status = "waiting-for-commit";
      job.error = undefined;
      job.finishedAt = undefined;
      job.results = job.results.filter((r) => r.status === "submitted");
    } else {
      job = { commitment: c, receivedAt: Date.now(), status: "waiting-for-commit", results: [] };
      this.jobs.set(c, job);
    }
    this.pending.set(c, { job, ciphertext: this.kept.get(c) ?? ct, deadline: Date.now() + this.commitTimeoutMs });
    this.kept.delete(c);
    this.schedulePoll(0);
    return job;
  }

  get(commitment: string): SignalJob | undefined {
    return this.jobs.get(normalizeHex(commitment));
  }

  list(limit = 50): SignalJob[] {
    return [...this.jobs.values()].sort((a, b) => b.receivedAt - a.receivedAt).slice(0, limit);
  }

  // -- pending pool -------------------------------------------------------------------------

  /**
   * Arrange the next look at the pending pool, unless one is arranged or under way. No timer
   * exists while nothing is pending, so an idle relay holds no handle.
   */
  private schedulePoll(delayMs: number): void {
    if (this.pollTimer !== undefined || this.polling || this.pending.size === 0) return;
    this.pollTimer = setTimeout(() => void this.poll(), delayMs);
  }

  /** Look up every pending commitment once, a few at a time, then arrange the next look. */
  private async poll(): Promise<void> {
    this.pollTimer = undefined;
    this.polling = true;
    try {
      await mapLimit([...this.pending], this.readConcurrency, ([c, waiting]) => this.checkCommit(c, waiting));
    } finally {
      this.polling = false;
      this.schedulePoll(this.pollIntervalMs);
    }
  }

  /**
   * Look for one pending commitment on-chain. If it is there, the ciphertext is the one the
   * leader committed and the leader is approved, the signal moves to the execution queue with its
   * record; another ciphertext, or a leader not approved, fails the job and the ciphertext is
   * dropped. If its deadline passed, the job fails. A dropped connection is not an answer, so the
   * signal keeps waiting. Never rejects: one commitment cannot stop the others.
   */
  private async checkCommit(c: string, { job, ciphertext, deadline }: Waiting): Promise<void> {
    const commitment = Buffer.from(c, "hex");
    let record: SignalRecord | null = null;
    try {
      record = await this.chain.signalRecord(commitment);
    } catch (e) {
      if (!isTransient(e)) {
        this.pending.delete(c);
        this.fail(job, messageOf(e));
        return;
      }
    }
    if (record) {
      this.pending.delete(c);
      this.committedHashes.set(c, record.ciphertextHash);
      if (sha256Hex(ciphertext) !== record.ciphertextHash) {
        this.fail(job, CIPHERTEXT_MISMATCH);
        return;
      }
      job.leader = record.leader;
      if (!this.isApprovedLeader(record.leader)) {
        this.fail(job, LEADER_NOT_APPROVED);
        return;
      }
      job.status = "executing";
      this.queue.push({ job, record, commitment, ciphertext });
      void this.drain();
    } else if (Date.now() > deadline) {
      this.pending.delete(c);
      this.fail(job, "commitment never appeared in the Signal Registry");
    }
  }

  /** End a job that could not run. Its ciphertext is not kept: a re-post carries it again. */
  private fail(job: SignalJob, error: string): void {
    job.status = "failed";
    job.error = error;
    job.finishedAt = Date.now();
    this.log(`signal ${shortId(job.commitment)} failed: ${error}`);
  }

  /** Forget jobs that finished more than `retentionMs` ago, so the job map cannot grow forever. */
  private prune(): void {
    const cutoff = Date.now() - this.retentionMs;
    for (const [c, job] of this.jobs) {
      if (job.finishedAt !== undefined && job.finishedAt < cutoff) {
        this.jobs.delete(c);
        this.kept.delete(c);
        this.committedHashes.delete(c);
      }
    }
  }

  // -- execution queue ----------------------------------------------------------------------

  /**
   * Run committed signals one at a time. Within a signal, swaps go out from the relayer's account
   * one by one, or from the channel accounts several at once.
   */
  private async drain(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      for (let run = this.queue.shift(); run !== undefined; run = this.queue.shift()) {
        const { job } = run;
        try {
          await this.process(run);
        } catch (e) {
          this.fail(job, messageOf(e));
          continue;
        }
        const failed = job.results.filter((r) => r.status === "failed").length;
        job.status = failed > 0 ? "partial" : "done";
        job.finishedAt = Date.now();
        if (failed > 0) {
          this.kept.set(job.commitment, run.ciphertext);
          this.log(`signal ${shortId(job.commitment)} partial: ${failed} of ${job.results.length} vaults failed`);
        }
      }
    } finally {
      this.running = false;
    }
  }

  /**
   * Hand the signal to the enclave, then serve every vault that follows the leader and has not
   * traded this signal in an earlier run: screen them, plan the signal across the ones left, and
   * trade the allocated vaults in shuffled order (see the file comment).
   */
  private async process(run: Run): Promise<void> {
    const { job, record } = run;
    // The leader may have been removed while the run waited in the queue.
    if (!this.isApprovedLeader(record.leader)) throw new Error(LEADER_NOT_APPROVED);
    job.fanOut = undefined;
    await this.submitSignal(run);
    this.log(`signal ${shortId(job.commitment)} from ${record.leader.slice(0, 8)}… accepted by the enclave`);

    const traded = new Set(job.results.filter((r) => r.status === "submitted").map((r) => r.vault));
    const followers = (await this.retryDropped(() => this.index.followers(record.leader))).filter((vault) => !traded.has(vault));
    const screened = await mapLimit(followers, this.readConcurrency, (vault) => this.screenVault(run, vault));
    const reads = new Map<string, VaultRead>();
    for (const s of screened) {
      if (s === null) continue;
      if ("result" in s) this.record(job, s.result);
      else reads.set(s.read.state.vault, s.read);
    }
    if (reads.size === 0) return;

    const eligible = [...reads.keys()];
    let order: string[];
    try {
      const planned = await this.plan(run, eligible);
      for (const result of planned.results) this.record(job, result);
      const planSkips: Record<string, number> = {};
      for (const r of planned.results) if (r.status === "skipped") planSkips[r.reason!] = (planSkips[r.reason!] ?? 0) + 1;
      job.fanOut = { planned: true, budgets: planned.budgets, planSkips, maxInFlight: this.maxInFlight };
      order = shuffle(planned.allocated, this.randomInt);
    } catch (e) {
      if (e instanceof EnclaveError && e.status === 401) throw e;
      const planError = messageOf(e);
      job.fanOut = { planned: false, planError, budgets: [], planSkips: {}, maxInFlight: 1 };
      this.log(`signal ${shortId(job.commitment)}: /plan failed (${planError}); authorizing every vault in turn, one at a time`);
      order = eligible;
    }
    await mapLimit(order, job.fanOut.maxInFlight, async (vault, i) => {
      const result = await this.executeVault(run, vault, i, reads.get(vault)!);
      if (result) this.record(job, result);
    });
  }

  /** Add a vault's result to its job and log it. */
  private record(job: SignalJob, result: VaultResult): void {
    result.at ??= Date.now();
    job.results.push(result);
    const { vault } = result;
    this.log(
      result.status === "submitted"
        ? `vault ${vault.slice(0, 8)}… swapped ${result.amountIn} ${result.tokenIn?.slice(0, 6)}… tx ${result.tx}` +
            (result.channel ? ` via channel ${result.channel.slice(0, 8)}…` : "")
        : `vault ${vault.slice(0, 8)}… ${result.status}: ${result.reason}`,
    );
  }

  /** Run a step that concerns the whole signal, trying again only after a dropped connection. */
  private retryDropped<T>(step: () => Promise<T>): Promise<T> {
    return withRetry(step, 3, this.retryDelayMs);
  }

  /**
   * Hand the signal's ciphertext to the enclave. The relay saw the commit on its own RPC, but the
   * enclave reads the record through its own, which may lag: a 409 (record not there yet) or a 502
   * (chain read failed) is tried again up to `signalAttempts` times, `signalRetryDelayMs` apart.
   * Any other refusal, and the last 409 or 502, is thrown.
   */
  private async submitSignal(run: Run): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.retryDropped(() => this.enclave.submitSignal(run.job.commitment, run.ciphertext));
      } catch (e) {
        const lagging = e instanceof EnclaveError && (e.status === 409 || e.status === 502);
        if (!lagging || attempt >= this.signalAttempts) throw e;
        await sleep(this.signalRetryDelayMs);
      }
    }
  }

  private async readVault(vault: string, commitment: Uint8Array): Promise<VaultRead> {
    const [state, signalUsed] = await Promise.all([this.chain.vaultState(vault), this.chain.isSignalUsed(vault, commitment)]);
    return { state, signalUsed };
  }

  /**
   * Read a vault and decide whether the enclave is asked about it, in up to `vaultAttempts` reads.
   * Returns the read to trade from, the vault's final result (a skip, or a failure after its last
   * read), or null for a vault that no longer follows the leader (it is not part of this signal).
   */
  private async screenVault(run: Run, vault: string): Promise<{ read: VaultRead } | { result: VaultResult } | null> {
    for (let attempt = 1; ; attempt++) {
      try {
        const read = await this.readVault(vault, run.commitment);
        const screened = this.screen(run, read);
        if (screened === undefined) return { read };
        return screened && { result: { ...screened, attempts: attempt } };
      } catch (e) {
        if (attempt >= this.vaultAttempts) return { result: { vault, status: "failed", reason: messageOf(e), attempts: attempt } };
        await sleep(this.retryDelayMs * attempt);
      }
    }
  }

  /**
   * What the relay's own read of a vault says: undefined to ask the enclave about it, null when it
   * no longer follows the signal's leader, or its skip when the relayer does not serve it or it
   * already traded the signal. The enclave reads the vault again itself.
   */
  private screen(run: Run, { state, signalUsed }: VaultRead): Omit<VaultResult, "attempts"> | null | undefined {
    const { vault } = state;
    if (state.policy.leader !== run.record.leader) return null;
    const unsupported = unsupportedReason(state, this.chain.deployment);
    if (unsupported) return { vault, status: "skipped", reason: unsupported };
    if (signalUsed) return { vault, status: "skipped", reason: "vault already traded this signal" };
    return undefined;
  }

  /**
   * Allocate the signal across `vaults` with `/plan`, `PLAN_MAX_VAULTS` a request. Returns the
   * vaults allocated, a result for every other one, and each request's budget. A vault the enclave
   * skipped is skipped with its reason; one it did not answer for fails, so a re-post plans it
   * again. Throws when a request still fails after `planRequest`'s retries (the caller falls back
   * to authorizing in turn).
   */
  private async plan(
    run: Run,
    vaults: string[],
  ): Promise<{ allocated: string[]; results: VaultResult[]; budgets: Record<string, string>[] }> {
    const allocated: string[] = [];
    const results: VaultResult[] = [];
    const budgets: Record<string, string>[] = [];
    for (let start = 0; start < vaults.length; start += PLAN_MAX_VAULTS) {
      const chunk = vaults.slice(start, start + PLAN_MAX_VAULTS);
      const res = await this.planRequest(run, chunk);
      if (!Array.isArray(res?.allocations) || typeof res.budget !== "object" || res.budget === null) {
        throw new Error("enclave /plan answered without allocations or budget");
      }
      const answers = new Map(res.allocations.map((a) => [a.vault, a]));
      for (const vault of chunk) {
        const a = answers.get(vault);
        if (a && "amount_in" in a && typeof a.amount_in === "string") allocated.push(vault);
        else if (a && "skipped" in a && typeof a.skipped === "string") results.push({ vault, status: "skipped", reason: a.skipped, attempts: 1 });
        else results.push({ vault, status: "failed", reason: "enclave /plan returned no allocation for this vault", attempts: 1 });
      }
      budgets.push(res.budget);
    }
    return { allocated, results, budgets };
  }

  /**
   * One `/plan` request. A 404 hands the signal over again first (`withSignal`); a 502 (the enclave
   * could not read the chain) or a 503 is asked again up to `signalAttempts` times,
   * `signalRetryDelayMs` apart, which is safe because planning again never grows an allocation.
   * Anything else, and the last 502 or 503, is thrown.
   */
  private async planRequest(run: Run, vaults: string[]): Promise<PlanResponse> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.withSignal(run, () => this.retryDropped(() => this.enclave.plan(run.job.commitment, vaults)));
      } catch (e) {
        const unread = e instanceof EnclaveError && (e.status === 502 || e.status === 503);
        if (!unread || attempt >= this.signalAttempts) throw e;
        await sleep(this.signalRetryDelayMs);
      }
    }
  }

  /**
   * Trade one vault, in up to `vaultAttempts` attempts. The first trades from the screening read;
   * each later one reads the vault again and asks the enclave for a fresh authorization (never a
   * new `/plan`: the vault's allocation, if any, still bounds it). Only failures are tried again,
   * whether a dropped connection, an enclave that could not read the chain (502) or answered 503,
   * or a rejected swap, including one that missed `min_out` because swaps in flight beside it
   * moved the price. A skip is final.
   *
   * Trying again is safe. The enclave replaces a vault's earlier authorization in its depth
   * accounting, the vault trades a signal once (`is_signal_used`), and a deterministic rejection
   * fails in simulation, which costs no fee.
   *
   * Returns null for a vault that no longer follows the leader (it is not part of this signal).
   * Rethrows a 401 from the enclave: that is about the relay's token, not about this vault.
   */
  private async executeVault(run: Run, vault: string, order: number, firstRead: VaultRead): Promise<VaultResult | null> {
    for (let attempt = 1; ; attempt++) {
      try {
        const read = attempt === 1 ? firstRead : await this.readVault(vault, run.commitment);
        const result = await this.tradeVault(run, read);
        return result && { ...result, attempts: attempt, order };
      } catch (e) {
        if (e instanceof EnclaveError && e.status === 401) throw e;
        if (attempt >= this.vaultAttempts) return { vault, status: "failed", reason: messageOf(e), attempts: attempt, order };
        await sleep(this.retryDelayMs * attempt);
      }
    }
  }

  /**
   * One attempt: check the vault is still served and has not traded the signal, then, holding a
   * submission account for the whole attempt (the enclave's signature lives about 20 ledgers, so
   * none is taken while waiting for an account), get the authorization, check it, submit.
   */
  private async tradeVault(run: Run, read: VaultRead): Promise<Omit<VaultResult, "attempts"> | null> {
    const screened = this.screen(run, read);
    if (screened !== undefined) return screened;
    return this.accounts.use((account) => this.authorizeAndSubmit(run, read.state.vault, account));
  }

  private async authorizeAndSubmit(run: Run, vault: string, account: SubmitAccount): Promise<Omit<VaultResult, "attempts">> {
    const nonce = randomNonce();
    const input: AuthorizeInput = { commitment: run.job.commitment, vault, nonce };
    const res = await this.withSignal(run, () => this.enclave.authorize(input));
    if (res.status === "skipped") return { vault, status: "skipped", reason: res.reason };

    const plan: SwapPlan = {
      pool: res.plan.pool,
      tokenIn: res.plan.token_in,
      tokenOut: res.plan.token_out,
      inIdx: res.plan.in_idx,
      outIdx: res.plan.out_idx,
      amountIn: BigInt(res.plan.amount_in),
      minOut: BigInt(res.plan.min_out),
    };
    const expiration = res.signature_expiration_ledger;
    const latest = await this.chain.latestLedger();
    if (!Number.isInteger(expiration) || expiration > latest.sequence + MAX_SIGNATURE_LEDGERS) {
      const limit = latest.sequence + MAX_SIGNATURE_LEDGERS;
      throw new Error(`enclave chose signature expiration ledger ${expiration}; the relay accepts at most ${limit}`);
    }
    const invocation = swapInvocation(vault, plan);
    const payload = authPayload(this.chain.passphrase, nonce, expiration, invocation);
    if (payload.toString("hex") !== res.auth_payload) {
      throw new Error("enclave signed a different payload than the relayer would submit");
    }
    const entry = swapAuthEntry(vault, nonce, expiration, invocation, {
      signal: Buffer.from(res.proof.signal, "hex"),
      expiresAtLedger: res.proof.expires_at_ledger,
      signature: Buffer.from(res.proof.signature, "hex"),
    });
    const sent = await this.chain.submit(account.publicKey, account.signer, swapOperation(vault, plan, entry));
    return {
      vault,
      status: "submitted",
      tx: sent.hash,
      tokenIn: plan.tokenIn,
      tokenOut: plan.tokenOut,
      amountIn: plan.amountIn.toString(),
      minOut: plan.minOut.toString(),
      amountOut: sent.returnValue && BigInt(scValToNative(sent.returnValue) as bigint).toString(),
      ledger: sent.ledger,
      ...(this.channelled ? { channel: account.publicKey } : {}),
    };
  }

  /**
   * Make an enclave call about the signal. A 404 means the enclave does not hold the signal any
   * more (it restarted): hand the ciphertext over again and make the call once more.
   */
  private async withSignal<T>(run: Run, call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (e) {
      if (!(e instanceof EnclaveError) || e.status !== 404) throw e;
      await this.submitSignal(run);
      this.log(`signal ${shortId(run.job.commitment)} was unknown to the enclave and has been submitted again`);
      return call();
    }
  }
}
