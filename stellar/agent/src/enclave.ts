/**
 * HTTP client for the enclave service (`stellar/enclave`). Request and response shapes mirror
 * `stellar/enclave/src/api.rs`; 64- and 128-bit numbers travel as decimal strings. The enclave's
 * `POST` routes require a bearer token once `ENCLAVE_API_TOKEN` is set on the enclave.
 *
 * The enclave reads the signal record, the ledger, the vault, the pools and the oracle from Stellar
 * itself, so a request names only what to act on: a commitment and its ciphertext, a commitment and
 * the vaults to allocate it to, or a commitment, a vault and a nonce. It refuses any other field (400).
 */

export interface EnclaveKeys {
  mode: string;
  signing_key: string;
  signing_key_strkey: string;
  encryption_key: string;
}

export interface EnclavePlan {
  pool: string;
  token_in: string;
  token_out: string;
  in_idx: number;
  out_idx: number;
  amount_in: string;
  min_out: string;
  usd_value: string;
}

export type AuthorizeResponse =
  | {
      status: "signed";
      plan: EnclavePlan;
      proof: { signal: string; expires_at_ledger: number; signature: string };
      auth_payload: string;
      /** Ledger the vault's Soroban signature expires at, chosen by the enclave from the ledger it read. */
      signature_expiration_ledger: number;
    }
  | { status: "skipped"; reason: string };

/** Most vaults one `/plan` request may name. */
export const PLAN_MAX_VAULTS = 200;

/**
 * One vault's share of a signal from `/plan`: the most it may trade (base units of the input
 * token), or why it gets nothing.
 */
export type Allocation = { vault: string; amount_in: string } | { vault: string; skipped: string };

/**
 * `/plan`'s answer. `budget` is the input, per pool (base units), the enclave allows this signal
 * after this request: the per-signal depth cap left, bounded by the price band of the vaults
 * allocated. Every allocated vault gets the same fraction of what it would trade without the
 * budget. Nothing is signed.
 */
export interface PlanResponse {
  allocations: Allocation[];
  budget: Record<string, string>;
}

/** What the relay asks the enclave to authorize: one vault's trade of one signal, under its own nonce. */
export interface AuthorizeInput {
  commitment: string;
  vault: string;
  nonce: bigint;
}

/**
 * A refusal from the enclave, with its HTTP status. The relay acts on these: 401 means the API
 * token is missing or wrong; 409 from `/signals` means the enclave's RPC has not seen the commit
 * yet; 404 from `/plan` or `/authorize` means the enclave does not hold the signal (it restarted);
 * 502 means the enclave could not read the chain; 503 from `/authorize` means concurrent
 * authorizations of the signal kept changing the trade, and asking again may succeed.
 */
export class EnclaveError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(`enclave ${status}: ${message}`);
  }
}

export class EnclaveClient {
  /**
   * `apiToken` is the enclave's `ENCLAVE_API_TOKEN`. When given, every request carries it as
   * `Authorization: Bearer <token>`.
   */
  constructor(
    private readonly baseUrl: string,
    private readonly apiToken?: string,
  ) {}

  private async call<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = {};
    if (body) headers["content-type"] = "application/json";
    if (this.apiToken) headers.authorization = `Bearer ${this.apiToken}`;
    const res = await fetch(`${this.baseUrl.replace(/\/$/, "")}${path}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    if (!res.ok) {
      let message = text;
      try {
        message = (JSON.parse(text) as { error?: string }).error ?? text;
      } catch {
        // keep the raw text
      }
      if (res.status === 401) {
        message += this.apiToken
          ? " (the relay's ENCLAVE_API_TOKEN is not the enclave's)"
          : " (the enclave requires a token: set ENCLAVE_API_TOKEN for the relay)";
      }
      throw new EnclaveError(res.status, message);
    }
    return JSON.parse(text) as T;
  }

  keys(): Promise<EnclaveKeys> {
    return this.call("GET", "/keys");
  }

  /** Hand over a sealed signal. The enclave checks it against the record it reads on-chain. */
  async submitSignal(commitment: string, ciphertext: string): Promise<void> {
    await this.call("POST", "/signals", { commitment, ciphertext });
  }

  /**
   * Allocate the signal across `vaults` (at most `PLAN_MAX_VAULTS`) before any of them is
   * authorized. An allocation never grows when planned again, and `/authorize` then trades at most
   * the vault's allocation.
   */
  plan(commitment: string, vaults: readonly string[]): Promise<PlanResponse> {
    return this.call("POST", "/plan", { commitment, vaults });
  }

  /** Ask for one vault's signed swap authorization, or the reason the vault is skipped. */
  authorize({ commitment, vault, nonce }: AuthorizeInput): Promise<AuthorizeResponse> {
    return this.call("POST", "/authorize", { commitment, vault, nonce: nonce.toString() });
  }
}
