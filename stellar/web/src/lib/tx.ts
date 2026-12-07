/**
 * One transaction layer for every write the app makes (follow, vault, studio): where a
 * transaction stands, a signer that reports each stage, the hash of a signed envelope, one table
 * of plain-language errors, and `useTx`, which runs a write with a double-submit guard and
 * refetches what it changed.
 *
 * `chain.invoke` resolves only once the network confirms, so the stages come from wrapping the
 * wallet's signer: entering it means the wallet is asking, and returning from it means the
 * envelope is signed and about to be sent, with its hash known. The hash is shown from then on,
 * before the network confirms.
 */

import type { Signer, SubmitResult } from "@sigmax/stellar-client";
import { TransactionBuilder } from "@stellar/stellar-sdk";
import { useQueryClient, type QueryKey } from "@tanstack/react-query";
import { useCallback, useRef, useState } from "react";

import { demoBlocked } from "./demo/blocked";
import { DEMO } from "./demo/flag";
import { IS_TESTNET } from "./deployment";
import { errorMessage } from "./format";
import { WalletError } from "./wallet/adapter";
import { useWallet } from "./wallet/context";

// -- stages --------------------------------------------------------------------------------------

/**
 * Where one transaction (or one step of a flow) stands. `submitted`: signed and sent, hash known,
 * the network has not confirmed yet.
 */
export type TxPhase = "idle" | "preparing" | "signing" | "submitted" | "confirmed" | "failed";

/** True while a transaction is under way: from the click until the network answers. */
export const isBusyPhase = (p: TxPhase | undefined): boolean => p === "preparing" || p === "signing" || p === "submitted";

/**
 * Wrap `signer` so `onPhase` hears "signing" when the wallet is asked and "submitted" (with the
 * transaction hash, hex) as soon as it has signed, before the network has seen it.
 */
export function trackSigner(signer: Signer, onPhase: (phase: "signing" | "submitted", hash?: string) => void): Signer {
  return async (txXdr, passphrase) => {
    onPhase("signing");
    const signed = await signer(txXdr, passphrase);
    onPhase("submitted", txHashOf(signed, passphrase));
    return signed;
  };
}

/** The hash (hex) of a signed envelope; undefined when it does not parse. */
export function txHashOf(signedXdr: string, passphrase: string): string | undefined {
  try {
    return Buffer.from(TransactionBuilder.fromXDR(signedXdr, passphrase).hash()).toString("hex");
  } catch {
    return undefined;
  }
}

// -- errors, said plainly ------------------------------------------------------------------------

/** A failed transaction, said plainly, with the raw cause kept for a "Details" block. */
export interface TxProblem {
  message: string;
  detail: string;
}

/** Every write the app signs. Contract errors are read in the light of the action. */
export type TxAction = "create" | "deposit" | "withdraw" | "pause" | "resume" | "limits" | "renew" | "propose" | "cancel" | "accept" | "commit" | "trust" | "sell";

/** What each action does, as the end of "Could not …" and "Try again to …". */
export const TX_VERB: Record<TxAction, string> = {
  create: "create the vault",
  deposit: "deposit",
  withdraw: "withdraw",
  pause: "pause the vault",
  resume: "resume the vault",
  limits: "save the limits",
  renew: "renew the copying period",
  propose: "propose the new owner",
  cancel: "cancel the proposal",
  accept: "accept ownership",
  commit: "commit the signal",
  trust: "add the asset to your wallet",
  sell: "sell the asset",
};

const VAULT_OWNER_ACTIONS: TxAction[] = ["deposit", "withdraw", "pause", "resume", "limits", "renew", "propose", "cancel"];

/**
 * What went wrong, in words the signer can act on; the raw error stays in `detail`. Contract
 * errors carry only a number and not the contract that raised it, so they are read in the light of
 * the action: #10 during a deposit is the token refusing to overdraw the wallet, during a
 * withdrawal the vault's own balance.
 */
export function describeTxError(e: unknown, action: TxAction): TxProblem {
  const detail = errorMessage(e);
  const d = detail.toLowerCase();
  const say = (message: string): TxProblem => ({ message, detail });
  const verb = TX_VERB[action];
  const declined = `You declined in your wallet, so nothing was sent. Sign again to ${verb}.`;

  if (e instanceof WalletError) {
    if (e.code === "rejected") return say(declined);
    if (e.code === "unavailable") return say("No wallet answered. Open your wallet, unlock it, then try again.");
    // Written for the user by the adapter: a wallet that signed for another network, or cannot do this.
    if (e.code === "wrong-network" || e.code === "unsupported") return say(e.message);
  }
  if (/declin|reject|denied|cancell?ed by|user cancel/.test(d)) return say(declined);
  // Before the timeout rule: "not found" here is the account, not the transaction.
  if (/account not found|resource missing/.test(d)) {
    return say(
      IS_TESTNET
        ? "Your account does not exist on Testnet yet. Fund it with Friendbot (free test XLM), then try again."
        : "Your account does not exist on the network yet. Send it some XLM first, then try again.",
    );
  }
  if (/txinsufficientbalance|tx_insufficient_balance|insufficient balance|insufficient_?fee|txinsufficientfee/.test(d)) {
    return say("Your account does not have enough XLM to pay the network fee. Add a little XLM, then try again.");
  }
  if (/try_again_later/.test(d)) return say("The network is busy right now. Wait a few seconds, then try again.");
  if (/txbad_?seq|bad_seq/.test(d)) return say("Another transaction from your account went first. Try again: you will sign a fresh one.");
  if (/txtoo_?late|too_late|expired|not_found|timed? ?out|timeout/.test(d) && /transaction|tx/.test(d)) {
    return say(
      "The network did not confirm the transaction in time. Open its link first: if it went through, do not sign again; if not, try again and you will sign a fresh one.",
    );
  }
  if (/error\(contract, #10\)/.test(d)) {
    if (action === "deposit") return say("Your wallet holds less of this asset than that amount. Lower the amount, then try again.");
    if (action === "withdraw") return say("The vault holds less of this asset than that amount. Lower the amount, then try again.");
  }
  if (action === "sell") {
    // The pool's own checks (Aquarius): #2006 is its minimum output not met.
    if (/error\(contract, #2006\)|min out|out_?min/.test(d)) {
      return say("The pool would pay less than your minimum, so nothing was sold and the asset is still in your wallet. Wait a moment, or allow more slippage, then try again.");
    }
    if (/error\(contract, #10\)/.test(d)) return say("Your wallet holds less of this asset than that amount, so nothing was sold. Reload the page, then try again.");
  }
  if (/error\(contract, #13\)/.test(d) || /trustline/.test(d)) {
    return say("Your account has no trustline for this asset, so it cannot hold or send it. Add the asset in your wallet first.");
  }
  if (/error\(contract, #14\)/.test(d)) return say("The amount must be above 0.");
  if (/error\(contract, #1\)/.test(d) && (action === "create" || action === "limits" || action === "renew")) {
    return say("The vault refused these limits: one is out of its range, or the end date is not in the future. Check each limit, then try again.");
  }
  if (/error\(contract, #22\)/.test(d)) return say("No owner handover is pending any more. Reload the vault to see its current owner.");
  if (/error\(auth|invalidaction|not authorized|require_auth/.test(d)) {
    if (VAULT_OWNER_ACTIONS.includes(action)) return say("Only the vault's owner can do this. Connect the wallet that owns the vault.");
    return say("Your wallet did not authorize this transaction for the connected account. Reconnect your wallet, then try again.");
  }
  if (/failed to fetch|network ?error|econn|did not answer|timed out/.test(d)) {
    return say("The Stellar network did not answer. Check your connection, then try again.");
  }
  return say(`Could not ${verb}. Nothing changed: try again, and if it keeps failing, open the details below.`);
}

// -- one write at a time -------------------------------------------------------------------------

export interface TxRequest {
  action: TxAction;
  /** What is being done, for example "Deposit 5 USDC". */
  label: string;
  /** Said once confirmed, for example "Deposited 5 USDC." */
  doneText: string;
  /** Builds and submits the transaction with the tracked signer, signed for `source`. */
  send: (signer: Signer, source: string) => Promise<SubmitResult>;
  /** Query prefixes to refetch after it confirms. */
  invalidate?: QueryKey[];
  onConfirmed?: (r: SubmitResult) => void;
}

export interface TxRun {
  action: TxAction;
  label: string;
  doneText: string;
  phase: TxPhase;
  /** Known as soon as the wallet has signed. */
  hash?: string;
  problem?: TxProblem;
}

/**
 * Runs one write at a time: follows its stages, says what went wrong, and refetches what it
 * changed. `busy` is true from the first click until the network answers, and a second `start`
 * while one runs is ignored (a ref, so two clicks in one frame cannot both pass), so a double
 * submit is impossible. `start` resolves with the network's result, or null when the write failed
 * or was ignored.
 */
export function useTx() {
  const wallet = useWallet();
  const queryClient = useQueryClient();
  const [run, setRun] = useState<TxRun | null>(null);
  const live = useRef(0);
  const inFlight = useRef(false);

  const busy = isBusyPhase(run?.phase);

  const start = useCallback(
    async (req: TxRequest): Promise<SubmitResult | null> => {
      const source = wallet.address;
      if (!source || inFlight.current) return null;
      // The demo build signs and sends nothing: one notice, and the page stays as it was.
      if (DEMO) {
        demoBlocked();
        return null;
      }
      inFlight.current = true;
      const id = ++live.current;
      const update = (patch: Partial<TxRun>) => id === live.current && setRun((r) => (r ? { ...r, ...patch } : r));
      setRun({ action: req.action, label: req.label, doneText: req.doneText, phase: "preparing" });
      const tracked = trackSigner(wallet.signer, (phase, hash) => update(hash ? { phase, hash } : { phase }));
      try {
        const r = await req.send(tracked, source);
        update({ phase: "confirmed", hash: r.hash });
        req.onConfirmed?.(r);
        for (const queryKey of req.invalidate ?? []) void queryClient.invalidateQueries({ queryKey });
        return r;
      } catch (e) {
        update({ phase: "failed", problem: describeTxError(e, req.action) });
        return null;
      } finally {
        if (id === live.current) inFlight.current = false;
      }
    },
    [wallet.address, wallet.signer, queryClient],
  );

  /** Clear a finished run (confirmed or failed). Ignored while one is under way. */
  const dismiss = useCallback(() => {
    if (!inFlight.current) setRun(null);
  }, []);

  /** Forget the run entirely, even one under way (its late updates are dropped). */
  const reset = useCallback(() => {
    live.current++;
    inFlight.current = false;
    setRun(null);
  }, []);

  return { run, busy, start, dismiss, reset };
}

export type TxController = ReturnType<typeof useTx>;
