/**
 * Checks that a vault is one this deployment made: bound to the deployment's registries and
 * oracle, and running the vault code the deployment file names. The factory's defaults can be
 * changed by its admin, and anyone can deploy a contract that looks like a vault, so the web app
 * runs this before it offers a deposit, and the relayer serves only vaults whose config passes.
 */

import type { Deployment } from "./config.js";
import type { VaultConfig } from "./contracts.js";

export type VaultCheck = { ok: true } | { ok: false; reason: string };

/** Why `config` is not the deployment's registries and oracle, or null when it is. */
export function vaultConfigMismatch(config: VaultConfig, deployment: Deployment): string | null {
  const { contracts } = deployment;
  if (config.enclaveRegistry !== contracts.enclaveRegistry || config.signalRegistry !== contracts.signalRegistry) {
    return "vault is bound to other registries";
  }
  if (config.oracle !== deployment.oracle) return "vault is bound to another oracle";
  return null;
}

/**
 * Check a vault's `config()` and its Wasm hash (`Chain.wasmHash`, null for a contract that is not
 * Wasm) against the deployment file. Fails when the file names no vault Wasm hash.
 */
export function verifyVault(state: { config: VaultConfig; wasmHash: string | null }, deployment: Deployment): VaultCheck {
  const mismatch = vaultConfigMismatch(state.config, deployment);
  if (mismatch) return { ok: false, reason: mismatch };
  const expected = deployment.wasm?.vault;
  if (!expected) return { ok: false, reason: "the deployment file names no vault Wasm hash" };
  if (state.wasmHash?.toLowerCase() !== expected.toLowerCase()) return { ok: false, reason: "vault runs code other than the deployed vault Wasm" };
  return { ok: true };
}
