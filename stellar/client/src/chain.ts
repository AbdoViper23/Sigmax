/**
 * Stellar RPC access: contract reads by simulation, and a submit path that works with a local
 * keypair (relayer, scripts) or a browser wallet (web app) through the same `Signer` callback.
 */

import {
  Account,
  Address,
  BASE_FEE,
  Contract,
  Keypair,
  nativeToScVal,
  rpc,
  scValToNative,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";

import type { Deployment } from "./config.js";
import { isTransient, sleep, withRetry } from "./retry.js";
import {
  oracleOtherAsset,
  pendingAdminFromScVal,
  pendingDefaultsFromScVal,
  pendingKeysFromScVal,
  pendingUpgradeFromScVal,
  policyFromScVal,
  policyToScVal,
  priceFromScVal,
  signalRecordFromScVal,
  tradeMarksFromScVal,
  vaultConfigFromScVal,
  type PendingAdmin,
  type PendingDefaults,
  type PendingKeys,
  type PendingUpgrade,
  type Policy,
  type SignalRecord,
  type TradeMark,
  type VaultConfig,
} from "./contracts.js";
import type { PreparedSignal } from "./signal.js";
import { verifyVault, type VaultCheck } from "./verify.js";

/** Signs a transaction envelope (base64 XDR) and returns the signed envelope. */
export type Signer = (txXdr: string, networkPassphrase: string) => Promise<string>;

export function keypairSigner(keypair: Keypair): Signer {
  return async (txXdr, networkPassphrase) => {
    const tx = TransactionBuilder.fromXDR(txXdr, networkPassphrase);
    tx.sign(keypair);
    return tx.toXDR();
  };
}

export interface SubmitResult {
  hash: string;
  returnValue?: xdr.ScVal;
  ledger?: number;
}

export interface VaultState {
  vault: string;
  owner: string;
  config: VaultConfig;
  policy: Policy;
  paused: boolean;
  /** Token contract → balance in base units. */
  balances: Record<string, bigint>;
  recent: TradeMark[];
}

export interface PoolState {
  pool: string;
  tokens: string[];
  reserves: bigint[];
  feeBps: number;
}

export interface OracleState {
  decimals: number;
  prices: Record<string, { price: bigint; timestamp: bigint }>;
}

/**
 * Simulation can come in slightly under what the transaction uses when it is applied (state moves
 * between the two), and the network then fails it with `resource_limit_exceeded`. Pad the declared
 * instructions and I/O, and the resource fee to match. Seen on Testnet with an Aquarius swap.
 */
export function withResourceMargin(sim: rpc.Api.SimulateTransactionSuccessResponse, margin = 0.25): void {
  const data = sim.transactionData.build() as unknown as {
    resources: { instructions: number; diskReadBytes: number; writeBytes: number };
  };
  const pad = (n: number, extra: number) => Math.ceil(n * (1 + margin)) + extra;
  sim.transactionData.setResources(
    pad(data.resources.instructions, 100_000),
    pad(data.resources.diskReadBytes, 1_000),
    pad(data.resources.writeBytes, 1_000),
  );
  const fee = BigInt(sim.minResourceFee);
  const padded = fee + (fee * BigInt(Math.round(margin * 100))) / 100n + 10_000n;
  sim.transactionData.setResourceFee(padded);
  sim.minResourceFee = padded.toString();
}

const bytes = (b: Uint8Array) => xdr.ScVal.scvBytes(Buffer.from(b));

/** Most addresses the Vault Factory returns from one `vaults(start, limit)` call. */
export const VAULT_PAGE = 50;

/** Thrown when a simulation or transaction fails; carries the RPC's own error text. */
export class ChainError extends Error {
  constructor(
    message: string,
    readonly detail?: string,
  ) {
    super(detail ? `${message}: ${detail}` : message);
  }
}

export class Chain {
  readonly server: rpc.Server;
  readonly passphrase: string;
  private readonly readSource: string;

  constructor(
    readonly deployment: Deployment,
    opts: { readSource?: string; rpcUrl?: string } = {},
  ) {
    const url = opts.rpcUrl ?? deployment.rpcUrl;
    this.server = new rpc.Server(url, { allowHttp: url.startsWith("http://") });
    this.passphrase = deployment.networkPassphrase;
    // Simulation needs an existing source account; the deployer always exists.
    this.readSource = opts.readSource ?? deployment.admin;
  }

  /** Call a read-only contract function by simulation. */
  async read(contract: string, method: string, args: xdr.ScVal[] = []): Promise<xdr.ScVal> {
    const tx = new TransactionBuilder(new Account(this.readSource, "0"), {
      fee: BASE_FEE,
      networkPassphrase: this.passphrase,
    })
      .addOperation(new Contract(contract).call(method, ...args))
      .setTimeout(30)
      .build();
    const sim = await withRetry(() => this.server.simulateTransaction(tx));
    if (rpc.Api.isSimulationError(sim)) throw new ChainError(`${method} on ${contract} failed`, sim.error);
    const retval = (sim as rpc.Api.SimulateTransactionSuccessResponse).result?.retval;
    if (!retval) throw new ChainError(`${method} on ${contract} returned nothing`);
    return retval;
  }

  /**
   * Simulate, assemble, sign and submit one operation from `source`, then wait for the result.
   * Simulation runs with the operation's authorization entries in enforcing mode, so a custom
   * account's `__check_auth` (the vault's) runs and its storage reads land in the footprint.
   */
  async submit(source: string, signer: Signer, op: xdr.Operation, timeoutSecs = 60): Promise<SubmitResult> {
    const account = await withRetry(() => this.server.getAccount(source));
    const tx = new TransactionBuilder(account, { fee: (Number(BASE_FEE) * 10).toString(), networkPassphrase: this.passphrase })
      .addOperation(op)
      .setTimeout(timeoutSecs)
      .build();
    const sim = await withRetry(() => this.server.simulateTransaction(tx));
    if (rpc.Api.isSimulationError(sim)) throw new ChainError("simulation failed", sim.error);
    withResourceMargin(sim as rpc.Api.SimulateTransactionSuccessResponse);
    const prepared = rpc.assembleTransaction(tx, sim).build();
    const signed = TransactionBuilder.fromXDR(await signer(prepared.toXDR(), this.passphrase), this.passphrase);
    // Resending the identical signed envelope is idempotent (same hash, same sequence number), so a
    // dropped connection during send is retried by sending it again, never by rebuilding it.
    const hash = Buffer.from(signed.hash()).toString("hex");
    for (let attempt = 1; ; attempt++) {
      try {
        const sent = await this.server.sendTransaction(signed);
        if (sent.status === "ERROR") throw new ChainError("send ERROR", sent.errorResult?.toXDR("base64"));
        if (sent.status === "TRY_AGAIN_LATER") {
          if (attempt >= 5) throw new ChainError("send TRY_AGAIN_LATER");
          await sleep(2_000 * attempt);
          continue;
        }
        break; // PENDING or DUPLICATE
      } catch (e) {
        if (!isTransient(e) || attempt >= 5) throw e;
        await sleep(2_000 * attempt);
      }
    }
    const sent = { hash };
    const done = await withRetry(() => this.server.pollTransaction(hash, { attempts: 30 }), 5);
    if (done.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
      const result = (done as { resultXdr?: { toXDR(f: "base64"): string } }).resultXdr;
      throw new ChainError(`transaction ${sent.hash} ${done.status}`, result?.toXDR("base64"));
    }
    return { hash: sent.hash, returnValue: done.returnValue, ledger: done.ledger };
  }

  /** Invoke `contract.method(args)` from `source`. */
  invoke(source: string, signer: Signer, contract: string, method: string, args: xdr.ScVal[] = []): Promise<SubmitResult> {
    return this.submit(source, signer, new Contract(contract).call(method, ...args));
  }

  /**
   * Hex Wasm hash the contract instance currently runs, or null when it is not a Wasm contract (a
   * Stellar Asset Contract). Throws when no such contract exists.
   */
  async wasmHash(contract: string): Promise<string | null> {
    const { val } = await withRetry(() => this.server.getContractData(contract, xdr.ScVal.scvLedgerKeyContractInstance()));
    if (val.type !== "contractData" || val.contractData.val.type !== "scvContractInstance") {
      throw new ChainError(`${contract} has no contract instance`);
    }
    const { executable } = val.contractData.val.instance;
    return executable.type === "contractExecutableWasm" ? Buffer.from(executable.wasmHash.value).toString("hex") : null;
  }

  async latestLedger(): Promise<{ sequence: number; closeTime: number }> {
    const l = (await this.server.getLatestLedger()) as rpc.Api.GetLatestLedgerResponse & { closeTime?: string };
    return {
      sequence: l.sequence,
      closeTime: l.closeTime ? Number(l.closeTime) : Math.floor(Date.now() / 1000),
    };
  }

  // -- registries -----------------------------------------------------------------------

  /**
   * `SignalRegistry.commit(leader, inner, ciphertext_hash)`, signed by the leader. Throws if the
   * registry stored the signal under another commitment than `signal.commitment`, which would mean
   * this client and the contract derive commitments differently.
   */
  async commitSignal(
    leader: string,
    signer: Signer,
    signal: Pick<PreparedSignal, "inner" | "ciphertextHash" | "commitment">,
  ): Promise<SubmitResult> {
    const sent = await this.invoke(leader, signer, this.deployment.contracts.signalRegistry, "commit", [
      new Address(leader).toScVal(),
      bytes(signal.inner),
      bytes(signal.ciphertextHash),
    ]);
    const stored = sent.returnValue && Buffer.from(scValToNative(sent.returnValue) as Uint8Array).toString("hex");
    if (stored !== Buffer.from(signal.commitment).toString("hex")) {
      throw new ChainError(`commit ${sent.hash} stored the signal under another commitment`, stored);
    }
    return sent;
  }

  async signalRecord(commitment: Uint8Array): Promise<SignalRecord | null> {
    const v = await this.read(this.deployment.contracts.signalRegistry, "get", [
      xdr.ScVal.scvBytes(Buffer.from(commitment)),
    ]);
    return signalRecordFromScVal(v);
  }

  /** The enclave's 65-byte secp256k1 encryption key from the Enclave Registry, or null. */
  async enclaveEncryptionKey(): Promise<Uint8Array | null> {
    const v = await this.read(this.deployment.contracts.enclaveRegistry, "encryption_key");
    if (v.type === "scvVoid") return null;
    return new Uint8Array(scValToNative(v) as Uint8Array);
  }

  async enclaveSigningKey(): Promise<Uint8Array | null> {
    const v = await this.read(this.deployment.contracts.enclaveRegistry, "signing_key");
    if (v.type === "scvVoid") return null;
    return new Uint8Array(scValToNative(v) as Uint8Array);
  }

  /** Enclave keys proposed to the Enclave Registry and not yet applied or cancelled. */
  async pendingKeys(): Promise<PendingKeys | null> {
    return pendingKeysFromScVal(await this.read(this.deployment.contracts.enclaveRegistry, "pending_keys"));
  }

  /** Vault Wasm and config proposed to the Vault Factory and not yet applied or cancelled. */
  async pendingDefaults(): Promise<PendingDefaults | null> {
    return pendingDefaultsFromScVal(await this.read(this.deployment.contracts.vaultFactory, "pending_defaults"));
  }

  // -- governance (Signal Registry, Enclave Registry, Vault Factory) -------------------------

  async admin(contract: string): Promise<string> {
    return scValToNative(await this.read(contract, "admin")) as string;
  }

  /** Seconds a proposal on `contract` waits before it can be applied. */
  async timelockSecs(contract: string): Promise<bigint> {
    return BigInt(scValToNative(await this.read(contract, "timelock_secs")) as bigint);
  }

  async pendingAdmin(contract: string): Promise<PendingAdmin | null> {
    return pendingAdminFromScVal(await this.read(contract, "pending_admin"));
  }

  async pendingUpgrade(contract: string): Promise<PendingUpgrade | null> {
    return pendingUpgradeFromScVal(await this.read(contract, "pending_upgrade"));
  }

  // -- vaults -----------------------------------------------------------------------------

  /** Number of vaults the factory has deployed: the length of its on-chain index. */
  async vaultCount(): Promise<number> {
    return Number(scValToNative(await this.read(this.deployment.contracts.vaultFactory, "vault_count")));
  }

  /** Vault addresses at indices `start..start+limit` of the factory's index (it returns at most 50). */
  async vaultPage(start: number, limit = VAULT_PAGE): Promise<string[]> {
    return scValToNative(
      await this.read(this.deployment.contracts.vaultFactory, "vaults", [xdr.ScVal.scvU32(start), xdr.ScVal.scvU32(limit)]),
    ) as string[];
  }

  /** Every vault the factory deployed, from its on-chain index. */
  async vaults(): Promise<string[]> {
    const count = await this.vaultCount();
    const out: string[] = [];
    for (let start = 0; start < count; start += VAULT_PAGE) out.push(...(await this.vaultPage(start)));
    return out;
  }

  /** A vault's current policy, without the rest of its state. */
  async vaultPolicy(vault: string): Promise<Policy> {
    return policyFromScVal(await this.read(vault, "policy"));
  }

  async tokenBalance(token: string, owner: string): Promise<bigint> {
    return BigInt(scValToNative(await this.read(token, "balance", [new Address(owner).toScVal()])) as bigint);
  }

  async vaultState(vault: string): Promise<VaultState> {
    const [owner, config, policy, paused, recent] = await Promise.all([
      this.read(vault, "owner"),
      this.read(vault, "config"),
      this.read(vault, "policy"),
      this.read(vault, "paused"),
      this.read(vault, "recent_trades"),
    ]);
    const p = policyFromScVal(policy);
    const balances = await Promise.all(p.assets.map((a) => this.tokenBalance(a.token, vault)));
    return {
      vault,
      owner: scValToNative(owner) as string,
      config: vaultConfigFromScVal(config),
      policy: p,
      paused: scValToNative(paused) as boolean,
      balances: Object.fromEntries(p.assets.map((a, i) => [a.token, balances[i]!])),
      recent: tradeMarksFromScVal(recent),
    };
  }

  async isSignalUsed(vault: string, commitment: Uint8Array): Promise<boolean> {
    return scValToNative(
      await this.read(vault, "is_signal_used", [xdr.ScVal.scvBytes(Buffer.from(commitment))]),
    ) as boolean;
  }

  /**
   * Check a vault against this chain's deployment file: its registries, its oracle and the code it
   * runs (see `verifyVault`). Run it before offering a deposit into a vault.
   */
  async verifyVault(state: Pick<VaultState, "vault" | "config">): Promise<VaultCheck> {
    return verifyVault({ config: state.config, wasmHash: await this.wasmHash(state.vault) }, this.deployment);
  }

  /** Replace a vault's policy. Signed by the vault owner. */
  setPolicy(owner: string, signer: Signer, vault: string, policy: Policy): Promise<SubmitResult> {
    return this.invoke(owner, signer, vault, "set_policy", [policyToScVal(policy)]);
  }

  /** Propose `newOwner` as the vault's owner, replacing any earlier proposal. Signed by the owner. */
  proposeOwner(owner: string, signer: Signer, vault: string, newOwner: string): Promise<SubmitResult> {
    return this.invoke(owner, signer, vault, "propose_owner", [new Address(newOwner).toScVal()]);
  }

  /** Take over a vault. Signed by the proposed owner, who must also be the source. */
  acceptOwner(newOwner: string, signer: Signer, vault: string): Promise<SubmitResult> {
    return this.invoke(newOwner, signer, vault, "accept_owner");
  }

  /** Withdraw a pending owner proposal. Signed by the owner. */
  cancelOwner(owner: string, signer: Signer, vault: string): Promise<SubmitResult> {
    return this.invoke(owner, signer, vault, "cancel_owner");
  }

  /** The proposed owner of a vault, or null when no handover is pending. */
  async pendingOwner(vault: string): Promise<string | null> {
    const v = await this.read(vault, "pending_owner");
    return v.type === "scvVoid" ? null : (scValToNative(v) as string);
  }

  // -- venues and oracle --------------------------------------------------------------------

  /** Live state of an Aquarius pool (`fee_fraction` is in basis points). */
  async poolState(pool: string): Promise<PoolState> {
    const [tokens, reserves, fee] = await Promise.all([
      this.read(pool, "get_tokens"),
      this.read(pool, "get_reserves"),
      this.read(pool, "get_fee_fraction"),
    ]);
    return {
      pool,
      tokens: scValToNative(tokens) as string[],
      reserves: (scValToNative(reserves) as bigint[]).map(BigInt),
      feeBps: Number(scValToNative(fee)),
    };
  }

  /** Aquarius' own quote for a pool swap. */
  async estimateSwap(pool: string, inIdx: number, outIdx: number, amountIn: bigint): Promise<bigint> {
    return BigInt(
      scValToNative(
        await this.read(pool, "estimate_swap", [
          xdr.ScVal.scvU32(inIdx),
          xdr.ScVal.scvU32(outIdx),
          nativeToScVal(amountIn, { type: "u128" }),
        ]),
      ) as bigint,
    );
  }

  async oracleState(symbols: string[], oracle = this.deployment.oracle): Promise<OracleState> {
    const [decimals, ...prices] = await Promise.all([
      this.read(oracle, "decimals"),
      ...symbols.map((s) => this.read(oracle, "lastprice", [oracleOtherAsset(s)])),
    ]);
    const out: OracleState["prices"] = {};
    symbols.forEach((s, i) => {
      const p = priceFromScVal(prices[i]!);
      if (p) out[s] = p;
    });
    return { decimals: Number(scValToNative(decimals!)), prices: out };
  }
}
