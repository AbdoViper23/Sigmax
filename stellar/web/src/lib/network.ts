/**
 * Reads for the transparency page: each admin contract's code and governance state, read live
 * from Stellar and set beside what the deployment file says. Grouped into two queries so the page
 * makes a handful of simulations, not dozens.
 */

import type { PendingAdmin, PendingDefaults, PendingKeys, PendingUpgrade } from "@sigmax/stellar-client";
import { scValToNative } from "@stellar/stellar-sdk";
import { useQuery } from "@tanstack/react-query";

import { chain, deployment } from "./deployment";

const MINUTE = 60_000;

export type AdminContract = "signalRegistry" | "enclaveRegistry" | "vaultFactory";
export const ADMIN_CONTRACTS: readonly AdminContract[] = ["signalRegistry", "enclaveRegistry", "vaultFactory"];

export const contractLabel: Record<AdminContract, string> = {
  signalRegistry: "Signal Registry",
  enclaveRegistry: "Enclave Registry",
  vaultFactory: "Vault Factory",
};

export interface ContractGovernance {
  contract: AdminContract;
  address: string;
  /** Hex Wasm hash the instance runs now. */
  wasmHash: string | null;
  /** What the deployment file says it should run. */
  expectedWasm: string | null;
  admin: string;
  timelockSecs: number;
  pendingAdmin: PendingAdmin | null;
  pendingUpgrade: PendingUpgrade | null;
}

export interface Governance {
  contracts: ContractGovernance[];
  pendingKeys: PendingKeys | null;
  pendingDefaults: PendingDefaults | null;
  /** Hex Wasm hash the factory gives every new vault (`vault_wasm`). */
  vaultWasm: string | null;
  /** Close time of the latest ledger (Unix seconds): the clock proposals are timed against. */
  ledgerTime: number;
  ledger: number;
}

export const networkKeys = {
  governance: () => ["chain", "governance"] as const,
};

/** Code, admin, timelock and pending proposals of the three admin contracts, read on-chain. */
export function useGovernance() {
  return useQuery({
    queryKey: networkKeys.governance(),
    queryFn: async (): Promise<Governance> => {
      const [contracts, pendingKeys, pendingDefaults, vaultWasm, latest] = await Promise.all([
        Promise.all(
          ADMIN_CONTRACTS.map(async (name): Promise<ContractGovernance> => {
            const address = deployment.contracts[name];
            const [wasmHash, admin, timelock, pendingAdmin, pendingUpgrade] = await Promise.all([
              chain.wasmHash(address),
              chain.admin(address),
              chain.timelockSecs(address),
              chain.pendingAdmin(address),
              chain.pendingUpgrade(address),
            ]);
            return {
              contract: name,
              address,
              wasmHash,
              expectedWasm: deployment.wasm?.[name] ?? null,
              admin,
              timelockSecs: Number(timelock),
              pendingAdmin,
              pendingUpgrade,
            };
          }),
        ),
        chain.pendingKeys(),
        chain.pendingDefaults(),
        chain.read(deployment.contracts.vaultFactory, "vault_wasm").then((v) => hexOf(scValToNative(v) as Uint8Array | null)),
        chain.latestLedger(),
      ]);
      return { contracts, pendingKeys, pendingDefaults, vaultWasm, ledgerTime: latest.closeTime, ledger: latest.sequence };
    },
    staleTime: 2 * MINUTE,
  });
}

const hexOf = (b: Uint8Array | null) => (b ? Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("") : null);

/** The network page's tabs, each holding one or more sections (their ids are the URL hashes). */
export const NETWORK_TABS = [
  { id: "enclave", label: "Enclave", sections: ["enclave"] },
  { id: "contracts", label: "Contracts", sections: ["contracts", "governance"] },
  { id: "market", label: "Pool and index", sections: ["market", "indexer"] },
  { id: "verify", label: "Verify", sections: ["verify"] },
  { id: "risks", label: "Risks", sections: ["risks"] },
] as const;

export type NetworkTab = (typeof NETWORK_TABS)[number]["id"];

/** The tab that holds a section id (a URL hash without "#"); "enclave" for anything else. */
export function networkTabFor(hash: string): NetworkTab {
  return NETWORK_TABS.find((t) => (t.sections as readonly string[]).includes(hash))?.id ?? "enclave";
}

/** One pending proposal, in words. */
export interface Proposal {
  contract: string;
  what: string;
  /** Unix seconds from which it can be applied. */
  effectiveAt: number;
}

export function proposalsOf(g: Governance): Proposal[] {
  const out: Proposal[] = [];
  for (const c of g.contracts) {
    if (c.pendingAdmin) out.push({ contract: contractLabel[c.contract], what: `Hand the admin role to ${c.pendingAdmin.admin}`, effectiveAt: Number(c.pendingAdmin.effectiveAt) });
    if (c.pendingUpgrade) out.push({ contract: contractLabel[c.contract], what: `Upgrade the code to Wasm ${c.pendingUpgrade.wasmHash}`, effectiveAt: Number(c.pendingUpgrade.effectiveAt) });
  }
  if (g.pendingKeys) out.push({ contract: "Enclave Registry", what: `Replace the enclave keys with signing key ${g.pendingKeys.signingKey}`, effectiveAt: Number(g.pendingKeys.effectiveAt) });
  if (g.pendingDefaults) {
    out.push({ contract: "Vault Factory", what: `Create new vaults from Wasm ${g.pendingDefaults.vaultWasm}, with new default settings`, effectiveAt: Number(g.pendingDefaults.effectiveAt) });
  }
  return out;
}

/** "60 seconds", "2 hours", "1 day 4 hours". */
export function formatDuration(secs: number): string {
  if (secs < 60) return `${secs} second${secs === 1 ? "" : "s"}`;
  const units: [string, number][] = [
    ["day", 86_400],
    ["hour", 3_600],
    ["minute", 60],
  ];
  const parts: string[] = [];
  let rest = secs;
  for (const [name, size] of units) {
    const n = Math.floor(rest / size);
    if (n > 0) parts.push(`${n} ${name}${n === 1 ? "" : "s"}`);
    rest -= n * size;
    if (parts.length === 2) break;
  }
  return parts.join(" ");
}
