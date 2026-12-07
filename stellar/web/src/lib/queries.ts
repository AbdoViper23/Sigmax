/**
 * TanStack Query hooks for every read the app makes, with one key factory so mutations can
 * invalidate exactly what they changed.
 *
 * Conventions:
 * - Keys are plain strings and numbers (never bigint), and per-wallet data carries the address.
 * - Chain reads simulate on the public Soroban RPC, so stale times are generous and window-focus
 *   refetching is off (see `createQueryClient`). Pages refetch after their own writes.
 * - Relay reads fail with a `RelayError` (status 0 when the relay is unreachable); render
 *   `ErrorState` for them, never a blank card.
 */

import { QueryClient, queryOptions, useQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import { chain, deployment, primaryVenue } from "./deployment";
import { errorMessage } from "./format";
import { FINAL_JOB_STATUSES, relay, type SignalJob } from "./relay";
import { checkVault, loadVault, type VaultView } from "./vault";

const SECOND = 1000;
const MINUTE = 60 * SECOND;

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30 * SECOND,
        gcTime: 10 * MINUTE,
        retry: 1,
        refetchOnWindowFocus: false,
      },
    },
  });
}

/** Every query key the app uses. Invalidate with a prefix, e.g. `qk.vault(v)` after a deposit. */
export const qk = {
  relayHealth: () => ["relay", "health"] as const,
  leaders: () => ["relay", "leaders"] as const,
  leader: (address: string) => ["relay", "leaders", address] as const,
  ownedVaults: (owner: string) => ["relay", "vaults", "owner", owner] as const,
  vaultActivity: (vault: string) => ["relay", "vaults", vault, "activity"] as const,
  job: (commitment: string) => ["relay", "signals", commitment] as const,
  indexStatus: () => ["relay", "index", "status"] as const,
  roles: (address: string) => ["relay", "roles", address] as const,
  /** The address's own application (needs its session). */
  application: (address: string) => ["relay", "applications", address] as const,
  /** Every application and the approved list, read with `admin`'s session; dropped when that session ends. */
  adminApplications: (admin: string) => ["relay", "admin", "applications", admin] as const,

  registryKeys: () => ["chain", "enclave-registry", "keys"] as const,
  vaultCount: () => ["chain", "factory", "count"] as const,
  market: () => ["chain", "market", primaryVenue.pool] as const,
  vault: (vault: string) => ["chain", "vault", vault] as const,
  vaultCheck: (vault: string) => ["chain", "vault", vault, "check"] as const,
  pendingOwner: (vault: string) => ["chain", "vault", vault, "pending-owner"] as const,
  /** A token balance of an account or contract. Invalidate `["chain", "balance"]` for all of them. */
  balance: (token: string, account: string) => ["chain", "balance", token, account] as const,
};

const hex = (b: Uint8Array | null) => (b ? Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("") : null);

// -- network ------------------------------------------------------------------------------------

/** The relay's `/health`: relayer, channels, and the enclave's keys as the relay sees them. */
export const relayHealthQuery = () =>
  queryOptions({ queryKey: qk.relayHealth(), queryFn: ({ signal }) => relay.health({ signal }), staleTime: 30 * SECOND, retry: 0 });
export const useRelayHealth = () => useQuery(relayHealthQuery());

/** The keys registered in the Enclave Registry (hex), read on-chain: what vaults trust and leaders seal to. */
export const registryKeysQuery = () =>
  queryOptions({
    queryKey: qk.registryKeys(),
    queryFn: async () => {
      const [signing, encryption] = await Promise.all([chain.enclaveSigningKey(), chain.enclaveEncryptionKey()]);
      return { signingKey: hex(signing), encryptionKey: hex(encryption) };
    },
    staleTime: 5 * MINUTE,
  });
export const useRegistryKeys = () => useQuery(registryKeysQuery());

/** How many vaults the factory has created. */
export const useVaultCount = () =>
  useQuery({ queryKey: qk.vaultCount(), queryFn: () => chain.vaultCount(), staleTime: MINUTE });

export interface MarketState {
  pool: string;
  feeBps: number;
  /** Pool reserves in base units, by ticker. */
  reserves: { USDC: bigint; XLM: bigint };
  /** USDC per XLM implied by the pool's reserves. */
  poolPrice: number;
  /** USDC per XLM from the Reflector oracle. */
  oraclePrice: number;
  /** (pool - oracle) / oracle, as a ratio. */
  deviation: number;
}

/** The Aquarius XLM/USDC pool against the Reflector price: what bounds every copied trade. */
export const useMarket = () =>
  useQuery({
    queryKey: qk.market(),
    queryFn: async (): Promise<MarketState> => {
      const [pool, oracle] = await Promise.all([chain.poolState(primaryVenue.pool), chain.oracleState(["USDC", "XLM"])]);
      const at = (symbol: "USDC" | "XLM") => {
        const i = pool.tokens.indexOf(deployment.assets[symbol]!.token);
        if (i < 0) throw new Error(`The pool does not hold ${symbol}.`);
        return pool.reserves[i]!;
      };
      const usdc = at("USDC");
      const xlm = at("XLM");
      const pXlm = oracle.prices.XLM?.price;
      const pUsdc = oracle.prices.USDC?.price;
      if (!pXlm || !pUsdc) throw new Error("The Reflector oracle has no recent XLM or USDC price.");
      const poolPrice = Number(usdc) / Number(xlm);
      const oraclePrice = Number(pXlm) / Number(pUsdc);
      return { pool: pool.pool, feeBps: pool.feeBps, reserves: { USDC: usdc, XLM: xlm }, poolPrice, oraclePrice, deviation: (poolPrice - oraclePrice) / oraclePrice };
    },
    staleTime: 30 * SECOND,
  });

// -- leaders (relay read API) ------------------------------------------------------------------

export const useLeaders = () => useQuery({ queryKey: qk.leaders(), queryFn: ({ signal }) => relay.leaders({ signal }), staleTime: MINUTE });

export const useLeader = (address: string) =>
  useQuery({ queryKey: qk.leader(address), queryFn: ({ signal }) => relay.leader(address, { signal }), staleTime: 30 * SECOND });

/** What an address may do, without the address. */
export interface RoleFlags {
  leader: boolean;
  admin: boolean;
}

export interface ViewerRoles extends RoleFlags {
  /** True while no fresh answer for this address has arrived (the stored hint does not count). */
  loading: boolean;
  /**
   * True when the relay could not say (unreachable, 5xx, 404) and there is no earlier answer: the
   * roles are unknown, not "none". Pages that would offer a non-leader something else (Studio's
   * Apply form) wait instead; retry with `refetchQueries({ queryKey: qk.roles(address) })`.
   */
  error: boolean;
  /** A re-read failed and the last answer is kept: trust it only where a stale "yes" is harmless. */
  refreshFailed: boolean;
  /**
   * For the navigation only: the fresh answer, else (while it loads) the last answer this tab
   * stored, so a leader or the admin does not see the follower's tabs first. Never a permission.
   */
  nav: RoleFlags;
}

const NO_ROLE: RoleFlags = { leader: false, admin: false };
const rolesKey = (address: string) => `sigmax.roles.${address}`;

/** The last roles this tab read for `address` (sessionStorage); null when none or unreadable. */
export function storedRoles(address: string): RoleFlags | null {
  try {
    const v = JSON.parse(sessionStorage.getItem(rolesKey(address)) ?? "null") as Partial<RoleFlags> | null;
    return v && typeof v === "object" ? { leader: v.leader === true, admin: v.admin === true } : null;
  } catch {
    return null;
  }
}

export function storeRoles(address: string, roles: RoleFlags): void {
  try {
    sessionStorage.setItem(rolesKey(address), JSON.stringify({ leader: roles.leader === true, admin: roles.admin === true }));
  } catch {
    // Storage unavailable: the navigation then waits for the relay.
  }
}

/**
 * `useRoles` from the query's state: permissions from the relay's answer only; `nav` may use the
 * stored hint while the first answer is on its way.
 */
export function viewerRoles(
  address: string | null,
  q: { data?: RoleFlags; isPending: boolean; isError: boolean },
  stored: RoleFlags | null,
): ViewerRoles {
  if (!address) return { ...NO_ROLE, loading: false, error: false, refreshFailed: false, nav: NO_ROLE };
  const fresh = q.data ? { leader: q.data.leader === true, admin: q.data.admin === true } : null;
  return {
    ...(fresh ?? NO_ROLE),
    loading: q.isPending,
    error: q.isError && !fresh,
    refreshFailed: q.isError && !!fresh,
    nav: fresh ?? (q.isPending ? (stored ?? NO_ROLE) : NO_ROLE),
  };
}

/**
 * The connected wallet's roles (`GET /roles/:address`): an approved leader, the admin. Both false
 * without an address (no request), while loading, and on an error. A failed re-read keeps the last
 * answer (`refreshFailed`). Each answer is stored in this tab for `nav` only.
 */
export function useRoles(address: string | null): ViewerRoles {
  const q = useQuery({
    queryKey: qk.roles(address ?? ""),
    queryFn: async ({ signal }) => {
      const roles = await relay.roles(address!, { signal });
      storeRoles(address!, roles);
      return roles;
    },
    enabled: !!address,
    staleTime: MINUTE,
  });
  const stored = useMemo(() => (address ? storedRoles(address) : null), [address]);
  return viewerRoles(address, q, stored);
}

// -- vaults ------------------------------------------------------------------------------------

/** How far the relay's indexer has read; read routes answer 503 until `ready`. */
export const useIndexStatus = () =>
  useQuery({ queryKey: qk.indexStatus(), queryFn: ({ signal }) => relay.indexStatus({ signal }), staleTime: 15 * SECOND });

/** Vaults owned by `owner` (with the leader each follows), from the relay's index. Disabled without an owner. */
export const useOwnedVaults = (owner: string | null) =>
  useQuery({
    queryKey: qk.ownedVaults(owner ?? ""),
    queryFn: ({ signal }) => relay.vaultsOf(owner!, { signal }),
    enabled: !!owner,
    staleTime: 30 * SECOND,
  });

/** Copied trades of one vault, from the relay's index. */
export const useVaultActivity = (vault: string) =>
  useQuery({ queryKey: qk.vaultActivity(vault), queryFn: ({ signal }) => relay.vaultActivity(vault, { signal }), staleTime: 30 * SECOND });

/** A vault read on-chain; `state` is null for a vault whose policy does not decode (limited view). */
export const useVault = (vault: string) => useQuery({ queryKey: qk.vault(vault), queryFn: () => loadVault(vault), staleTime: 15 * SECOND });

/** `chain.verifyVault` for a loaded vault. Run before offering a deposit. */
export const useVaultCheck = (view: VaultView | undefined) =>
  useQuery({ queryKey: qk.vaultCheck(view?.vault ?? ""), queryFn: () => checkVault(view!), enabled: !!view, staleTime: 5 * MINUTE });

/** The proposed new owner; null when none. Errors for vaults too old to say. */
export const usePendingOwner = (vault: string) =>
  useQuery({ queryKey: qk.pendingOwner(vault), queryFn: () => chain.pendingOwner(vault), staleTime: 15 * SECOND, retry: 0 });

/**
 * What `account` holds of `token`, in base units. An account with no trustline for the asset holds
 * none of it, so that reads as 0 (the Stellar Asset Contract fails the read instead); every page
 * shares this rule and this key. Disabled without an account.
 */
export const useTokenBalance = (token: string, account: string | null) =>
  useQuery({
    queryKey: qk.balance(token, account ?? ""),
    queryFn: async () => {
      try {
        return await chain.tokenBalance(token, account!);
      } catch (e) {
        if (/trustline|#13/i.test(errorMessage(e))) return 0n;
        throw e;
      }
    },
    enabled: !!account,
    staleTime: 15 * SECOND,
  });

// -- signals -----------------------------------------------------------------------------------

/** A relay job, polled every 3 s until it reaches a final status. */
export const useSignalJob = (commitment: string | null) =>
  useQuery({
    queryKey: qk.job(commitment ?? ""),
    queryFn: ({ signal }) => relay.job(commitment!, { signal }),
    enabled: !!commitment,
    refetchInterval: (q) => (q.state.data && FINAL_JOB_STATUSES.includes((q.state.data as SignalJob).status) ? false : 3 * SECOND),
    staleTime: 0,
  });
