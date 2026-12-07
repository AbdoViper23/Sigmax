/**
 * Typed client for the Sigmax relay (`stellar/agent/src/http.ts`).
 *
 * Existing API: `GET /health`, `POST /signals`, `GET /signals`, `GET /signals/:commitment`.
 * Read API (read-only, built from chain data; shapes from `.claude/web-redesign/SPEC.md`):
 * `GET /leaders`, `GET /leaders/:address`, `GET /vaults?owner=G...`, `GET /vaults/:vault/activity`.
 * Leader session (`lib/session.ts`): `POST /leaders/:address/session/challenge`,
 * `POST /leaders/:address/session`, then the token on the leader's own routes, such as
 * `GET|PUT /leaders/:address/notebook` (`lib/notebook.ts`).
 *
 * Amounts on the wire are decimal strings of base units (7 decimals), never floats. Job times are
 * milliseconds; read-API times are ISO-8601 strings. `toDate` in `format.ts` reads all of them.
 */

import type { ReasonCode } from "./copy";
import { RELAY_URL } from "./deployment";

// -- wire types: existing API -------------------------------------------------------------------

/** `GET /health`. `enclave` is the enclave's own `/keys` answer, or an error when unreachable. */
export interface RelayHealth {
  ok: boolean;
  relayer: string;
  channels: string[];
  maxInFlight: number;
  enclave: EnclaveKeys | { error: string };
  contracts: { signalRegistry: string; enclaveRegistry: string; vaultFactory: string };
}

export interface EnclaveKeys {
  /** `software` in Tranche 1; hardware attestation comes later. */
  mode: string;
  /** ed25519 signing key, hex. */
  signing_key: string;
  signing_key_strkey: string;
  /** ECIES encryption key leaders seal to, hex. */
  encryption_key: string;
}

export const enclaveKeysOf = (h: RelayHealth | undefined): EnclaveKeys | null =>
  h && !("error" in h.enclave) ? h.enclave : null;

/**
 * `done`: every vault was handled. `partial`: the job ran, but at least one vault still failed after
 * the relay's retries. `failed`: it could not run at all; see `error`.
 */
export type JobStatus = "waiting-for-commit" | "executing" | "done" | "partial" | "failed";

export const FINAL_JOB_STATUSES: readonly JobStatus[] = ["done", "partial", "failed"];

export interface VaultResult {
  vault: string;
  status: "submitted" | "skipped" | "failed";
  reason?: string;
  attempts: number;
  tx?: string;
  tokenIn?: string;
  tokenOut?: string;
  /** Base units of `tokenIn`. */
  amountIn?: string;
  minOut?: string;
  /** Output the pool returned, base units of `tokenOut`. */
  amountOut?: string;
  ledger?: number;
  order?: number;
  channel?: string;
}

export interface SignalJob {
  commitment: string;
  /** Milliseconds since the epoch. */
  receivedAt: number;
  status: JobStatus;
  leader?: string;
  results: VaultResult[];
  error?: string;
  finishedAt?: number;
}

// -- wire types: read API ----------------------------------------------------------------------
// Mirrors stellar/agent/src/read-api.ts. Times are ISO-8601 strings (ledger close times); USD is
// 7-decimal base units as an integer string. Every read route answers 503 until the relay's indexer
// has caught up once (`RelayError.status === 503`): show "still reading the chain", not an error.

/** One row of `GET /leaders`. Every number is derived from chain data. */
export interface LeaderSummary {
  /** The leader's Stellar account (G...): their only identity. */
  address: string;
  /** Signals committed in the Signal Registry. */
  signals: number;
  /** Close time (ISO-8601) of the ledger of the latest indexed signal; null when none is indexed. */
  lastSignalAt: string | null;
  /** Factory vaults whose current policy follows this leader. */
  followers: number;
  /** Those vaults' balances at the Reflector price: 7-decimal USD, integer string. */
  delegatedUsd: string;
  /** Swaps vaults made on this leader's signals (`SwapAuthorized` events). */
  copiedTrades: number;
}

export interface LeaderSignal {
  /** Hex commitment, the signal's id everywhere. */
  commitment: string;
  seq: number;
  committedAt: string;
  ledger: number;
  /** The commit transaction. */
  tx: string;
  /**
   * Per-vault outcome. `source: "relay"`: this relay ran the signal and counted every vault.
   * `source: "chain"`: only swaps seen on-chain are known; `skipped` and `failed` are null.
   */
  vaults: { submitted: number; skipped: number | null; failed: number | null; source: "relay" | "chain" };
  /**
   * How many vaults did not copy it, per reason code (skipped or failed). Absent: no outcomes were
   * kept for this signal (chain-only, or an older relay). `{}`: every vault copied it.
   */
  reasons?: Partial<Record<OutcomeReason, number>>;
}

/** Why a vault did not copy a signal: the relay's fixed reason codes, defined once in `copy.ts`. */
export type OutcomeReason = ReasonCode;

/** A copied trade: one swap a vault made on a leader's signal. */
export interface CopiedTrade {
  vault: string;
  /** Commitment (hex) of the signal it copied. */
  signal: string;
  /** That signal's number in the leader's record ("Signal 6"); null when it is before the indexed history, absent on older relays. */
  signalSeq?: number | null;
  leader: string;
  pool: string;
  tokenIn: string;
  tokenOut: string;
  /** Base units of `tokenIn`. */
  amountIn: string;
  /** Pool output in base units of `tokenOut`; null when unknown (then `minOut` is the floor). */
  amountOut: string | null;
  minOut: string;
  /** 7-decimal USD value of `amountIn`, as the vault computed it. */
  usdValue: string;
  tx: string;
  ledger: number;
  /** ISO-8601 close time of the ledger. */
  at: string;
}

/** `GET /leaders/:address`. */
export interface LeaderDetail extends LeaderSummary {
  /** The account's `home_domain` as the relay last checked it; null before the check or when it has none. Show only with `verified`. */
  homeDomain: string | null;
  /** True when that domain's stellar.toml lists this address in `ACCOUNTS` (SEP-1). False until checked. */
  verified: boolean;
  /** Every signal of this leader (same as `signals`); `recentSignals` may list only the latest of them. Absent on older relays. */
  signalsTotal?: number;
  recentSignals: LeaderSignal[];
  recentTrades: CopiedTrade[];
}

/** One entry of `GET /vaults?owner=`. */
export interface OwnedVault {
  vault: string;
  /** Leader of the current policy; null when it cannot be read. */
  leader: string | null;
  /** Close time of the ledger the vault was created in; null when outside the indexed history. */
  createdAt: string | null;
}

/** `GET /index/status`: how far the relay's indexer has read. Always served. */
export interface IndexStatus {
  ready: boolean;
  caughtUp: boolean;
  nextLedger: number;
  latestLedger: number | null;
  oldestRetainedLedger: number | null;
  historyFromLedger: number | null;
  gaps: unknown[];
  snapshotAt: string | null;
  factoryVaults: number;
  signals: number;
  swaps: number;
  lastError: string | null;
}

// -- transport ---------------------------------------------------------------------------------

/** A relay answer other than 2xx, or no answer at all (`status` 0). 503 on read routes: still indexing. */
export class RelayError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** The answer's JSON body, when there was one (a notebook 409 carries the current `etag`). */
    readonly body?: unknown,
  ) {
    super(message);
    this.name = "RelayError";
  }
}

export interface RelayRequestInit {
  /** Sent as JSON. Without `method`, a body makes the request a POST. */
  body?: unknown;
  /** Default: GET, or POST when there is a body. */
  method?: "GET" | "POST" | "PUT";
  signal?: AbortSignal;
  /**
   * A leader session token (`lib/session.ts`), sent as `Authorization: Bearer <token>`. Only for
   * the leader's own reads and writes; public reads go without it, so they stay cacheable for all.
   */
  token?: string | null;
}

export async function request<T>(path: string, init?: RelayRequestInit): Promise<T> {
  let res: Response;
  const headers: Record<string, string> = {};
  if (init?.body !== undefined) headers["content-type"] = "application/json";
  if (init?.token) headers.authorization = `Bearer ${init.token}`;
  try {
    res = await fetch(`${RELAY_URL}${path}`, {
      method: init?.method ?? (init?.body === undefined ? "GET" : "POST"),
      headers: Object.keys(headers).length ? headers : undefined,
      body: init?.body === undefined ? undefined : JSON.stringify(init.body),
      signal: init?.signal,
    });
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") throw e;
    throw new RelayError("The Sigmax relay did not answer. Check your connection, then try again.", 0);
  }
  const json = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok) throw new RelayError(json?.error ?? `The relay answered HTTP ${res.status}.`, res.status, json ?? undefined);
  if (json === null) throw new RelayError("The relay sent an empty or unreadable answer.", res.status);
  return json;
}

/** `token`: the leader's session token, on routes whose answer depends on it (see `RelayRequestInit.token`). */
type Opts = { signal?: AbortSignal; token?: string | null };

/** `POST /leaders/:address/session/challenge`: a message to sign; it starts with `Sigmax leader session`. */
export interface SessionChallenge {
  message: string;
  expiresAt: string;
}

/** `POST /leaders/:address/session`: a bearer token for the leader's own routes (12 hours; a relay restart ends it). */
export interface SessionToken {
  token: string;
  expiresAt: string;
}

/** `GET /leaders/:address/notebook`: the leader's encrypted notebook; every field null when there is none. */
export interface NotebookBlob {
  /** Standard base64 of bytes the relay cannot read. */
  ciphertext: string | null;
  /** Hex sha256 of those bytes; send it back as `expect` to write over exactly this version. */
  etag: string | null;
  updatedAt: string | null;
}

const leaderPath = (address: string) => `/leaders/${encodeURIComponent(address)}`;

export const relay = {
  health: (o?: Opts) => request<RelayHealth>("/health", o),

  /**
   * Hand the relay a sealed signal. Idempotent: posting the same commitment again re-runs unfinished
   * vaults. With the leader's token the answer keeps each vault's amounts.
   */
  postSignal: (commitment: string, ciphertext: string, o?: Opts) => request<SignalJob>("/signals", { body: { commitment, ciphertext }, ...o }),
  jobs: (o?: Opts) => request<SignalJob[]>("/signals", o),
  /** Without the job's leader's token, each vault's tokens, amounts and transaction are left out. */
  job: (commitment: string, o?: Opts) => request<SignalJob>(`/signals/${commitment}`, o),

  leaders: (o?: Opts) => request<LeaderSummary[]>("/leaders", o),
  /** With the leader's own token the answer adds `holdings` and the trades of its open positions. */
  leader: (address: string, o?: Opts) => request<LeaderDetail>(leaderPath(address), o),

  /** A challenge for `address` to sign with its wallet (the relay requires a JSON body, even empty). */
  sessionChallenge: (address: string, o?: Opts) => request<SessionChallenge>(`${leaderPath(address)}/session/challenge`, { body: {}, ...o }),
  /** Trade a signed challenge (`signature`: 64 bytes, base64) for a session token. */
  openSession: (address: string, message: string, signature: string, o?: Opts) =>
    request<SessionToken>(`${leaderPath(address)}/session`, { body: { message, signature }, ...o }),
  /** The leader's encrypted notebook (needs its token). */
  notebook: (address: string, o: Opts & { token: string }) => request<NotebookBlob>(`${leaderPath(address)}/notebook`, o),
  /**
   * Store the notebook. `expect`: the etag last read (null: there was none). 409 when it changed
   * meanwhile (`RelayError.body.etag` is the current one); 403 until the chain knows the leader.
   */
  putNotebook: (address: string, ciphertext: string, expect: string | null, o: Opts & { token: string }) =>
    request<{ etag: string; updatedAt: string }>(`${leaderPath(address)}/notebook`, { method: "PUT", body: { ciphertext, expect }, ...o }),
  vaultsOf: (owner: string, o?: Opts) => request<OwnedVault[]>(`/vaults?owner=${encodeURIComponent(owner)}`, o),
  indexStatus: (o?: Opts) => request<IndexStatus>("/index/status", o),
  vaultActivity: (vault: string, o?: Opts) => request<CopiedTrade[]>(`/vaults/${encodeURIComponent(vault)}/activity`, o),
};

/**
 * Poll a job until it reaches a final status, or `maxPolls` polls pass (default about six minutes).
 * Returns null when the relay no longer knows the job (for example after a restart). Ported from
 * the Tranche 1 leader page.
 */
export async function waitForJob(
  commitment: string,
  onUpdate: (job: SignalJob) => void,
  opts: { intervalMs?: number; maxPolls?: number; signal?: AbortSignal } = {},
): Promise<SignalJob | null> {
  const { intervalMs = 3000, maxPolls = 120, signal } = opts;
  let last: SignalJob | null = null;
  for (let i = 0; i < maxPolls; i++) {
    try {
      last = await relay.job(commitment, { signal });
    } catch (e) {
      if (signal?.aborted) throw e;
      return null;
    }
    onUpdate(last);
    if (FINAL_JOB_STATUSES.includes(last.status)) return last;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return last;
}
