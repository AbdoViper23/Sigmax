/**
 * Typed client for the Sigmax relay (`stellar/agent/src/http.ts`).
 *
 * Existing API: `GET /health`, `POST /signals`, `GET /signals`, `GET /signals/:commitment`.
 * Read API (read-only, built from chain data; shapes from `.claude/web-redesign/SPEC.md`):
 * `GET /leaders`, `GET /leaders/:address`, `GET /vaults?owner=G...`, `GET /vaults/:vault/activity`.
 * Sessions (`lib/session.ts`): `POST /sessions/:address/challenge`, `POST /sessions/:address`
 * (older relays: `POST /leaders/:address/session/challenge`, `POST /leaders/:address/session`),
 * then the token on the routes only that address may use: the leader's own, such as
 * `GET|PUT /leaders/:address/notebook` (`lib/notebook.ts`), and a vault owner's:
 * `GET /vaults/:vault/positions?state=open`, `GET /vaults/:vault/outcomes`, the open trades'
 * swaps in `GET /vaults/:vault/activity`, and `POST /vaults/:vault/exits`.
 * Leader approval: `GET /roles/:address` (public); `POST /applications` and
 * `GET /applications/:address` with the applicant's session; `GET /admin/applications` and
 * `POST /admin/leaders/:address` with the admin's session.
 *
 * Amounts on the wire are decimal strings of base units (7 decimals), never floats. Job times are
 * milliseconds; read-API times are ISO-8601 strings. `toDate` in `format.ts` reads all of them.
 */

import type { ReasonCode } from "./copy";
import { DEMO } from "./demo/flag";
import { demoRequest, installDemoFetch } from "./demo/relay";
import { RELAY_URL } from "./deployment";
import type { VaultOutcome } from "./portfolio";
import type { VaultPosition, VaultPositions } from "./positions";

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
  /** False when Sigmax has not approved this leader (not in `GET /leaders`). Absent on older relays: listed. */
  listed?: boolean;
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

// -- wire types: leader approval -----------------------------------------------------------------

/** `GET /roles/:address`: what the relay lets this address do. Public. */
export interface Roles {
  address: string;
  /** Sigmax approved this leader: listed in `GET /leaders`, and the relay runs their signals. */
  leader: boolean;
  /** The Sigmax admin, who decides applications on `/admin`. */
  admin: boolean;
}

/**
 * `POST /applications`. Trimmed by the relay. `name` 1-60 characters; `contact` an `https://` link
 * on `x.com`, `twitter.com` or `t.me`, at most 200; `style` 1-280. No control characters.
 */
export interface ApplicationRequest {
  name: string;
  contact: string;
  style: string;
}

/** An application to lead. Never on-chain; only its address's session and the admin read it. */
export interface Application extends ApplicationRequest {
  address: string;
  status: "pending" | "approved" | "rejected";
  /** ISO-8601. */
  createdAt: string;
  /** ISO-8601; null while pending. A rejected address may apply again 7 days after it. */
  decidedAt: string | null;
}

/** `GET /admin/applications` (admin session). */
export interface AdminApplications {
  pending: Application[];
  decided: Application[];
  /** Approved leader addresses. */
  approved: string[];
}

/** `POST /admin/leaders/:address`: approve or reject an application, or remove an approved leader. */
export type LeaderDecision = "approve" | "reject" | "remove";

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
  /** A 2xx answer without a JSON body resolves to `{}` instead of an error (write routes). */
  allowEmpty?: boolean;
  /** A 2xx answer of JSON `null` (or no body) resolves to null instead of an error. */
  allowNull?: boolean;
}

export async function request<T>(path: string, init?: RelayRequestInit): Promise<T> {
  // The demo build (`VITE_DEMO=1`) answers from its illustrative dataset; nothing leaves the page.
  if (DEMO) return demoRequest<T>(path, init);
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
  if (json === null) {
    if (init?.allowNull) return null as T;
    if (init?.allowEmpty) return {} as T;
    throw new RelayError("The relay sent an empty or unreadable answer.", res.status);
  }
  return json;
}

// The few modules that `fetch` the relay directly get the same demo answers.
if (DEMO) installDemoFetch();

/** `token`: the session token, on routes whose answer depends on it (see `RelayRequestInit.token`). */
type Opts = { signal?: AbortSignal; token?: string | null };

/**
 * Which relay routes issued a session challenge: the generic `/sessions/:address` ones, or the
 * older `/leaders/:address/session` ones. The token must be opened on the same family.
 */
export type SessionRoute = "sessions" | "leaders";

/**
 * `POST /sessions/:address/challenge` (or the older leader route): a message to sign. Its first
 * line is `Sigmax session` (`Sigmax leader session` on the older route), its second
 * `Address: <address>`; `lib/session.ts` refuses anything else unsigned.
 */
export interface SessionChallenge {
  message: string;
  expiresAt: string;
  /** Added by this client, not the relay: the route family that answered. Absent: `sessions`. */
  route?: SessionRoute;
}

/** `POST /sessions/:address` (or the older leader route): a bearer token for that address's own routes (12 hours; a relay restart ends it). */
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

/**
 * `POST /vaults/:vault/exits`: the owner's Exit now, recorded as a sale. `withdrawTx` took the
 * asset from the vault to the owner; `saleTx` sold it for the funding asset in the vault's pool
 * from the owner's wallet, after the withdrawal and within an hour of it. Both are transaction
 * hashes (hex). The relay checks both on chain before it closes the position.
 */
export interface VaultExitRequest {
  withdrawTx: string;
  saleTx: string;
}

/**
 * The relay's answer to a recorded exit (`stellar/agent/src/exits.ts`): 201 when recorded now, 200
 * when this pair was recorded before (posting again is safe). `position`: the vault position it
 * closed, as served to the owner (null when not found); `pending`: true until the relay's index has
 * read the sale into that position (refetch the vault's positions until it is false).
 */
export interface VaultExitRecorded {
  exit?: {
    vault: string;
    owner: string;
    asset: string;
    fundingAsset: string;
    pool: string;
    withdrawTx: string;
    saleTx: string;
    withdrawn: string;
    [k: string]: unknown;
  };
  position?: VaultPosition | null;
  pending?: boolean;
}

/**
 * Why the relay refused to record an exit: `RelayError.body.code` (with `error` in words). 400
 * `bad_request`, 401 `no_session`, 403 `not_owner`, 404 `not_a_vault`, 503 `indexing`, 502
 * `chain_unavailable`; the transactions not proving an exit of this vault give codes such as
 * `withdraw_not_found`, `not_a_withdrawal`, `withdraw_not_to_owner`, `no_open_position`,
 * `not_a_sale`, `sale_not_by_owner`, `pool_not_allowlisted`, `wrong_pair`, `sale_before_withdrawal`,
 * `sale_too_late`, `sold_more_than_withdrawn` (the full list is the relay's `ExitCode`).
 */
export type VaultExitRefusal = { error: string; code: string };

const leaderPath = (address: string) => `/leaders/${encodeURIComponent(address)}`;
const vaultPath = (vault: string) => `/vaults/${encodeURIComponent(vault)}`;
const sessionPath = (address: string) => `/sessions/${encodeURIComponent(address)}`;
const rolesPath = (address: string) => `/roles/${encodeURIComponent(address)}`;
const applicationPath = (address: string) => `/applications/${encodeURIComponent(address)}`;
const adminLeaderPath = (address: string) => `/admin/leaders/${encodeURIComponent(address)}`;

/** `o` as options: a bare string (or null) is a token. */
const optsOf = (o?: Opts | string | null): Opts | undefined => (typeof o === "string" || o === null ? { token: o } : o);

/** The leader routes' answer when the relay has no generic session routes yet. */
const isMissingRoute = (e: unknown) => e instanceof RelayError && e.status === 404;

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

  /**
   * A challenge for `address` to sign with its wallet: `POST /sessions/:address/challenge`, or the
   * older `POST /leaders/:address/session/challenge` when the relay answers 404 (the relay requires
   * a JSON body, even empty). `route` says which answered; pass it on to `openSession`.
   */
  sessionChallenge: async (address: string, o?: Opts): Promise<SessionChallenge> => {
    try {
      const c = await request<SessionChallenge>(`${sessionPath(address)}/challenge`, { body: {}, ...o });
      return { ...c, route: "sessions" };
    } catch (e) {
      if (!isMissingRoute(e)) throw e;
    }
    const c = await request<SessionChallenge>(`${leaderPath(address)}/session/challenge`, { body: {}, ...o });
    return { ...c, route: "leaders" };
  },
  /**
   * Trade a signed challenge (`signature`: 64 bytes, base64) for a session token, on the route
   * family that issued the challenge (`route`; default the generic `POST /sessions/:address`).
   */
  openSession: (address: string, message: string, signature: string, o?: Opts & { route?: SessionRoute }) => {
    const { route, ...rest } = o ?? {};
    const path = route === "leaders" ? `${leaderPath(address)}/session` : sessionPath(address);
    return request<SessionToken>(path, { body: { message, signature }, ...rest });
  },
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
  /**
   * `GET /vaults/:vault/activity`: the vault's copied trades, newest first. Public, but without the
   * vault owner's session token it leaves out the swaps of trades still open (only finished trades'
   * swaps). With the owner's token (`o.token`, or `o` itself as a string) it lists them all.
   */
  vaultActivity: (vault: string, o?: Opts | string | null) => request<CopiedTrade[]>(`${vaultPath(vault)}/activity`, optsOf(o)),
  /**
   * `GET /vaults/:vault/positions?state=open` with the vault owner's session `token` (401 without
   * it, or with anyone else's): the vault's open trades. 404: not a vault of the factory. Validate
   * the list with `parsePositions` (`lib/positions.ts`) before showing it. Closed positions stay
   * public (`fetchVaultPositions(vault, "closed")`).
   */
  vaultOpenPositions: (vault: string, token: string, o?: Omit<Opts, "token">) =>
    request<VaultPositions>(`${vaultPath(vault)}/positions?state=open`, { ...o, token }),
  /**
   * `GET /vaults/:vault/outcomes` with the vault owner's session `token` (401 otherwise): what the
   * vault did with each signal this relay ran, newest first, with a fixed reason code for each skip
   * or failure. Validate with `parseVaultOutcomes` (`lib/portfolio.ts`).
   */
  vaultOutcomes: (vault: string, token: string, o?: Omit<Opts, "token">) => request<VaultOutcome[]>(`${vaultPath(vault)}/outcomes`, { ...o, token }),
  /**
   * `POST /vaults/:vault/exits { withdrawTx, saleTx }` with the vault owner's session `token`:
   * record an Exit now as a sale (TRIAGE round 3, decision 2). The relay verifies both transactions
   * on chain and closes the position with `closedBy: "owner_exit"`. Any non-2xx throws `RelayError`
   * with the relay's `error` text and `body` a `VaultExitRefusal` (`code`): 401 means no owner
   * session (`withSession` signs in again once); 404 a vault outside the factory, or a relay without
   * the route. Posting the same pair again answers 200 with the same record.
   */
  postVaultExit: (vault: string, exit: VaultExitRequest, token: string, o?: Omit<Opts, "token">) =>
    request<VaultExitRecorded>(`${vaultPath(vault)}/exits`, { body: { withdrawTx: exit.withdrawTx, saleTx: exit.saleTx }, ...o, token, allowEmpty: true }),

  /**
   * `GET /roles/:address`: whether `address` is an approved leader and whether it is the admin.
   * Public. Any failure throws, a 404 included: an unknown role is never read as "no role".
   */
  roles: (address: string, o?: Opts) => request<Roles>(rolesPath(address), o),
  /**
   * `POST /applications` with the applicant's session `token`: apply to lead. 201 with the
   * application; 409 when already approved or pending (or rejected less than 7 days ago); 400 on
   * an invalid field (`RelayError.message` says which).
   */
  apply: (body: ApplicationRequest, o: Opts & { token: string }) =>
    request<Application>("/applications", { body: { name: body.name, contact: body.contact, style: body.style }, ...o }),
  /** `GET /applications/:address` with that address's session `token`: its latest application, or null. */
  application: (address: string, o: Opts & { token: string }) => request<Application | null>(applicationPath(address), { ...o, allowNull: true }),
  /** `GET /admin/applications` with the admin's session `token` (403 for anyone else). */
  adminApplications: (o: Opts & { token: string }) => request<AdminApplications>("/admin/applications", o),
  /**
   * `POST /admin/leaders/:address { action }` with the admin's session `token`: approve or reject
   * the address's application, or remove an approved leader. Answers the approved list after it.
   */
  decideLeader: (address: string, action: LeaderDecision, o: Opts & { token: string }) =>
    request<{ approved: string[] }>(adminLeaderPath(address), { body: { action }, ...o }),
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
