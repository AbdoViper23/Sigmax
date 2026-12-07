/**
 * Per-vault outcomes of the signals this relay ran, as the read API serves and the data file keeps
 * them: `copied`, `skipped` or `failed`, with a reason from a FIXED set of codes.
 *
 * The codes are all a reader ever sees. The relay's and the enclave's own reason texts never leave
 * this module: some name an asset (`asset XLM is not in the vault policy`), and none may reach the
 * data file or a page. A text that is not listed here maps to `other`, so a new or changed enclave
 * message can only ever be shown as "other", never as its words.
 *
 * Sources (the enclave's texts are `Skip` in `stellar/enclave/src/sizing.rs` and the two constants
 * in `api.rs`; the relay's are `screen` in `relay.ts` and `supported.ts`):
 *
 *   below_min_size      trade is below the minimum size; allocation below the minimum trade
 *   limit_per_buy       nothing today: the enclave clamps a buy to the vault's per-trade limits
 *                       instead of skipping it (a buy that ends up under the minimum size is
 *                       `below_min_size`). Kept so the set stays fixed if that changes.
 *   limit_daily         vault reached its daily USD volume
 *   limit_buys_per_day  vault reached its daily trade count
 *   price_band          pool price is outside the vault's oracle band; pool price is further from
 *                       the oracle than the enclave allows
 *   paused              vault is paused
 *   expired             vault delegation expired
 *   no_balance          vault holds none of the asset to sell
 *   already_traded      vault already traded this signal (relay or enclave)
 *   unsupported         the relayer does not serve the vault, or the signal's pair is not one the
 *                       vault trades: not the official vault code, other registries or oracle, an
 *                       asset or venue not listed, the asset not in the vault's policy, no
 *                       allowlisted pool for the pair, pool token order changed
 *   pool_depth          signal already used its share of pool depth
 *   other               everything else: a failed attempt (chain, RPC or enclave error), a signal
 *                       too old for the vault, an oracle without a fresh price, an invalid snapshot,
 *                       a vault that follows another leader, arithmetic overflow, any unknown text
 *
 * Masking. Until at least one vault has copied a signal, nothing on-chain shows its pair or
 * direction, and two codes would: `no_balance` (it sells an asset) and `unsupported` (it names an
 * asset or pair the vault does not take). So while a signal has no copy, every public output serves
 * both as `other` (`maskCode`). The true code is what is stored; masking happens when serving, so a
 * later copy lifts it.
 */

import { CIPHERTEXT_MISMATCH, LEADER_NOT_APPROVED, type FanOut, type SignalJob, type VaultResult } from "./relay.js";

export const REASON_CODES = [
  "below_min_size",
  "limit_per_buy",
  "limit_daily",
  "limit_buys_per_day",
  "price_band",
  "paused",
  "expired",
  "no_balance",
  "already_traded",
  "unsupported",
  "pool_depth",
  "other",
] as const;

export type ReasonCode = (typeof REASON_CODES)[number];

export type OutcomeStatus = "copied" | "skipped" | "failed";

export interface Outcome {
  status: OutcomeStatus;
  /** Null for `copied`. */
  reason: ReasonCode | null;
}

const EXACT: Record<string, ReasonCode> = {
  "trade is below the minimum size": "below_min_size",
  "allocation below the minimum trade": "below_min_size",
  "vault reached its daily USD volume": "limit_daily",
  "vault reached its daily trade count": "limit_buys_per_day",
  "pool price is outside the vault's oracle band": "price_band",
  "pool price is further from the oracle than the enclave allows": "price_band",
  "vault is paused": "paused",
  "vault delegation expired": "expired",
  "vault holds none of the asset to sell": "no_balance",
  "vault already traded this signal": "already_traded",
  "signal already used its share of pool depth": "pool_depth",
  "vault is not running the official vault code": "unsupported",
  "vault is bound to other registries": "unsupported",
  "vault is bound to another oracle": "unsupported",
  "funding asset is not supported": "unsupported",
  "no supported venue": "unsupported",
  "no allowlisted pool with live state trades this pair": "unsupported",
  "pool token order changed since the owner pinned it": "unsupported",
};

/** Texts with an asset ticker in them: matched whole, the ticker one token without spaces. */
const PATTERNS: [RegExp, ReasonCode][] = [
  [/^asset \S+ is not in the vault policy$/, "unsupported"],
  [/^the vault's \S+ is not the asset this enclave supports under that ticker$/, "unsupported"],
  [/^asset \S+ is not supported$/, "unsupported"],
];

/** The code for a skip reason text; `other` for anything not listed above. */
export function reasonCode(reason: string | undefined): ReasonCode {
  if (reason === undefined) return "other";
  if (Object.hasOwn(EXACT, reason)) return EXACT[reason]!;
  for (const [pattern, code] of PATTERNS) if (pattern.test(reason)) return code;
  return "other";
}

/**
 * A vault's result as served: `copied` with no reason, `skipped` with its code, `failed` as
 * `other` (a failure is an error of the chain, the RPC or the enclave, never one of the vault's rules).
 */
export function outcomeOf(result: Pick<VaultResult, "status" | "reason">): Outcome {
  if (result.status === "submitted") return { status: "copied", reason: null };
  if (result.status === "skipped") return { status: "skipped", reason: reasonCode(result.reason) };
  return { status: "failed", reason: "other" };
}

/** Codes that hint at the sealed pair or direction while no copy of the signal is public. */
const MASKED_WITHOUT_COPY: ReadonlySet<ReasonCode> = new Set(["no_balance", "unsupported"]);

/** The code as served: `other` in place of `no_balance` and `unsupported` while the signal has no copy. */
export function maskCode<T extends ReasonCode | null>(code: T, copied: boolean): T | "other" {
  return !copied && code !== null && MASKED_WITHOUT_COPY.has(code) ? "other" : code;
}

/** A vault's result as `GET /signals` serves it to the job's leader: the reason is a code, never the text. */
export type PublicVaultResult = Omit<VaultResult, "reason"> & { reason: ReasonCode | null };

/** A vault's result as served to anyone but the job's leader: no vault, nothing of the trade. */
export interface AnonymousVaultResult {
  status: VaultResult["status"];
  reason: ReasonCode | null;
}

/** A job's fan-out as served: plan skips counted by code; per-pool budgets only to the job's leader. */
export type PublicFanOut = Omit<FanOut, "planSkips"> & { planSkips: Partial<Record<ReasonCode, number>> };

export type PublicSignalJob = Omit<SignalJob, "results" | "fanOut"> & { results: PublicVaultResult[] | AnonymousVaultResult[]; fanOut?: PublicFanOut };

/** Job errors that name nothing of the signal (`relay.ts`). */
const SAFE_ERRORS: ReadonlySet<string> = new Set([CIPHERTEXT_MISMATCH, LEADER_NOT_APPROVED, "commitment never appeared in the Signal Registry"]);

const STATUS_ORDER: Record<VaultResult["status"], number> = { submitted: 0, skipped: 1, failed: 2 };

/**
 * A job as the HTTP API serves it. Every vault's `reason` is its code (null for a submitted swap),
 * masked while no vault of the job has copied; the raw texts stay in the relay's log. The plan's
 * skips are counted by code the same way.
 *
 * `own` is true only for the job's leader (its session token, `session.ts`). Anyone else gets each
 * result's `status` and `reason` code only, sorted by status then code, so neither a field nor the
 * order names a vault: a vault that copied a signal holds the trade's asset until the close, and a
 * vault's address leads to its trades. The plan's per-pool budgets (they name the pool) are left
 * out too. Sigmax does not surface a leader's open positions to others, at the leader level or the
 * vault level (the swaps themselves are public on-chain; finished trades are served by the
 * positions routes).
 */
export function publicJob(job: SignalJob, own = false): PublicSignalJob {
  const copied = job.results.some((r) => r.status === "submitted");
  const results = own
    ? job.results.map((r): PublicVaultResult => ({ ...r, reason: maskCode(outcomeOf(r).reason, copied) }))
    : job.results
        .map((r): AnonymousVaultResult => ({ status: r.status, reason: maskCode(outcomeOf(r).reason, copied) }))
        .sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || (a.reason ?? "").localeCompare(b.reason ?? ""));
  const { fanOut, ...rest } = job;
  const out: PublicSignalJob = { ...rest, results };
  // A run's error is the relay's or the enclave's text, which can name an asset: only fixed texts
  // that name nothing go to anyone but the leader.
  if (!own && out.error !== undefined && !SAFE_ERRORS.has(out.error)) out.error = "the run stopped on an error";
  if (fanOut) {
    const planSkips: Partial<Record<ReasonCode, number>> = {};
    for (const [text, n] of Object.entries(fanOut.planSkips)) {
      const code = maskCode(reasonCode(text), copied);
      planSkips[code] = (planSkips[code] ?? 0) + n;
    }
    out.fanOut = { ...fanOut, planSkips, budgets: own && copied ? fanOut.budgets : [] };
    // The plan's error is the enclave's or the RPC's text: only the leader sees it.
    if (!own && out.fanOut.planError !== undefined) out.fanOut.planError = "the plan could not be made";
  }
  return out;
}

/** True for a value that is one of the codes, for data read back from the file. */
export const isReasonCode = (value: unknown): value is ReasonCode => typeof value === "string" && (REASON_CODES as readonly string[]).includes(value);
