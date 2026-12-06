/**
 * Reading a vault for display, including vaults whose policy does not decode.
 *
 * Moved from the Tranche 1 follower page. A vault of an older contract version may not decode in
 * full; the page then gets a limited view (owner, pause flag, balances of the deployment's assets)
 * so the owner can still withdraw and pause.
 */

import type { VaultCheck, VaultState } from "@sigmax/stellar-client";
import { scValToNative } from "@stellar/stellar-sdk";

import { chain, deploymentAssets } from "./deployment";
import { errorMessage } from "./format";

/** What a page shows for a vault. `state` is null when its policy could not be decoded. */
export interface VaultView {
  vault: string;
  owner: string;
  paused: boolean;
  /** Token contract -> balance in base units. */
  balances: Record<string, bigint>;
  state: VaultState | null;
  /** Why the full state did not decode, when `state` is null. */
  readError?: string;
}

export async function loadVault(vault: string): Promise<VaultView> {
  try {
    const state = await chain.vaultState(vault);
    return { vault, owner: state.owner, paused: state.paused, balances: state.balances, state };
  } catch (e) {
    const [owner, paused] = await Promise.all([chain.read(vault, "owner"), chain.read(vault, "paused")]).catch(() => {
      throw e;
    });
    const assets = deploymentAssets();
    const balances = await Promise.all(assets.map((a) => chain.tokenBalance(a.token, vault).catch(() => null)));
    return {
      vault,
      owner: scValToNative(owner) as string,
      paused: scValToNative(paused) as boolean,
      balances: Object.fromEntries(assets.flatMap((a, i) => (balances[i] === null ? [] : [[a.token, balances[i]!]]))),
      state: null,
      readError: errorMessage(e),
    };
  }
}

/**
 * Check a vault's code and registries before offering a deposit (`chain.verifyVault`). A vault
 * whose policy did not decode cannot be verified, and a failed check is a result, not a throw.
 */
export async function checkVault(view: VaultView): Promise<VaultCheck> {
  if (!view.state) return { ok: false, reason: "its policy could not be read" };
  return chain.verifyVault(view.state).catch((e: unknown): VaultCheck => ({ ok: false, reason: `could not check it: ${errorMessage(e)}` }));
}

/**
 * Every vault the factory has created whose owner is `owner`, read on-chain eight at a time so the
 * public RPC is not flooded. A fallback for when the relay's `GET /vaults?owner=` is unavailable.
 */
export async function scanOwnedVaults(owner: string): Promise<string[]> {
  const all = await chain.vaults();
  const mine: string[] = [];
  for (let i = 0; i < all.length; i += 8) {
    const batch = all.slice(i, i + 8);
    const owners = await Promise.all(batch.map((v) => chain.read(v, "owner").then((o) => scValToNative(o) as string).catch(() => null)));
    batch.forEach((v, j) => owners[j] === owner && mine.push(v));
  }
  return mine;
}
