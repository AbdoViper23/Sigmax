/**
 * Which vaults the relayer serves.
 *
 * Anyone can create a vault through the factory and list any contract as its pool or its oracle.
 * The relayer asks the enclave about, and pays fees for, only vaults that fit the deployment file:
 * bound to its registries and oracle, holding only assets it lists, funded with a listed asset,
 * and trading on at least one listed pool.
 *
 * This is a cost guard only. The enclave reads every vault itself and refuses to sign for one that
 * does not run the official vault code or is bound to other registries, and it trades only on the
 * pools pinned in its own copy of the deployment file. A relayer that skipped this filter would
 * spend more on enclave calls and failed simulations, never move a vault it should not.
 */

import { vaultConfigMismatch, type Deployment, type VaultState } from "@sigmax/stellar-client";

const sameOrder = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((token, i) => token === b[i]);

/** Why the relayer does not serve a vault, or null when it does. */
export function unsupportedReason(state: VaultState, deployment: Deployment): string | null {
  const { config, policy } = state;
  const mismatch = vaultConfigMismatch(config, deployment);
  if (mismatch) return mismatch;

  for (const asset of policy.assets) {
    const listed = Object.hasOwn(deployment.assets, asset.symbol) ? deployment.assets[asset.symbol] : undefined;
    if (!listed || listed.token !== asset.token || listed.decimals !== asset.decimals) {
      return `asset ${asset.symbol} is not supported`;
    }
  }
  if (!Object.values(deployment.assets).some((listed) => listed.token === policy.fundingAsset)) {
    return "funding asset is not supported";
  }

  const listedVenue = policy.venues.some((venue) =>
    deployment.venues.some((listed) => listed.pool === venue.pool && sameOrder(listed.tokens, venue.tokens)),
  );
  return listedVenue ? null : "no supported venue";
}
