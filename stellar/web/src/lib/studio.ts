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

import { chain } from "./deployment";
import { errorMessage } from "./format";
import { qk, useSignalJob } from "./queries";
import { FINAL_JOB_STATUSES, relay, RelayError, type SignalJob, type VaultResult } from "./relay";
import { loadList, saveList, storageKeys } from "./storage";
import { describeTxError, trackSigner, type TxProblem } from "./tx";

// -- history (commitments only) ------------------------------------------------------------------

/** What this browser remembers about a published signal: never the sealed contents. */
export interface SentSignal {
  commitment: string;
  kind: "entry" | "close";
  /** Milliseconds since the epoch. */
  at: number;
  commitTx?: string;
}

const HISTORY_LIMIT = 50;

/** Sent signals of `leader` in this browser, newest first. Same key and shape as the Tranche 1 app. */
export function loadHistory(leader: string): SentSignal[] {
  return loadList<SentSignal>(storageKeys.signals(leader)).filter(
    (s) => s && typeof s.commitment === "string" && (s.kind === "entry" || s.kind === "close") && typeof s.at === "number",
  );
}

function rememberSignal(leader: string, entry: SentSignal): SentSignal[] {
  const next = [entry, ...loadHistory(leader).filter((s) => s.commitment !== entry.commitment)].slice(0, HISTORY_LIMIT);
  saveList(storageKeys.signals(leader), next);
  return next;
}

// -- the form ------------------------------------------------------------------------------------

export interface PublishInput {
  kind: "entry" | "close";
  base: string;
  quote: string;
  /** Percent text as typed, e.g. "10" or "2.5". */
  sizePct: string;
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

/** Problems with the form, by field, in words for the field. Empty when it can be published. */
export function publishErrors(v: PublishInput): Partial<Record<keyof PublishInput, string>> {
  const e: Partial<Record<keyof PublishInput, string>> = {};
  if (v.base === v.quote) e.quote = "Pick a funding asset other than the asset traded.";
  if (sizeBpsOf(v.sizePct) === null) e.sizePct = "Enter a size from 0.01 to 100 percent, with at most two decimals.";
  for (const k of ["takeProfit", "stopLoss"] as const) {
    const t = v[k].trim();
    if (t && (!PRICE.test(t) || !/[1-9]/.test(t) || t.length > 32)) e[k] = "Enter a positive price, like 0.42, or leave it empty.";
  }
  if (v.kind === "close" && !/^[0-9a-f]{64}$/.test(v.entryRef)) e.entryRef = "Choose the entry this close refers to.";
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
}

const IDLE: Omit<PublishRun, "job"> = { step: "idle", kind: "entry", commitment: null, commitTx: null, signedTx: null, reposts: 0, error: null, failedStep: null, jobLost: false };

export function usePublish(leader: string | null, signer: Parameters<typeof chain.commitSignal>[1]) {
  const queryClient = useQueryClient();
  const [run, setRun] = useState(IDLE);
  const [history, setHistory] = useState<SentSignal[]>(() => (leader ? loadHistory(leader) : []));
  /** The sealed signal, while a run may still need to post it again. Never rendered or stored. */
  const sealed = useRef<{ commitmentHex: string; ciphertextHex: string } | null>(null);
  const reposting = useRef(false);

  // Another account: its own history, and nothing of the previous account's run.
  useEffect(() => {
    setHistory(leader ? loadHistory(leader) : []);
    sealed.current = null;
    setRun(IDLE);
  }, [leader]);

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
      const sizeBps = sizeBpsOf(v.sizePct);
      if (sizeBps === null) return;
      sealed.current = null;
      setRun({ ...IDLE, step: "sealing", kind: v.kind });
      try {
        const input: SignalInput = {
          kind: v.kind,
          leader,
          base: v.base,
          quote: v.quote,
          sizeBps,
          takeProfit: v.takeProfit.trim() || undefined,
          stopLoss: v.stopLoss.trim() || undefined,
          entryRef: v.kind === "close" ? v.entryRef : undefined,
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
        setHistory(rememberSignal(leader, { commitment: prepared.commitmentHex, kind: v.kind, at: Date.now(), commitTx: sent.hash }));
        setRun((r) => ({ ...r, step: "copying", commitTx: sent.hash }));
        void queryClient.invalidateQueries({ queryKey: qk.leader(leader) });
      } catch (e) {
        sealed.current = null;
        setRun((r) => ({ ...r, step: "error", failedStep: r.step, error: publishProblem(e, r.step) }));
      }
    },
    [leader, signer, queryClient],
  );

  // A finished run refreshes the leader's record.
  useEffect(() => {
    if (run.step === "settled" && leader) void queryClient.invalidateQueries({ queryKey: qk.leader(leader) });
  }, [run.step, leader, queryClient]);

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

// -- sharing -------------------------------------------------------------------------------------

/** The leader's public profile: the one link to share. */
export function profileUrl(address: string, origin = window.location.origin): string {
  return `${origin}/leaders/${address}`;
}

/** The post text: what is true today, nothing more. */
export function shareText(): string {
  return "I publish sealed trading signals on Sigmax, on Stellar Testnet. Copy my trades from a vault you own, inside limits only you set:";
}

/** X's web intent for a post with `text` and `url` (no script, no tracking pixel). */
export function xIntentUrl(text: string, url: string): string {
  return `https://twitter.com/intent/tweet?${new URLSearchParams({ text, url }).toString()}`;
}
