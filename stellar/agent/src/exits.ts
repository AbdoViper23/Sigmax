/**
 * Owners' exits: "Exit now" on a vault is two transactions from the owner's wallet, because the
 * deployed vault cannot swap for its owner: (1) `vault.withdraw(asset, amount, owner)`, then (2)
 * `pool.swap(owner, in_idx, out_idx, amount, min_out)` selling that asset for the vault's funding
 * asset through the vault's own allowlisted pool. The web app reports both hashes:
 *
 *   POST /vaults/:vault/exits { withdrawTx, saleTx }   with the owner's session token
 *
 * and the relay checks them on-chain (RPC `getTransaction`), never trusting the request:
 * - both transactions succeeded;
 * - the withdrawal is one top-level call `withdraw(token, amount, to)` of this vault, `to` is the
 *   vault's owner (the caller), and the vault published its `withdrawn` event with the same token,
 *   amount and recipient;
 * - the token is the asset of a position of this vault: the position the withdrawal took the asset
 *   out of, once the indexer has read it, or before then a position of the vault open in it now;
 * - the sale is one top-level call `swap(user, in_idx, out_idx, in_amount, out_min)` of a pool the
 *   vault's current policy allowlists, `user` is the owner, and the policy's token order for that
 *   pool makes it a sale of the asset for the position's funding asset;
 * - the sale came after the withdrawal (ledger, then order in the ledger) and at most an hour after
 *   it (ledger close times);
 * - sold and received are read from the token contracts' `transfer` events (owner to pool of the
 *   asset, pool to owner of the funding asset), and must agree with the call's `in_amount` and the
 *   swap's return value; it sold no more than the withdrawal took out.
 *
 * A verified exit is kept in the data file (`OwnerExit`, `index-store.ts`) and the position model
 * (`positions.ts`) ends the position with it: `closedBy: "owner_exit"` and a last exit
 * `{ via: "wallet", tx: saleTx, withdrawTx, sold, received }`, with the result realized. Each
 * transaction backs one exit only: the same pair again answers the kept record (200); either hash
 * used with another answers 409.
 *
 * Answers: 201 `{ exit, position, pending }` (`pending`: the indexer has not read the withdrawal
 * yet; the position shows the exit once it has), 200 the same for a pair already kept, else
 * `{ error, code }` with 400 `bad_request`, 401 `no_session`, 403 `not_owner`, 404 `not_a_vault`,
 * 409 `already_recorded`, 422 (the check that failed, see `ExitCode`), 502 `chain_unavailable`,
 * 503 `indexing`.
 */

import { Address, FeeBumpTransaction, scValToNative, StrKey, TransactionBuilder, xdr } from "@stellar/stellar-sdk";

import type { IndexStore, OwnerExit } from "./index-store.js";
import type { VaultPosition } from "./positions.js";

/** Longest time from the withdrawal to the sale, in seconds. */
export const MAX_SALE_DELAY_SECS = 3_600;

export type ExitCode =
  | "bad_request"
  | "no_session"
  | "not_owner"
  | "not_a_vault"
  | "indexing"
  | "already_recorded"
  | "chain_unavailable"
  | "withdraw_not_found"
  | "withdraw_failed"
  | "not_a_withdrawal"
  | "withdraw_not_to_owner"
  | "no_open_position"
  | "sale_not_found"
  | "sale_failed"
  | "not_a_sale"
  | "sale_not_by_owner"
  | "pool_not_allowlisted"
  | "wrong_pair"
  | "sale_before_withdrawal"
  | "sale_too_late"
  | "sale_unreadable"
  | "sold_more_than_withdrawn";

/** A `getTransaction` answer as the RPC sends it (base64 XDR), what `exits.ts` reads of it. */
export interface RawTx {
  status: string;
  ledger?: number;
  /** Ledger close time, Unix seconds (the RPC sends a string). */
  createdAt?: number | string;
  applicationOrder?: number;
  envelopeXdr?: string;
  resultMetaXdr?: string;
  events?: { contractEventsXdr?: string[][] };
}

export interface TxSource {
  /** The raw `getTransaction` answer; throws when the RPC cannot be read. */
  rawTransaction(hash: string): Promise<RawTx>;
}

/** The parts of a vault's policy the sale is checked against. */
export interface ExitPolicy {
  fundingAsset: string;
  venues: readonly { pool: string; tokens: readonly string[] }[];
}

/** What the read API tells the recorder (see `ReadApi`). */
export interface ExitReads {
  readonly ready: boolean;
  isVaultAddress(vault: string): boolean;
  isOwner(vault: string, address: string): Promise<boolean>;
  /**
   * The position the withdrawal `withdrawTx` of `asset` (in `ledger`) took out of, once the indexer
   * has read that ledger (`indexed`); before then, the vault's position open in `asset` now. Null
   * when there is none.
   */
  exitTarget(vault: string, asset: string, withdrawTx: string, ledger: number): { indexed: boolean; position: VaultPosition | null };
  /** The vault position with this id, as served to its owner. */
  vaultPosition(vault: string, id: string): VaultPosition | null;
}

export interface ExitRecorderOptions {
  store: Pick<IndexStore, "ownerExitOf" | "addOwnerExit" | "save">;
  read: ExitReads;
  txs: TxSource;
  /** The vault's current policy, read from the chain. */
  policyOf(vault: string): Promise<ExitPolicy>;
  networkPassphrase: string;
  now?: () => number;
}

export interface ExitAnswer {
  status: number;
  body: unknown;
}

const HASH = /^[0-9a-f]{64}$/;

const refuse = (status: number, code: ExitCode, error: string): ExitAnswer => ({ status, body: { error, code } });

class Refusal extends Error {
  constructor(
    readonly code: ExitCode,
    message: string,
  ) {
    super(message);
  }
}

export class ExitRecorder {
  private readonly now: () => number;

  constructor(private readonly o: ExitRecorderOptions) {
    this.now = o.now ?? Date.now;
  }

  /** Check and keep an exit; `viewer` is the caller's session address (null without one). */
  async record(vault: string, viewer: string | null, body: unknown): Promise<ExitAnswer> {
    if (viewer === null) return refuse(401, "no_session", "recording an exit needs the vault owner's session: sign in with the owner's wallet");
    if (!StrKey.isValidContract(vault)) return refuse(400, "bad_request", "not a C... contract address");
    const b = (body ?? {}) as { withdrawTx?: unknown; saleTx?: unknown };
    const withdrawTx = typeof b.withdrawTx === "string" ? b.withdrawTx.trim().toLowerCase() : "";
    const saleTx = typeof b.saleTx === "string" ? b.saleTx.trim().toLowerCase() : "";
    if (!HASH.test(withdrawTx) || !HASH.test(saleTx)) return refuse(400, "bad_request", "withdrawTx and saleTx must be transaction hashes (64 hex characters)");
    if (withdrawTx === saleTx) return refuse(400, "bad_request", "withdrawTx and saleTx must be two different transactions");
    if (!this.o.read.ready) return refuse(503, "indexing", "the relay is still reading the chain; try again shortly");
    if (!this.o.read.isVaultAddress(vault)) return refuse(404, "not_a_vault", "not a vault of this deployment's factory");

    let owner: boolean;
    try {
      owner = await this.o.read.isOwner(vault, viewer);
    } catch {
      return refuse(502, "chain_unavailable", "the vault's owner could not be read; try again shortly");
    }
    if (!owner) return refuse(403, "not_owner", "only the vault's owner can record an exit from it");

    const kept = this.o.store.ownerExitOf(withdrawTx, saleTx);
    if (kept) return this.keptAnswer(kept, vault, withdrawTx, saleTx);

    let w: RawTx;
    let s: RawTx;
    try {
      [w, s] = await Promise.all([this.o.txs.rawTransaction(withdrawTx), this.o.txs.rawTransaction(saleTx)]);
    } catch {
      return refuse(502, "chain_unavailable", "the transactions could not be read from the chain; try again shortly");
    }

    let exit: OwnerExit;
    let target: { indexed: boolean; position: VaultPosition };
    try {
      const withdrawal = checkWithdrawal(w, vault, viewer, this.o.networkPassphrase);
      const found = this.o.read.exitTarget(vault, withdrawal.token, withdrawTx, withdrawal.ledger);
      if (found.position === null) {
        throw new Refusal("no_open_position", "the withdrawal is not of an open trade of this vault: it holds no open position in that asset");
      }
      target = { indexed: found.indexed, position: found.position };
      let policy: ExitPolicy;
      try {
        policy = await this.o.policyOf(vault);
      } catch {
        return refuse(502, "chain_unavailable", "the vault's policy could not be read; try again shortly");
      }
      const sale = checkSale(s, viewer, withdrawal, target.position.fundingAsset, policy, this.o.networkPassphrase);
      exit = {
        vault,
        owner: viewer,
        asset: withdrawal.token,
        fundingAsset: target.position.fundingAsset,
        pool: sale.pool,
        withdrawTx,
        withdrawLedger: withdrawal.ledger,
        withdrawAt: iso(withdrawal.createdAt),
        withdrawn: withdrawal.amount.toString(),
        saleTx,
        saleLedger: sale.ledger,
        saleAt: iso(sale.createdAt),
        sold: sale.sold.toString(),
        received: sale.received.toString(),
        recordedAt: new Date(this.now()).toISOString(),
      };
    } catch (e) {
      if (e instanceof Refusal) return refuse(422, e.code, e.message);
      throw e;
    }

    const stored = this.o.store.addOwnerExit(exit);
    if (stored !== exit) return this.keptAnswer(stored, vault, withdrawTx, saleTx);
    await this.o.store.save();
    return { status: 201, body: this.answerBody(stored, target.position.id) };
  }

  private keptAnswer(kept: OwnerExit, vault: string, withdrawTx: string, saleTx: string): ExitAnswer {
    if (kept.vault !== vault || kept.withdrawTx !== withdrawTx || kept.saleTx !== saleTx) {
      return refuse(409, "already_recorded", "one of these transactions is already recorded with another exit");
    }
    const id = this.o.read.exitTarget(vault, kept.asset, withdrawTx, kept.withdrawLedger).position?.id ?? null;
    return { status: 200, body: this.answerBody(kept, id) };
  }

  private answerBody(exit: OwnerExit, positionId: string | null): { exit: OwnerExit; position: VaultPosition | null; pending: boolean } {
    const position = positionId === null ? null : this.o.read.vaultPosition(exit.vault, positionId);
    const pending = !position?.exits.some((x) => x.via === "wallet" && x.tx === exit.saleTx);
    return { exit, position, pending };
  }
}

// -- reading the two transactions ---------------------------------------------------------------

interface Call {
  contract: string;
  fn: string;
  args: xdr.ScVal[];
}

interface Ev {
  contract: string;
  topics: unknown[];
  data: unknown;
}

interface Withdrawal {
  token: string;
  amount: bigint;
  ledger: number;
  order: number;
  createdAt: number;
}

interface Sale {
  pool: string;
  sold: bigint;
  received: bigint;
  ledger: number;
  createdAt: number;
}

/** The withdrawal's token, amount and place in the chain, or a refusal saying what is wrong. */
export function checkWithdrawal(raw: RawTx, vault: string, owner: string, passphrase: string): Withdrawal {
  if (raw.status === "NOT_FOUND") throw new Refusal("withdraw_not_found", "the withdrawal transaction is not on the chain (or no longer kept by the RPC)");
  if (raw.status !== "SUCCESS") throw new Refusal("withdraw_failed", "the withdrawal transaction failed");
  const call = topCall(raw, passphrase);
  if (!call || call.contract !== vault || call.fn !== "withdraw" || call.args.length !== 3) {
    throw new Refusal("not_a_withdrawal", "the transaction is not a withdrawal from this vault");
  }
  const [token, amount, to] = call.args.map(native);
  if (typeof token !== "string" || typeof amount !== "bigint" || typeof to !== "string" || amount <= 0n) {
    throw new Refusal("not_a_withdrawal", "the transaction is not a withdrawal from this vault");
  }
  if (to !== owner) throw new Refusal("withdraw_not_to_owner", "the withdrawal did not go to the vault's owner");
  const published = events(raw).some((e) => {
    if (e.contract !== vault || e.topics[0] !== "withdrawn" || e.topics[1] !== token) return false;
    const d = e.data as { amount?: unknown; to?: unknown } | null;
    return d !== null && typeof d === "object" && d.amount === amount && d.to === to;
  });
  if (!published) throw new Refusal("not_a_withdrawal", "the vault published no matching withdrawal");
  return { token, amount, ...place(raw) };
}

/** The sale's pool, amounts and time, checked against the withdrawal and the vault's policy. */
export function checkSale(raw: RawTx, owner: string, w: Withdrawal, funding: string, policy: ExitPolicy, passphrase: string): Sale {
  if (raw.status === "NOT_FOUND") throw new Refusal("sale_not_found", "the sale transaction is not on the chain (or no longer kept by the RPC)");
  if (raw.status !== "SUCCESS") throw new Refusal("sale_failed", "the sale transaction failed");
  const call = topCall(raw, passphrase);
  if (!call || call.fn !== "swap" || call.args.length !== 5) throw new Refusal("not_a_sale", "the transaction is not a pool swap");
  const [user, inIdx, outIdx, inAmount] = call.args.map(native);
  if (typeof user !== "string" || typeof inIdx !== "number" || typeof outIdx !== "number" || typeof inAmount !== "bigint") {
    throw new Refusal("not_a_sale", "the transaction is not a pool swap");
  }
  if (user !== owner) throw new Refusal("sale_not_by_owner", "the sale was not made by the vault's owner");
  const venue = policy.venues.find((v) => v.pool === call.contract);
  if (!venue) throw new Refusal("pool_not_allowlisted", "the sale did not go through a pool the vault allowlists");
  if (venue.tokens[inIdx] !== w.token || venue.tokens[outIdx] !== funding) {
    throw new Refusal("wrong_pair", "the sale did not sell the withdrawn asset for the vault's funding asset");
  }
  const at = place(raw);
  if (at.ledger < w.ledger || (at.ledger === w.ledger && at.order <= w.order)) {
    throw new Refusal("sale_before_withdrawal", "the sale came before the withdrawal");
  }
  if (at.createdAt - w.createdAt > MAX_SALE_DELAY_SECS) throw new Refusal("sale_too_late", "the sale came more than an hour after the withdrawal");

  const evs = events(raw);
  const sold = transfers(evs, w.token, owner, call.contract);
  const received = transfers(evs, funding, call.contract, owner);
  const returned = returnValue(raw);
  if (sold !== inAmount || received <= 0n || (returned !== null && returned !== received)) {
    throw new Refusal("sale_unreadable", "the sale's amounts could not be read consistently from its events");
  }
  if (sold > w.amount) throw new Refusal("sold_more_than_withdrawn", "the sale sold more of the asset than the withdrawal took out");
  return { pool: call.contract, sold, received, ledger: at.ledger, createdAt: at.createdAt };
}

/** The transaction's one operation as a contract call, or null when it is anything else. */
function topCall(raw: RawTx, passphrase: string): Call | null {
  if (!raw.envelopeXdr) return null;
  try {
    const t = TransactionBuilder.fromXDR(raw.envelopeXdr, passphrase);
    const tx = t instanceof FeeBumpTransaction ? t.innerTransaction : t;
    if (tx.operations.length !== 1) return null;
    const op = tx.operations[0]!;
    if (op.type !== "invokeHostFunction") return null;
    const fn = op.func as unknown as { type?: string; invokeContract?: { contractAddress: xdr.ScAddress; functionName: unknown; args: xdr.ScVal[] } };
    if (fn.type !== "hostFunctionTypeInvokeContract" || !fn.invokeContract) return null;
    const ic = fn.invokeContract;
    return { contract: Address.fromScAddress(ic.contractAddress).toString(), fn: String(ic.functionName), args: [...ic.args] };
  } catch {
    return null;
  }
}

/** Every contract event of the transaction, decoded (one that does not decode is left out). */
function events(raw: RawTx): Ev[] {
  const out: Ev[] = [];
  for (const list of raw.events?.contractEventsXdr ?? []) {
    for (const b64 of list) {
      try {
        const e = xdr.ContractEvent.fromXDR(b64, "base64") as unknown as {
          contractId: { value: Uint8Array } | null;
          body: { v0?: { topics: xdr.ScVal[]; data: xdr.ScVal } };
        };
        if (!e.contractId || !e.body.v0) continue;
        out.push({ contract: StrKey.encodeContract(Buffer.from(e.contractId.value)), topics: e.body.v0.topics.map(native), data: native(e.body.v0.data) });
      } catch {
        // not a contract event this module reads
      }
    }
  }
  return out;
}

/** The sum of `token`'s `transfer` events from `from` to `to` (amount as an i128, or a map with `amount`). */
function transfers(evs: Ev[], token: string, from: string, to: string): bigint {
  let sum = 0n;
  for (const e of evs) {
    if (e.contract !== token || e.topics[0] !== "transfer" || e.topics[1] !== from || e.topics[2] !== to) continue;
    const amount = typeof e.data === "bigint" ? e.data : (e.data as { amount?: unknown } | null)?.amount;
    if (typeof amount === "bigint") sum += amount;
  }
  return sum;
}

/** The invocation's return value as an integer, or null when the meta has none. */
function returnValue(raw: RawTx): bigint | null {
  if (!raw.resultMetaXdr) return null;
  try {
    const meta = xdr.TransactionMeta.fromXDR(raw.resultMetaXdr, "base64") as unknown as {
      v3?: { sorobanMeta?: { returnValue?: xdr.ScVal | null } | null };
      v4?: { sorobanMeta?: { returnValue?: xdr.ScVal | null } | null };
    };
    const rv = meta.v4?.sorobanMeta?.returnValue ?? meta.v3?.sorobanMeta?.returnValue ?? null;
    if (rv === null) return null;
    const v = native(rv);
    return typeof v === "bigint" ? v : null;
  } catch {
    return null;
  }
}

function place(raw: RawTx): { ledger: number; order: number; createdAt: number } {
  return { ledger: raw.ledger ?? 0, order: raw.applicationOrder ?? 0, createdAt: Number(raw.createdAt ?? 0) };
}

function native(v: xdr.ScVal): unknown {
  try {
    return scValToNative(v);
  } catch {
    return undefined;
  }
}

const iso = (secs: number) => new Date(secs * 1000).toISOString();

/** A `TxSource` over the RPC: its raw `getTransaction` answer (base64 XDR, as the fixtures keep it). */
export function rpcTxSource(server: { _getTransaction(hash: string): Promise<unknown> }): TxSource {
  return { rawTransaction: async (hash) => (await server._getTransaction(hash)) as RawTx };
}
