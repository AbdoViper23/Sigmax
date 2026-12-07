/**
 * The leader's side: publishing a sealed signal, this browser's list of sent commitments, plain
 * words for each vault's outcome, and the share link.
 *
 * Publishing, in order (parity with the Tranche 1 leader page):
 *   1. seal the signal in this browser to the encryption key read from the Enclave Registry now,
 *   2. post the ciphertext to the relay under the leader-bound commitment,
 *   3. commit `inner` and the ciphertext hash from the leader's wallet (`chain.commitSignal`),
 *   4. follow the relay's job (`useSignalJob`) until it is final.
 * When the job ends unfinished (`partial`, `failed`, or the relay no longer knows it), the sealed
 * signal is posted again, at most `MAX_REPOSTS` times, while it is still held in memory. It is held
 * in a ref only, never in state, the query cache, storage or a log, and dropped once the run settles.
 */

import { prepareSignal, type SignalInput } from "@sigmax/stellar-client";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";

import { chain, SHARE_ORIGIN } from "./deployment";
import { errorMessage, plural } from "./format";
import { qk, useLeader, useSignalJob } from "./queries";
import { FINAL_JOB_STATUSES, relay, RelayError, type LeaderDetail, type SignalJob, type VaultResult } from "./relay";
import { loadList, saveList, storageKeys } from "./storage";
import { describeTxError, trackSigner, type TxProblem } from "./tx";

// -- history (commitments only) ------------------------------------------------------------------

/**
 * What this browser remembers about a published signal: never the size, the prices or the pair.
 * Besides the commitment and its kind: which entry a close refers to and whether it was a partial
 * close (both needed to say whether an entry is still open), and, once the run settled, which
 * vaults copied it and how many skipped or failed (the relay's job, which the chain does not keep).
 */
export interface SentSignal {
  commitment: string;
  kind: "entry" | "close";
  /** Milliseconds since the epoch. */
  at: number;
  commitTx?: string;
  /** Close only: the entry it closes. */
  entryRef?: string;
  /** Close only: true when it sold only part of each vault's position. */
  partial?: boolean;
  /** Set once the run settled with the relay's results: the vaults (C...) that copied it. */
  copied?: string[];
  skipped?: number;
  failed?: number;
}

const HISTORY_LIMIT = 50;
const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");

/** Sent signals of `leader` in this browser, newest first. Same key as the Tranche 1 app; older rows load too. */
export function loadHistory(leader: string): SentSignal[] {
  return loadList<SentSignal>(storageKeys.signals(leader)).filter(
    (s) =>
      s &&
      typeof s.commitment === "string" &&
      (s.kind === "entry" || s.kind === "close") &&
      typeof s.at === "number" &&
      (s.copied === undefined || isStrings(s.copied)) &&
      (s.entryRef === undefined || typeof s.entryRef === "string"),
  );
}

function rememberSignal(leader: string, entry: SentSignal): SentSignal[] {
  const next = [entry, ...loadHistory(leader).filter((s) => s.commitment !== entry.commitment)].slice(0, HISTORY_LIMIT);
  saveList(storageKeys.signals(leader), next);
  return next;
}

/** Store a settled run's outcome on its history row. */
function rememberOutcome(leader: string, commitment: string, results: VaultResult[]): SentSignal[] {
  const c = countResults(results);
  const next = loadHistory(leader).map((s) =>
    s.commitment === commitment ? { ...s, copied: results.filter((r) => r.status === "submitted").map((r) => r.vault), skipped: c.skipped, failed: c.failed } : s,
  );
  saveList(storageKeys.signals(leader), next);
  return next;
}

// -- the form ------------------------------------------------------------------------------------

export interface PublishInput {
  kind: "entry" | "close";
  base: string;
  quote: string;
  /** Entry: percent of each vault's funding asset to spend, as typed, e.g. "10" or "2.5". */
  sizePct: string;
  /** Close: sell all of each vault's asset (the default), or `closePct` of it. */
  closeAll: boolean;
  /** Close with `closeAll` off: percent of each vault's asset to sell, as typed. */
  closePct: string;
  takeProfit: string;
  stopLoss: string;
  /** Close only: commitment (hex) of the entry it closes. */
  entryRef: string;
}

const PRICE = /^\d+(\.\d+)?$/;

/** Basis points from the percent text, or null when it is not a number from 0.01 to 100 with at most two decimals. */
export function sizeBpsOf(pct: string): number | null {
  const t = pct.trim();
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
  const bps = Math.round(Number(t) * 100);
  return bps >= 1 && bps <= 10_000 ? bps : null;
}

/** The size the signal carries: an entry's share, all of it for a full close, or a partial close's share. */
export function signalSizeBps(v: PublishInput): number | null {
  if (v.kind === "entry") return sizeBpsOf(v.sizePct);
  return v.closeAll ? 10_000 : sizeBpsOf(v.closePct);
}

/** Problems with the form, by field, in words for the field. Empty when it can be published. */
export function publishErrors(v: PublishInput): Partial<Record<keyof PublishInput, string>> {
  const e: Partial<Record<keyof PublishInput, string>> = {};
  const size = "Enter a size from 0.01 to 100 percent, with at most two decimals.";
  if (v.base === v.quote) e.quote = "Pick a funding asset other than the asset traded.";
  if (v.kind === "entry") {
    if (sizeBpsOf(v.sizePct) === null) e.sizePct = size;
    // Take profit and stop loss travel with entries only; a close ignores them.
    for (const k of ["takeProfit", "stopLoss"] as const) {
      const t = v[k].trim();
      if (t && (!PRICE.test(t) || !/[1-9]/.test(t) || t.length > 32)) e[k] = "Enter a positive price, like 0.42, or leave it empty.";
    }
  } else {
    if (!v.closeAll && sizeBpsOf(v.closePct) === null) e.closePct = size;
    if (!/^[0-9a-f]{64}$/.test(v.entryRef)) e.entryRef = "Choose the entry this close refers to.";
  }
  return e;
}

// -- the publish run -----------------------------------------------------------------------------

/** How often a sealed signal is posted again when the relay did not finish it. */
export const MAX_REPOSTS = 2;

/**
 * `sealing` → `sending` → `signing` → `copying` → `settled`, or `error` from any of the first
 * three (then nothing is committed, or the wallet refused). `settled`: the job reached `done`, or
 * it is final and the re-posts are used up, or the relay lost it with nothing left to post.
 */
export type PublishStep = "idle" | "sealing" | "sending" | "signing" | "copying" | "settled" | "error";

export interface PublishRun {
  step: PublishStep;
  kind: "entry" | "close";
  /** Set once the ciphertext is with the relay. */
  commitment: string | null;
  /** The commit transaction, once the network confirmed it: the signal is on the record. */
  commitTx: string | null;
  /** The commit's hash as soon as the wallet signed it, before the network confirms (for the link only). */
  signedTx: string | null;
  reposts: number;
  error: TxProblem | null;
  /** The relay's job, polled while copying. */
  job: SignalJob | undefined;
  /** The step that was under way when `error` happened. */
  failedStep: PublishStep | null;
  /** The job query failed (e.g. the relay restarted and forgot it), and nothing is left to re-post. */
  jobLost: boolean;
  /** The pair, kept in memory for this run's words ("still holds 16.7 XLM"); public once vaults trade. */
  base: string;
  quote: string;
  /** Close only: the entry it closes. */
  entryRef: string | null;
}

const IDLE: Omit<PublishRun, "job"> = {
  step: "idle",
  kind: "entry",
  commitment: null,
  commitTx: null,
  signedTx: null,
  reposts: 0,
  error: null,
  failedStep: null,
  jobLost: false,
  base: "",
  quote: "",
  entryRef: null,
};

/**
 * One leader's publishing. Mount it under a component keyed by the leader's address: another
 * account then starts from its own history and nothing of the previous account's run.
 */
export function usePublish(leader: string | null, signer: Parameters<typeof chain.commitSignal>[1]) {
  const queryClient = useQueryClient();
  const [run, setRun] = useState(IDLE);
  const [history, setHistory] = useState<SentSignal[]>(() => (leader ? loadHistory(leader) : []));
  /** The sealed signal, while a run may still need to post it again. Never rendered or stored. */
  const sealed = useRef<{ commitmentHex: string; ciphertextHex: string } | null>(null);
  const reposting = useRef(false);

  // Polled while copying; kept (final, so no longer polled) once settled, unless the relay lost it.
  const job = useSignalJob(run.step === "copying" || (run.step === "settled" && !run.jobLost) ? run.commitment : null);

  const settle = useCallback((lost = false) => {
    sealed.current = null;
    setRun((r) => (r.step === "copying" ? { ...r, step: "settled", jobLost: lost } : r));
  }, []);

  // Watch the job: settle when it is done; post again while it is final but unfinished, or lost.
  useEffect(() => {
    if (run.step !== "copying" || !run.commitment || reposting.current) return;
    const status = job.data?.status;
    const lost = job.isError;
    const final = status !== undefined && FINAL_JOB_STATUSES.includes(status);
    if (!lost && !final) return;
    if (status === "done" && !lost) return settle();
    const held = sealed.current;
    if (!held || held.commitmentHex !== run.commitment || run.reposts >= MAX_REPOSTS) return settle(lost && !job.data);

    reposting.current = true;
    const commitment = run.commitment;
    void relay
      .postSignal(held.commitmentHex, held.ciphertextHex)
      .then((fresh) => {
        // Seed the cache with the re-opened job, so polling resumes from a non-final status.
        queryClient.setQueryData(qk.job(commitment), fresh);
        setRun((r) => (r.commitment === commitment ? { ...r, reposts: r.reposts + 1 } : r));
      })
      .catch(() => {
        setRun((r) => (r.commitment === commitment ? { ...r, reposts: r.reposts + 1 } : r));
        void queryClient.invalidateQueries({ queryKey: qk.job(commitment) });
      })
      .finally(() => {
        reposting.current = false;
      });
  }, [run.step, run.commitment, run.reposts, job.data?.status, job.isError, job.dataUpdatedAt, job.errorUpdatedAt, queryClient, settle]);

  const publish = useCallback(
    async (v: PublishInput) => {
      if (!leader) return;
      const sizeBps = signalSizeBps(v);
      if (sizeBps === null) return;
      const isClose = v.kind === "close";
      sealed.current = null;
      setRun({ ...IDLE, step: "sealing", kind: v.kind, base: v.base, quote: v.quote, entryRef: isClose ? v.entryRef : null });
      try {
        const input: SignalInput = {
          kind: v.kind,
          leader,
          base: v.base,
          quote: v.quote,
          sizeBps,
          takeProfit: isClose ? undefined : v.takeProfit.trim() || undefined,
          stopLoss: isClose ? undefined : v.stopLoss.trim() || undefined,
          entryRef: isClose ? v.entryRef : undefined,
        };
        // Read fresh, not from the cache: a key rotated a minute ago must not get this signal.
        const key = await chain.enclaveEncryptionKey();
        if (!key) throw new Error("No enclave key is registered in the Enclave Registry, so there is nothing to seal to. Try again later.");
        const prepared = prepareSignal(input, key);
        sealed.current = { commitmentHex: prepared.commitmentHex, ciphertextHex: prepared.ciphertextHex };

        setRun((r) => ({ ...r, step: "sending" }));
        const first = await relay.postSignal(prepared.commitmentHex, prepared.ciphertextHex);
        queryClient.setQueryData(qk.job(prepared.commitmentHex), first);
        setRun((r) => ({ ...r, commitment: prepared.commitmentHex }));

        // The wallet commits sha256(plaintext) and sha256(ciphertext); the registry stores the
        // record under the leader-bound commitment, which `commitSignal` checks.
        setRun((r) => ({ ...r, step: "signing" }));
        const tracked = trackSigner(signer, (phase, hash) => {
          if (phase === "submitted" && hash) setRun((r) => (r.commitment === prepared.commitmentHex ? { ...r, signedTx: hash } : r));
        });
        const sent = await chain.commitSignal(leader, tracked, prepared);
        setHistory(
          rememberSignal(leader, {
            commitment: prepared.commitmentHex,
            kind: v.kind,
            at: Date.now(),
            commitTx: sent.hash,
            ...(isClose ? { entryRef: v.entryRef, partial: sizeBps < 10_000 } : {}),
          }),
        );
        setRun((r) => ({ ...r, step: "copying", commitTx: sent.hash }));
        void queryClient.invalidateQueries({ queryKey: qk.leader(leader) });
      } catch (e) {
        sealed.current = null;
        setRun((r) => ({ ...r, step: "error", failedStep: r.step, error: publishProblem(e, r.step) }));
      }
    },
    [leader, signer, queryClient],
  );

  // A finished run keeps its outcome in this browser's history (entry status, the record's rows
  // until the index catches up) and refreshes the leader's record.
  const settledResults = run.step === "settled" ? job.data?.results : undefined;
  useEffect(() => {
    if (run.step !== "settled" || !leader) return;
    if (run.commitment && settledResults) setHistory(rememberOutcome(leader, run.commitment, settledResults));
    void queryClient.invalidateQueries({ queryKey: qk.leader(leader) });
  }, [run.step, run.commitment, settledResults, leader, queryClient]);

  const reset = useCallback(() => {
    sealed.current = null;
    setRun(IDLE);
  }, []);

  return {
    run: { ...run, job: job.data } satisfies PublishRun,
    history,
    publish,
    reset,
    busy: run.step === "sealing" || run.step === "sending" || run.step === "signing" || run.step === "copying",
  };
}

/**
 * A publish error in words for the leader, with the raw cause kept for "Details". Relay errors and
 * problems before signing say themselves; an error while signing the commit goes through the
 * app's one transaction-error table (`describeTxError`).
 */
export function publishProblem(e: unknown, step: PublishStep): TxProblem {
  const detail = errorMessage(e);
  const say = (message: string): TxProblem => ({ message, detail });
  if (e instanceof RelayError) {
    if (e.status === 0) return say("The Sigmax relay did not answer, so nothing was committed. Check your connection and publish again.");
    if (e.status === 429) return say("The relay is busy with requests from this address. Nothing was committed. Wait a minute and publish again.");
    if (e.status === 503) return say("The relay is busy with other signals waiting for their commit. Nothing was committed. Try again shortly.");
    return say(`The relay refused the sealed signal, so nothing was committed: ${e.message}`);
  }
  if (step === "signing") {
    const p = describeTxError(e, "commit");
    return /^You declined/.test(p.message) ? say("You declined in your wallet, so nothing was committed. Publish again when you are ready.") : p;
  }
  return say(detail);
}

// -- outcomes in plain words ---------------------------------------------------------------------

const REASONS: [RegExp, string][] = [
  [/vault is paused/, "Its owner has paused copying."],
  [/delegation expired/, "Its owner's copying period has ended."],
  [/follows another leader/, "It now follows another leader."],
  [/already traded this signal/, "It had already copied this signal."],
  [/too old for this vault/, "The signal arrived after this vault's time window for it."],
  [/is not in the vault policy/, "Its owner did not allow this asset."],
  [/funding asset is not supported|not the asset this enclave supports/, "It is funded in an asset this deployment does not trade."],
  [/no allowlisted pool/, "No allowed pool could trade this pair just now."],
  [/token order changed/, "The pool changed since the owner set this vault up."],
  [/oracle has no price/, "The Reflector oracle had no price for this asset."],
  [/oracle price .* is stale/, "The Reflector price was too old to trade against."],
  [/holds none of the asset to sell/, "It held none of the asset to sell."],
  [/daily trade count/, "It reached its owner's limit of buys per 24 hours."],
  [/daily USD volume/, "It reached its owner's daily USD limit."],
  [/share of pool depth/, "The pool was too shallow for one more copy of this signal."],
  [/further from the oracle than the enclave allows|outside the vault's oracle band/, "The pool price was too far from the Reflector price."],
  [/below the minimum (size|trade)/, "Its share was below the smallest trade worth making."],
  [/not running the official vault code/, "It does not run the official vault code."],
  [/bound to other registries/, "It trusts other registries than this deployment's."],
  [/snapshot is invalid/, "The enclave's read of the chain looked inconsistent, so it did not sign."],
  [/chain read failed/, "The enclave could not read the chain for this vault."],
];

/** A relay or enclave reason as a sentence a leader understands; unknown reasons keep their own words. */
export function plainReason(reason: string | undefined): string {
  if (!reason) return "No reason was given.";
  for (const [re, text] of REASONS) if (re.test(reason)) return text;
  const t = reason.trim();
  return t.charAt(0).toUpperCase() + t.slice(1) + (/[.!?]$/.test(t) ? "" : ".");
}

export interface ResultCounts {
  submitted: number;
  skipped: number;
  failed: number;
}

export function countResults(results: VaultResult[]): ResultCounts {
  const c = { submitted: 0, skipped: 0, failed: 0 };
  for (const r of results) c[r.status]++;
  return c;
}

// -- a run's outcome ----------------------------------------------------------------------------

/**
 * How a settled run ended, for its title, tone and copy step:
 * - `copied`: every vault that follows the leader copied it;
 * - `some`: at least one copied, at least one skipped or failed;
 * - `reached-none`: vaults follow the leader, and none copied it;
 * - `no-followers`: no vault follows the leader, so there was nothing to copy;
 * - `relay-failed`: the relay could not run the signal at all;
 * - `lost`: the relay no longer knows the signal.
 * Null while the run is not settled.
 */
export type RunOutcome = "copied" | "some" | "reached-none" | "no-followers" | "relay-failed" | "lost";

export function runOutcome(run: Pick<PublishRun, "step" | "job" | "jobLost">): RunOutcome | null {
  if (run.step !== "settled") return null;
  if (!run.job) return "lost";
  const c = countResults(run.job.results);
  const total = c.submitted + c.skipped + c.failed;
  if (total === 0) return run.job.status === "failed" ? "relay-failed" : "no-followers";
  if (c.submitted === 0) return "reached-none";
  return c.submitted === total ? "copied" : "some";
}

/** Outcomes the leader must act on or know about: shown amber. */
export const WARNING_OUTCOMES: readonly RunOutcome[] = ["reached-none", "relay-failed", "lost"];

// -- entry status --------------------------------------------------------------------------------

/**
 * Whether an entry sent from this browser is still held by the vaults that copied it:
 * - `open`: no close of it has settled yet (or only partial closes);
 * - `closed`: a full close reached every vault that copied it;
 * - `close-skipped`: a full close settled, and some vaults still hold the position.
 * `held`: vaults that still hold it, when known.
 */
export interface EntryStatus {
  state: "open" | "closed" | "close-skipped";
  held: number | null;
  /** Vaults that copied the entry, when known. */
  copied: number | null;
  /** A partial close of it was copied somewhere. */
  partlyClosed: boolean;
}

/**
 * `indexed`: copies per commitment from the relay's index, used when this browser did not see the
 * entry's own run settle. Closes count once they settled (their results are stored).
 */
export function entryStatus(entry: SentSignal, history: SentSignal[], indexed: ReadonlyMap<string, number> = new Map()): EntryStatus {
  const closes = history.filter((h) => h.kind === "close" && h.entryRef === entry.commitment && h.copied !== undefined);
  const full = closes.filter((c) => !c.partial);
  const partlyClosed = closes.some((c) => c.partial && (c.copied?.length ?? 0) > 0);
  if (entry.copied) {
    const closedVaults = new Set(full.flatMap((c) => c.copied ?? []));
    const held = entry.copied.filter((v) => !closedVaults.has(v)).length;
    const copied = entry.copied.length;
    if (closes.length === 0) return { state: "open", held: copied, copied, partlyClosed };
    if (held === 0 && (full.length > 0 || copied === 0)) return { state: "closed", held: 0, copied, partlyClosed };
    if (full.length > 0) return { state: "close-skipped", held, copied, partlyClosed };
    return { state: "open", held, copied, partlyClosed };
  }
  const copied = indexed.get(entry.commitment) ?? null;
  if (closes.length === 0) return { state: "open", held: copied, copied, partlyClosed };
  const closedIn = full.reduce((n, c) => n + (c.copied?.length ?? 0), 0);
  if (full.length > 0 && (copied === null ? closedIn > 0 : closedIn >= copied)) return { state: "closed", held: 0, copied, partlyClosed };
  if (full.length > 0) return { state: "close-skipped", held: copied === null ? null : copied - closedIn, copied, partlyClosed };
  return { state: "open", held: copied, copied, partlyClosed };
}

export const ENTRY_STATE_LABEL: Record<EntryStatus["state"], string> = { open: "Open", closed: "Closed", "close-skipped": "Close skipped" };

/** One line about where the entry stands, e.g. "Still open in 1 vault". Empty when there is nothing to add. */
export function entryStatusDetail(s: EntryStatus): string {
  const vaults = (n: number) => plural(n, "vault");
  if (s.state === "closed") return s.copied ? `Sold back in ${vaults(s.copied)}` : "No vault held it";
  if (s.state === "close-skipped") return s.held === null ? "Some vaults may still hold it" : `Still open in ${vaults(s.held)}`;
  if (s.copied === 0) return "No vault copied it";
  if (s.partlyClosed) return s.held === null ? "Partly sold back" : `Partly sold back, open in ${vaults(s.held)}`;
  return s.held === null ? "" : `Held in ${vaults(s.held)}`;
}

// -- the record, live ----------------------------------------------------------------------------

/** How long after a publish the record waits for the relay's index before it stops saying "Updating". */
export const INDEX_GRACE_MS = 15 * 60_000;

/** Copies of one signal: from the relay that ran it ("relay", reasons known), or from chain events only. */
export interface Copies {
  submitted: number;
  skipped: number | null;
  failed: number | null;
  source: "relay" | "chain";
}

export interface RecordRow {
  commitment: string;
  /** The Signal Registry's sequence number, once indexed. */
  seq?: number;
  /** Known for signals sent from this browser. */
  kind?: "entry" | "close";
  at: number | string;
  tx?: string;
  /** Null while neither the index nor this browser knows the outcome yet. */
  copies: Copies | null;
  indexed: boolean;
  status?: EntryStatus;
}

export interface RecordView {
  rows: RecordRow[];
  /** A signal sent from here is not in the index yet: the Signals count lags. */
  signalsUpdating: boolean;
  /** Copies seen in a settled run are not in the index's trades yet: the Copied trades count lags. */
  tradesUpdating: boolean;
}

/**
 * The record as the page shows it: the relay's index, plus what this browser saw happen, so the
 * counts never contradict a result on the same page. Counts that the index has not caught up
 * with are flagged as updating, never patched with guesses.
 */
export function recordView(data: LeaderDetail, history: SentSignal[], now = Date.now()): RecordView {
  const sent = new Map(history.map((h) => [h.commitment, h]));
  const indexedCopies = new Map(data.recentSignals.map((s) => [s.commitment, s.vaults.submitted]));
  const tradesOf = (c: string) => data.recentTrades.filter((t) => t.signal === c).length;
  const fresh = (h: SentSignal) => now - h.at < INDEX_GRACE_MS;

  const fromBrowser = (h: SentSignal | undefined): Copies | null =>
    h?.copied ? { submitted: h.copied.length, skipped: h.skipped ?? 0, failed: h.failed ?? 0, source: "relay" } : null;

  const rows: RecordRow[] = data.recentSignals.map((s) => {
    const h = sent.get(s.commitment);
    const mine = fromBrowser(h);
    // This browser saw the relay's results: they carry skips and reasons the chain does not.
    const copies: Copies = s.vaults.source === "relay" || !mine || mine.submitted < s.vaults.submitted ? s.vaults : mine;
    return { commitment: s.commitment, seq: s.seq, kind: h?.kind, at: s.committedAt, tx: s.tx, copies, indexed: true };
  });
  const known = new Set(rows.map((r) => r.commitment));
  for (const h of history) {
    if (!known.has(h.commitment) && h.commitTx && fresh(h)) {
      rows.push({ commitment: h.commitment, kind: h.kind, at: h.at, tx: h.commitTx, copies: fromBrowser(h), indexed: false });
    }
  }
  for (const r of rows) {
    const h = sent.get(r.commitment);
    if (h?.kind === "entry") r.status = entryStatus(h, history, indexedCopies);
  }
  const time = (r: RecordRow) => (typeof r.at === "number" ? r.at : Date.parse(r.at));
  rows.sort((a, b) => time(b) - time(a));

  const signalsUpdating = history.some((h) => h.commitTx && fresh(h) && !indexedCopies.has(h.commitment));
  // The index lists the latest 50 trades: a signal copied into more vaults is checked against 20.
  const tradesUpdating = history.some((h) => h.copied && h.copied.length > 0 && fresh(h) && tradesOf(h.commitment) < Math.min(h.copied.length, 20));
  return { rows, signalsUpdating, tradesUpdating };
}

/** Status of every entry in `history`, keyed by commitment. */
export function entryStatuses(history: SentSignal[], data?: LeaderDetail): Map<string, EntryStatus> {
  const indexed = new Map((data?.recentSignals ?? []).map((s) => [s.commitment, s.vaults.submitted]));
  return new Map(history.filter((h) => h.kind === "entry").map((h) => [h.commitment, entryStatus(h, history, indexed)]));
}

/**
 * The leader's record for the studio: the relay's index merged with this browser's history. While
 * the index lags behind a publish, it is read again every few seconds (for `INDEX_GRACE_MS` at most).
 */
export function useStudioRecord(address: string, history: SentSignal[]) {
  const leader = useLeader(address);
  const view = leader.data ? recordView(leader.data, history) : null;
  const lagging = !!view && (view.signalsUpdating || view.tradesUpdating);
  const { refetch } = leader;
  useEffect(() => {
    if (!lagging) return;
    const t = setInterval(() => void refetch(), 4000);
    return () => clearInterval(t);
  }, [lagging, refetch]);
  return { leader, view };
}

// -- sharing -------------------------------------------------------------------------------------

/**
 * The one link a leader shares: `<share origin>/l/<address>`. The relay answers it with a page that
 * carries this leader's own preview (title, counts, image) for X, Telegram and chat apps, and sends
 * people on to the profile, `/leaders/<address>`. "Open profile" links keep using the profile path.
 */
export function profileUrl(address: string, origin = SHARE_ORIGIN): string {
  return `${origin}/l/${address}`;
}

export interface ShareCounts {
  signals: number;
  followers: number;
  copiedTrades: number;
}

/**
 * The post text: what is true today, nothing more. With the record's counts (only when they are
 * settled), the ones above zero go in, so a post carries the leader's real numbers.
 */
export function shareText(counts?: ShareCounts | null): string {
  const lead = "I publish sealed trading signals on Sigmax, on Stellar Testnet";
  const tail = "Copy my trades from a vault you own, inside limits only you set:";
  const parts = counts
    ? [
        counts.signals > 0 && `${plural(counts.signals, "signal")} on the record`,
        counts.followers > 0 && `${plural(counts.followers, "vault")} following`,
        counts.copiedTrades > 0 && plural(counts.copiedTrades, "copied trade"),
      ].filter((p): p is string => !!p)
    : [];
  return parts.length ? `${lead}: ${parts.join(", ")}. ${tail}` : `${lead}. ${tail}`;
}

/** X's web intent for a post with `text` and `url` (no script, no tracking pixel). */
export function xIntentUrl(text: string, url: string): string {
  return `https://twitter.com/intent/tweet?${new URLSearchParams({ text, url }).toString()}`;
}

/** Telegram's share link for `url` with `text`. */
export function telegramShareUrl(text: string, url: string): string {
  return `https://t.me/share/url?${new URLSearchParams({ url, text }).toString()}`;
}
