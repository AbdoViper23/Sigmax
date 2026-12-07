/**
 * The demo build's `chain`: the same `Chain` interface, answered from the dataset. Reads return
 * plausible figures (oracle prices, pool reserves and quotes, vault state, governance); every
 * transaction is refused with "Disabled in the demo." before anything is built or signed. A read
 * the dataset does not cover fails loudly instead of reaching a network.
 */

import { Chain, ChainError, type PoolState, type SignalRecord, type SubmitResult, type VaultCheck, type VaultState } from "@sigmax/stellar-client";
import { Address, type Asset, xdr } from "@stellar/stellar-sdk";

import { DEMO_DISABLED, demoBlocked } from "./blocked";
import type { DemoData } from "./data";

const notInDemo = (what: string) => new ChainError(`The demo has no answer for ${what}.`);

/** A stand-in for the RPC server: only what the app reads directly (the test-funds card). */
function demoServer(d: DemoData) {
  const known = {
    getAccountEntry: async (account: string) => {
      if (!d.wallets.has(account)) throw new Error("Account not found");
      return {};
    },
    getAssetBalance: async (account: string, asset: Asset) => {
      const a = d.deployment.assets[asset.getCode()];
      const amount = (a && d.wallets.get(account)?.get(a.token)) ?? 0n;
      return { balanceEntry: { amount: amount.toString() } };
    },
  };
  return new Proxy(known, {
    get(target, prop) {
      if (prop in target) return target[prop as keyof typeof target];
      if (prop === "then") return undefined;
      return () => Promise.reject(notInDemo(`RPC ${String(prop)}`));
    },
  });
}

/** A vault's funding balance that is not the demo follower's: a fixed figure per vault. */
function otherBalance(vault: string): bigint {
  let h = 0;
  for (const c of vault) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return BigInt(800 + (h % 5_200)) * 10_000_000n;
}

export function createDemoChain(d: DemoData): Chain {
  const vaultOf = (vault: string) => d.vaults.find((v) => v.vault === vault) ?? null;
  const isOther = (vault: string) => d.otherVaults.includes(vault);
  const refuse = (): Promise<never> => {
    demoBlocked();
    return Promise.reject(new ChainError(DEMO_DISABLED));
  };

  class DemoChain extends Chain {
    constructor() {
      super(d.deployment);
      Object.defineProperty(this, "server", { value: demoServer(d) });
    }

    async read(contract: string, method: string): Promise<xdr.ScVal> {
      if (contract === d.deployment.contracts.vaultFactory && method === "vault_wasm") return xdr.ScVal.scvBytes(Buffer.from(d.deployment.wasm!.vault!, "hex"));
      const v = vaultOf(contract);
      if (v || isOther(contract)) {
        if (method === "owner") return new Address(v ? v.state.owner : d.otherOwner).toScVal();
        if (method === "paused") return xdr.ScVal.scvBool(v ? v.state.paused : false);
      }
      throw notInDemo(`${method} on ${contract}`);
    }

    submit(): Promise<SubmitResult> {
      return refuse();
    }

    invoke(): Promise<SubmitResult> {
      return refuse();
    }

    async wasmHash(contract: string): Promise<string | null> {
      const { contracts, wasm, assets } = d.deployment;
      if (contract === contracts.signalRegistry) return wasm!.signalRegistry!;
      if (contract === contracts.enclaveRegistry) return wasm!.enclaveRegistry!;
      if (contract === contracts.vaultFactory) return wasm!.vaultFactory!;
      if (vaultOf(contract) || isOther(contract)) return wasm!.vault!;
      if (Object.values(assets).some((a) => a.token === contract)) return null;
      throw notInDemo(`the code of ${contract}`);
    }

    async latestLedger() {
      const elapsed = Math.max(0, Math.floor((Date.now() - d.now) / 5_000));
      return { sequence: d.ledger.sequence + elapsed, closeTime: Math.floor(Date.now() / 1000) };
    }

    async signalRecord(commitment: Uint8Array): Promise<SignalRecord | null> {
      const hex = Buffer.from(commitment).toString("hex");
      for (const l of d.leaders) {
        const s = l.signals.find((x) => x.commitment === hex);
        if (s) return { leader: s.leader, seq: s.seq, ledger: s.ledger, timestamp: BigInt(Math.floor(s.at / 1000)), ciphertextHash: s.tx };
      }
      return null;
    }

    async enclaveEncryptionKey() {
      return new Uint8Array(d.enclave.encryptionKey);
    }

    async enclaveSigningKey() {
      return new Uint8Array(d.enclave.signingKey);
    }

    async pendingKeys() {
      return null;
    }

    async pendingDefaults() {
      return null;
    }

    async admin(): Promise<string> {
      return d.admin;
    }

    async timelockSecs(): Promise<bigint> {
      return BigInt(d.timelockSecs);
    }

    async pendingAdmin() {
      return null;
    }

    async pendingUpgrade() {
      return null;
    }

    private all(): string[] {
      return [...d.vaults.map((v) => v.vault), ...d.otherVaults];
    }

    async vaultCount(): Promise<number> {
      return this.all().length;
    }

    async vaultPage(start: number, limit = 50): Promise<string[]> {
      return this.all().slice(start, start + limit);
    }

    async vaults(): Promise<string[]> {
      return this.all();
    }

    async vaultPolicy(vault: string) {
      const v = vaultOf(vault);
      if (!v) throw notInDemo(`the policy of ${vault}`);
      return v.state.policy;
    }

    async tokenBalance(token: string, owner: string): Promise<bigint> {
      const v = vaultOf(owner);
      if (v) return v.state.balances[token] ?? 0n;
      if (isOther(owner)) return token === d.deployment.assets.USDC!.token ? otherBalance(owner) : 0n;
      return d.wallets.get(owner)?.get(token) ?? 0n;
    }

    async vaultState(vault: string): Promise<VaultState> {
      const v = vaultOf(vault);
      if (!v) throw notInDemo(`vault ${vault}: only the demo follower's vaults open here`);
      return { ...v.state, balances: { ...v.state.balances }, recent: [...v.state.recent] };
    }

    async isSignalUsed(vault: string, commitment: Uint8Array): Promise<boolean> {
      const hex = Buffer.from(commitment).toString("hex");
      return !!vaultOf(vault)?.activity.some((t) => t.signal === hex);
    }

    async verifyVault(state: Pick<VaultState, "vault" | "config">): Promise<VaultCheck> {
      return vaultOf(state.vault) || isOther(state.vault) ? { ok: true } : { ok: false, reason: "it is not a vault of this demo" };
    }

    async pendingOwner(): Promise<string | null> {
      return null;
    }

    async poolState(pool: string): Promise<PoolState> {
      const p = d.pools.get(pool);
      if (!p) throw notInDemo(`pool ${pool}`);
      return { pool, tokens: [...p.tokens], reserves: [...p.reserves], feeBps: p.feeBps };
    }

    /** Constant product with the pool's fee, like an Aquarius standard pool. */
    async estimateSwap(pool: string, inIdx: number, outIdx: number, amountIn: bigint): Promise<bigint> {
      const p = d.pools.get(pool);
      if (!p) throw notInDemo(`pool ${pool}`);
      const rin = p.reserves[inIdx]!;
      const rout = p.reserves[outIdx]!;
      const net = (amountIn * BigInt(10_000 - p.feeBps)) / 10_000n;
      return (net * rout) / (rin + net);
    }

    async oracleState(symbols: string[]) {
      const timestamp = BigInt(Math.floor(Date.now() / 1000) - 45);
      const prices: Record<string, { price: bigint; timestamp: bigint }> = {};
      for (const s of symbols) {
        const token = d.deployment.assets[s]?.token;
        const price = token ? d.oracle.get(token) : undefined;
        if (price !== undefined) prices[s] = { price, timestamp };
      }
      return { decimals: d.oracleDecimals, prices };
    }
  }

  return new DemoChain();
}
