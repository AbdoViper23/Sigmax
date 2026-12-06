/**
 * The follower's home and vault page, without UI: which vaults an account owns (relay first, the
 * chain as a fallback), how a vault stands, what it is worth at the Reflector price, amount and
 * owner validation that never clamps, and plain-language messages for failed vault writes.
 */

import type { AssetConfig, TradeMark, VaultCheck } from "@sigmax/stellar-client";
import { useQueries, useQuery } from "@tanstack/react-query";
import { useState } from "react";

import type { Tone } from "@/components/sigmax/StatusBadge";

import { isAccountAddress } from "./address";
import { chain, deploymentAssets, IS_TESTNET, symbolFor } from "./deployment";
import { DAY_SECS, delegationState, nowSecs } from "./policy";
import { errorMessage, formatAmount, tryParseAmount } from "./format";
import { qk, useOwnedVaults } from "./queries";
import { RelayError, relay } from "./relay";
import { checkVault, loadVault, scanOwnedVaults, type VaultView } from "./vault";
import { WalletError } from "./wallet/adapter";

const SECOND = 1000;

/** Query keys this module adds. Chain keys start with "chain" so a prefix invalidation reaches them. */
export const pk = {
  scan: (owner: string) => ["chain", "vaults", "owner", owner, "scan"] as const,
  prices: () => ["chain", "oracle", "prices"] as const,
  balance: (token: string, account: string) => ["chain", "balance", token, account] as const,
};

// -- status -------------------------------------------------------------------------------------

/**
 * How a vault stands, most urgent first: its policy did not decode (`limited`), it failed the code
 * and registry check (`unverified`), the delegation ended (`expired`), the owner paused it
 * (`paused`), the delegation ends within 7 days (`ending`), or it copies its leader (`copying`).
 */
export type VaultStatusKind = "limited" | "unverified" | "expired" | "paused" | "ending" | "copying";

export const statusLabel: Record<VaultStatusKind, string> = {
  limited: "Limited view",
  unverified: "Not verified",
  expired: "Delegation ended",
  paused: "Paused",
  ending: "Delegation ending",
  copying: "Copying",
};

export const statusTone: Record<VaultStatusKind, Tone> = {
  limited: "warning",
  unverified: "danger",
  expired: "danger",
  paused: "warning",
  ending: "warning",
  copying: "success",
};

/** One sentence per status: what it means for the follower's money. */
export const statusHint: Record<VaultStatusKind, string> = {
  limited: "This app could not read the vault's limits. The owner can still withdraw and pause.",
  unverified: "The vault failed the code and registry check. Do not deposit; the owner can still withdraw.",
  expired: "The enclave can no longer trade this vault. Renew to start copying again.",
  paused: "No trade is copied until the owner resumes.",
  ending: "Copying stops when the delegation ends. Renew to keep copying.",
  copying: "Trades of the leader are copied within the vault's limits.",
};

/** `check` is undefined while the verification runs; the status then ignores it. */
export function vaultStatus(view: VaultView, check: VaultCheck | undefined, now = nowSecs()): VaultStatusKind {
  if (!view.state) return "limited";
  if (check && !check.ok) return "unverified";
  const d = delegationState(view.state.policy.expiresAt, now);
  if (d.expired) return "expired";
  if (view.paused) return "paused";
  if (d.endsSoon) return "ending";
  return "copying";
}

/** Entries the vault recorded in its rolling 24-hour window (exits are not recorded), and their USD. */
export function entriesLast24h(recent: TradeMark[], now = nowSecs()): { count: number; usd: bigint } {
  const live = recent.filter((m) => Number(m.timestamp) > now - DAY_SECS);
  return { count: live.length, usd: live.reduce((a, m) => a + m.usd, 0n) };
}

/** Copied trades (entries and exits) closed within the last 24 hours. `at` is ISO-8601. */
export function tradesLast24h(trades: { at: string }[], nowMs = Date.now()): number {
  return trades.filter((t) => nowMs - new Date(t.at).getTime() < DAY_SECS * SECOND).length;
}

// -- valuation ----------------------------------------------------------------------------------

/** Reflector prices by ticker, in the oracle's own decimals. */
export interface Prices {
  decimals: number;
  bySymbol: Record<string, bigint>;
}

/** USD has 7 decimals on-chain, like every amount in the deployment. */
const USD_DECIMALS = 7n;

/**
 * Balances at the oracle's price, as 7-decimal USD, by the relay's own formula
 * (`agent/src/vault-snapshot.ts`). Assets without a price count as 0 and are listed in `unpriced`
 * when the vault holds some, so the page can say the total is partial.
 */
export function valueUsd(balances: Record<string, bigint>, assets: AssetConfig[], prices: Prices): { usd: bigint; unpriced: string[]; byToken: Record<string, bigint | null> } {
  let usd = 0n;
  const unpriced: string[] = [];
  const byToken: Record<string, bigint | null> = {};
  for (const a of assets) {
    const balance = balances[a.token] ?? 0n;
    const price = prices.bySymbol[a.symbol];
    if (price === undefined) {
      byToken[a.token] = null;
      if (balance > 0n) unpriced.push(a.symbol);
      continue;
    }
    const v = (balance * price * 10n ** USD_DECIMALS) / 10n ** BigInt(a.decimals + prices.decimals);
    byToken[a.token] = v;
    usd += v;
  }
  return { usd, unpriced, byToken };
}

/** The assets a view's balances are in: the policy's, or the deployment's for a limited view. */
export const viewAssets = (view: VaultView): AssetConfig[] => view.state?.policy.assets ?? deploymentAssets();

/** Reflector prices of every deployment asset. */
export const useOraclePrices = () =>
  useQuery({
    queryKey: pk.prices(),
    queryFn: async (): Promise<Prices> => {
      const symbols = deploymentAssets().map((a) => a.symbol);
      const o = await chain.oracleState(symbols);
      return { decimals: o.decimals, bySymbol: Object.fromEntries(Object.entries(o.prices).map(([s, p]) => [s, p.price])) };
    },
    staleTime: 60 * SECOND,
  });

/** A token balance of an account (or contract). */
export const useTokenBalance = (token: string, account: string | null) =>
  useQuery({
    queryKey: pk.balance(token, account ?? ""),
    queryFn: () => chain.tokenBalance(token, account!),
    enabled: !!account,
    staleTime: 15 * SECOND,
  });

// -- my vaults ----------------------------------------------------------------------------------

export interface MyVault {
  vault: string;
  /** The leader the relay saw in the policy; null when unknown (chain scan, unreadable policy). */
  leader: string | null;
}

/** A relay answer that means "ask the chain instead": no answer, still indexing, or a server error. */
export const relayUnavailable = (e: unknown) => e instanceof RelayError && (e.status === 0 || e.status >= 500);

/**
 * The vaults `owner` owns. The relay's index answers first; when the relay is unavailable (or the
 * user asks, since its snapshot of owners refreshes every two minutes) every factory vault's owner
 * is read on-chain instead. Both lists are merged, relay entries first.
 */
export function useMyVaults(owner: string | null) {
  const relayQ = useOwnedVaults(owner);
  const [scanAsked, setScanAsked] = useState<string | null>(null);
  const fallback = relayQ.isError && relayUnavailable(relayQ.error);
  const scanQ = useQuery({
    queryKey: pk.scan(owner ?? ""),
    queryFn: () => scanOwnedVaults(owner!),
    enabled: !!owner && (fallback || scanAsked === owner),
    staleTime: 60 * SECOND,
  });

  const merged = new Map<string, MyVault>();
  for (const v of relayQ.data ?? []) merged.set(v.vault, { vault: v.vault, leader: v.leader });
  for (const v of scanQ.data ?? []) if (!merged.has(v)) merged.set(v, { vault: v, leader: null });

  const relayReady = relayQ.isSuccess;
  const scanReady = scanQ.isSuccess;
  const source = relayReady ? ("relay" as const) : scanReady ? ("chain" as const) : null;
  /** The relay failed in a way the chain cannot replace (for example a 400), or both failed. */
  const error = relayQ.isError && !fallback ? relayQ.error : fallback && scanQ.isError ? scanQ.error : null;
  return {
    vaults: [...merged.values()],
    /** True until some list is known or both sources failed. */
    isPending: !!owner && !source && !error,
    error,
    /** The relay answered 503: it is still reading the chain. */
    indexing: relayQ.error instanceof RelayError && relayQ.error.status === 503,
    source,
    relayDown: fallback,
    scanning: scanQ.isFetching,
    scanned: scanReady,
    /** Read every factory vault's owner on-chain now. */
    scan: () => {
      if (scanAsked === owner) void scanQ.refetch();
      else setScanAsked(owner);
    },
    refetch: () => {
      void relayQ.refetch();
      if (scanQ.isFetched) void scanQ.refetch();
    },
  };
}

/** Each vault read on-chain, sharing the vault page's cache (`qk.vault`). */
export const useVaultViews = (vaults: string[]) =>
  useQueries({ queries: vaults.map((v) => ({ queryKey: qk.vault(v), queryFn: () => loadVault(v), staleTime: 15 * SECOND })) });

/** Verification of each loaded view (`qk.vaultCheck`). */
export const useVaultChecks = (views: (VaultView | undefined)[]) =>
  useQueries({
    queries: views.map((view, i) => ({
      queryKey: qk.vaultCheck(view?.vault ?? `pending-${i}`),
      queryFn: () => checkVault(view!),
      enabled: !!view,
      staleTime: 5 * 60 * SECOND,
    })),
  });

/** Each vault's copied trades from the relay (`qk.vaultActivity`). */
export const useActivities = (vaults: string[]) =>
  useQueries({
    queries: vaults.map((v) => ({
      queryKey: qk.vaultActivity(v),
      queryFn: ({ signal }: { signal: AbortSignal }) => relay.vaultActivity(v, { signal }),
      staleTime: 30 * SECOND,
      retry: 0,
    })),
  });

// -- validation (reports, never clamps) ---------------------------------------------------------

export type FundsAction = "deposit" | "withdraw";

/**
 * Why `text` cannot be deposited or withdrawn, or null when it can. `available` is the wallet's
 * balance for a deposit and the vault's for a withdrawal; unknown balances are not checked here
 * (the network refuses an overdraft and the page says so).
 */
export function amountError(text: string, action: FundsAction, symbol: string, available: bigint | undefined): string | null {
  const t = text.trim();
  if (t === "") return "Enter an amount.";
  const amount = tryParseAmount(t);
  if (amount === null) return "Enter a positive amount with at most 7 decimals, for example 5 or 12.5.";
  if (amount === 0n) return "Enter an amount above 0.";
  if (available !== undefined && amount > available) {
    const held = `${formatAmount(available, { digits: 7 })} ${symbol}`;
    return action === "deposit" ? `Your wallet holds ${held}. Enter that much or less.` : `The vault holds ${held}. Enter that much or less.`;
  }
  return null;
}

/** Why `text` cannot be proposed as the vault's next owner, or null when it can (empty is not an error). */
export function newOwnerError(text: string, owner: string, pending: string | null): string | null {
  const t = text.trim();
  if (t === "") return null;
  if (!isAccountAddress(t)) return "Enter a Stellar account address: 56 characters starting with G.";
  if (t === owner) return "That account already owns this vault.";
  if (t === pending) return "That account is already the proposed owner.";
  return null;
}

// -- failed writes, said plainly ----------------------------------------------------------------

export type VaultAction = "deposit" | "withdraw" | "pause" | "resume" | "limits" | "renew" | "propose" | "cancel" | "accept";

const VERB: Record<VaultAction, string> = {
  deposit: "deposit",
  withdraw: "withdraw",
  pause: "pause the vault",
  resume: "resume the vault",
  limits: "save the limits",
  renew: "renew the delegation",
  propose: "propose the new owner",
  cancel: "cancel the proposal",
  accept: "accept ownership",
};

/** A failed write, said plainly, with the raw cause kept for a "Details" block. */
export interface TxProblem {
  message: string;
  detail: string;
}

/**
 * What went wrong, in words the owner can act on. Contract errors carry only a number and not the
 * contract that raised it, so they are read in the light of the action: #10 during a deposit is the
 * token refusing to overdraw the wallet, during a withdrawal the vault's own balance.
 */
export function vaultTxProblem(e: unknown, action: VaultAction): TxProblem {
  const detail = errorMessage(e);
  const d = detail.toLowerCase();
  const say = (message: string): TxProblem => ({ message, detail });
  const verb = VERB[action];

  if (e instanceof WalletError) {
    if (e.code === "rejected") return say(`You declined in your wallet, so nothing was sent. Try again to ${verb}.`);
    if (e.code === "unavailable") return say("No wallet answered. Open Varial (formerly Freighter), unlock it, then try again.");
  }
  if (/declin|reject|denied|cancell?ed by/.test(d)) return say(`You declined in your wallet, so nothing was sent. Try again to ${verb}.`);
  if (/account not found|resource missing/.test(d)) {
    return say(
      IS_TESTNET
        ? "Your account does not exist on Testnet yet. Fund it with Friendbot (free test XLM), then try again."
        : "Your account does not exist on the network yet. Send it some XLM first, then try again.",
    );
  }
  if (/txinsufficientbalance|tx_insufficient_balance|insufficient_?fee|txinsufficientfee/.test(d)) {
    return say("Your account does not have enough XLM to pay the network fee. Add a little XLM, then try again.");
  }
  if (/try_again_later/.test(d)) return say("The network is busy right now. Wait a few seconds, then try again.");
  if (/txbad_?seq|bad_seq/.test(d)) return say("Another transaction from your account went first. Try again: you will sign a fresh one.");
  if (/txtoo_?late|too_late|not_found|timed? ?out/.test(d) && /transaction|tx/.test(d)) {
    return say("The network did not confirm the transaction in time. Check the explorer link, then try again if nothing changed.");
  }
  if (/error\(contract, #10\)/.test(d)) {
    if (action === "deposit") return say("Your wallet holds less of this asset than that amount. Lower the amount, then try again.");
    if (action === "withdraw") return say("The vault holds less of this asset than that amount. Lower the amount, then try again.");
  }
  if (/error\(contract, #13\)/.test(d) || /trustline/.test(d)) {
    return say("Your account has no trustline for this asset, so it cannot hold it. Add the asset in your wallet first.");
  }
  if (/error\(contract, #14\)/.test(d)) return say("The amount must be above 0.");
  if (/error\(contract, #1\)/.test(d)) {
    return say("The vault refused these limits: one is out of its range, or the end date is not in the future. Check each limit, then try again.");
  }
  if (/error\(contract, #22\)/.test(d)) return say("No owner handover is pending any more. Reload the vault to see its current owner.");
  if (/error\(auth|invalidaction|not authorized|require_auth/.test(d)) {
    return say("Only the vault's owner can do this. Connect the wallet that owns the vault.");
  }
  if (/failed to fetch|network ?error|econn|did not answer/.test(d)) {
    return say("The Stellar network did not answer. Check your connection, then try again.");
  }
  return say(`Could not ${verb}. Nothing changed: try again, and if it keeps failing, open the details below.`);
}

// -- copied trades ------------------------------------------------------------------------------

/**
 * The price a copied trade filled at, quoted in the funding-side asset (USDC per XLM in this
 * deployment): the stable asset when one side is USDC, otherwise the output per input. When the
 * relay does not know the fill (`amountOut` null) the vault's floor `minOut` stands in, and the price
 * is a bound: at most that much paid per unit bought, at least that much received per unit sold.
 */
export function tradePrice(t: { tokenIn: string; tokenOut: string; amountIn: string; amountOut: string | null; minOut: string }, quoteSymbol = "USDC"): {
  value: number;
  quote: string;
  base: string;
  bound: "exact" | "at most" | "at least";
} | null {
  const out = BigInt(t.amountOut ?? t.minOut);
  const inn = BigInt(t.amountIn);
  if (out <= 0n || inn <= 0n) return null;
  const exact = t.amountOut !== null;
  const symIn = symbolFor(t.tokenIn);
  const symOut = symbolFor(t.tokenOut);
  if (symIn === quoteSymbol) {
    // Bought `out` units of the other asset for `inn` of the quote asset.
    return { value: Number(inn) / Number(out), quote: symIn, base: symOut, bound: exact ? "exact" : "at most" };
  }
  return { value: Number(out) / Number(inn), quote: symOut, base: symIn, bound: exact ? "exact" : "at least" };
}
