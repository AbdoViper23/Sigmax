/**
 * A leader's relay session for the Testnet scripts. The relay serves a job's full per-vault results
 * (vault, amounts, tx, order, attempts, channel) only to the job's leader, signed in with a session
 * token; anyone else gets each result's `status` and `reason` only (`agent/src/outcomes.ts`).
 *
 * Sign-in (`agent/src/session.ts`): `POST /sessions/:address/challenge` gives a message, the leader
 * signs it per SEP-53 (`Keypair.signMessage`, 64 bytes as base64), `POST /sessions/:address` with
 * `{ message, signature }` gives `{ token, expiresAt }`, sent as `Authorization: Bearer <token>`.
 *
 * The token is cached until a minute before it expires. The relay treats a token it no longer
 * accepts (it restarted, so its key changed) as no token at all: job reads then come back without
 * the vault fields instead of failing. A 401, or such a job of this leader's, makes the session
 * sign in again, once per read. Neither the leader's secret nor the token is ever printed.
 */

import { withRetry } from "@sigmax/stellar-client";
import type { Keypair } from "@stellar/stellar-sdk";

const REFRESH_MARGIN_MS = 60_000;

export interface LeaderSession {
  readonly address: string;
  /** `GET /signals/:commitment` with the leader's token: full results for the leader's own jobs. */
  readJob<T extends { leader?: string; results: unknown[] }>(commitment: string): Promise<T>;
  /** A valid token, signing in when there is none cached or it is about to expire. */
  token(): Promise<string>;
  /** Drop the cached token; the next read signs in again. */
  reset(): void;
}

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const res = await withRetry(() =>
    fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  );
  const json = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(`relay ${new URL(url).pathname}: ${json.error ?? res.status}`);
  return json;
}

/** True when a job of `address` came back without the leader's fields: the token was not accepted. */
function servedAnonymously(job: { leader?: string; results: unknown[] }, address: string): boolean {
  return job.leader === address && job.results.some((r) => typeof r !== "object" || r === null || !("vault" in r));
}

export function leaderSession(relayUrl: string, leader: Keypair): LeaderSession {
  const base = relayUrl.replace(/\/+$/, "");
  const address = leader.publicKey();
  const sessionPath = `${base}/sessions/${encodeURIComponent(address)}`;
  let cached: { token: string; expiresAt: number } | undefined;
  let signingIn: Promise<string> | undefined;

  const signIn = async (): Promise<string> => {
    const { message } = await postJson<{ message: string }>(`${sessionPath}/challenge`, {});
    if (typeof message !== "string" || !message.startsWith("Sigmax session\n")) {
      throw new Error("relay sent a sign-in challenge that is not a Sigmax session challenge; not signing it");
    }
    const signature = Buffer.from(leader.signMessage(message)).toString("base64");
    const { token, expiresAt } = await postJson<{ token: string; expiresAt: string }>(sessionPath, { message, signature });
    if (typeof token !== "string" || !token) throw new Error("relay answered the sign-in without a token");
    const expires = Date.parse(expiresAt);
    cached = { token, expiresAt: Number.isFinite(expires) ? expires : Date.now() + 10 * 60_000 };
    return token;
  };

  const token = async (): Promise<string> => {
    if (cached && cached.expiresAt - REFRESH_MARGIN_MS > Date.now()) return cached.token;
    // Concurrent reads share one sign-in.
    signingIn ??= signIn().finally(() => {
      signingIn = undefined;
    });
    return signingIn;
  };

  const reset = () => {
    cached = undefined;
  };

  const get = async <T>(path: string): Promise<{ status: number; json: T & { error?: string } }> => {
    const bearer = await token();
    const res = await withRetry(() => fetch(`${base}${path}`, { headers: { authorization: `Bearer ${bearer}` } }));
    return { status: res.status, json: (await res.json().catch(() => ({}))) as T & { error?: string } };
  };

  const readJob = async <T extends { leader?: string; results: unknown[] }>(commitment: string): Promise<T> => {
    const path = `/signals/${commitment}`;
    for (let attempt = 0; ; attempt++) {
      const { status, json } = await get<T>(path);
      const rejected = status === 401 || (status === 200 && Array.isArray(json.results) && servedAnonymously(json, address));
      if (rejected && attempt === 0) {
        reset();
        continue;
      }
      if (status !== 200) throw new Error(`relay ${path}: ${json.error ?? status}`);
      if (rejected) throw new Error(`relay ${path}: the leader's session was not accepted after signing in again`);
      return json;
    }
  };

  return { address, readJob, token, reset };
}
