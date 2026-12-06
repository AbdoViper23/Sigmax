/**
 * Sigmax agent: relay HTTP API plus relayer.
 *
 * Environment:
 *   RELAYER_SECRET            S... secret of the account that submits swaps and pays fees, unless
 *                             channel accounts are set (required)
 *   SIGMAX_DEPLOYMENT         path to the deployment file (default ../deployments/testnet.json)
 *   ENCLAVE_URL               enclave service (default http://127.0.0.1:8787)
 *   ENCLAVE_API_TOKEN         the enclave's API token; when set it is sent as `Authorization: Bearer`
 *                             on every enclave request (required once the enclave has one)
 *   AGENT_HOST/PORT           listen address (default 127.0.0.1:8788)
 *   CORS_ORIGIN               comma-separated browser origins allowed to call the API
 *                             (default http://localhost:5174,http://127.0.0.1:5174, the web dev
 *                             server); `*` allows any origin and must be set explicitly
 *   AGENT_RATE_LIMIT_PER_MIN  `POST /signals` requests allowed per remote address per minute
 *                             (default 30)
 *   RELAYER_CHANNEL_SECRETS   comma-separated S... secrets of funded channel accounts (default none).
 *                             With N channels, up to N swaps are in flight at once, each from its own
 *                             channel as source and fee payer; RELAYER_SECRET's account then submits
 *                             no swaps. Without channels every swap goes out from RELAYER_SECRET's
 *                             account, one at a time. Run the enclave with ENCLAVE_WORKERS at least
 *                             N, or authorizations queue behind one another. Testnet channels:
 *                             `pnpm channels setup <n>`, then `pnpm --silent channels env`.
 *   RELAYER_MAX_IN_FLIGHT     most swaps in flight at once with channels, 1 to N (default N), so
 *                             their combined price impact stays small
 *
 * The API itself is described in `http.ts`.
 */

import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { resolve } from "node:path";

import { Chain, keypairSigner, parseDeployment } from "@sigmax/stellar-client";
import { Keypair } from "@stellar/stellar-sdk";

import { EnclaveClient } from "./enclave.js";
import { createApi, nodeListener, parseCorsOrigins, RateLimiter } from "./http.js";
import { Relay } from "./relay.js";

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

/**
 * The channel accounts in `RELAYER_CHANNEL_SECRETS`. Each must be a valid secret, listed once, and
 * not the relayer's own account. Errors name a channel by its position, never by its secret.
 */
function parseChannels(raw: string | undefined, relayer: string): Keypair[] {
  const secrets = (raw ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s !== "");
  const keys = secrets.map((s, i) => {
    try {
      return Keypair.fromSecret(s);
    } catch {
      return fail(`RELAYER_CHANNEL_SECRETS entry ${i + 1} is not an S... secret key`);
    }
  });
  const seen = new Set<string>();
  for (const kp of keys) {
    if (kp.publicKey() === relayer) fail("RELAYER_CHANNEL_SECRETS must not list the relayer's own account");
    if (seen.has(kp.publicKey())) fail(`RELAYER_CHANNEL_SECRETS lists ${kp.publicKey()} twice`);
    seen.add(kp.publicKey());
  }
  return keys;
}

/** `RELAYER_MAX_IN_FLIGHT`: 1 to the channel count, defaulting to the channel count; 1 without channels. */
function parseMaxInFlight(raw: string | undefined, channels: number): number {
  if (raw === undefined || raw === "") return Math.max(1, channels);
  if (channels === 0) fail("RELAYER_MAX_IN_FLIGHT needs RELAYER_CHANNEL_SECRETS: without channels swaps go one at a time");
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > channels) fail(`RELAYER_MAX_IN_FLIGHT must be a whole number from 1 to ${channels} (one per channel)`);
  return n;
}

function main(): void {
  const secret = process.env.RELAYER_SECRET;
  if (!secret) fail("RELAYER_SECRET is required (an S... secret key; Testnet only)");
  const ratePerMinute = Number(process.env.AGENT_RATE_LIMIT_PER_MIN ?? 30);
  if (!Number.isInteger(ratePerMinute) || ratePerMinute < 1) fail("AGENT_RATE_LIMIT_PER_MIN must be a whole number of at least 1");

  const relayerKey = Keypair.fromSecret(secret);
  const channelKeys = parseChannels(process.env.RELAYER_CHANNEL_SECRETS, relayerKey.publicKey());
  const maxInFlight = parseMaxInFlight(process.env.RELAYER_MAX_IN_FLIGHT, channelKeys.length);
  const deploymentPath = resolve(process.env.SIGMAX_DEPLOYMENT ?? "../deployments/testnet.json");
  const deployment = parseDeployment(JSON.parse(readFileSync(deploymentPath, "utf-8")));
  const chain = new Chain(deployment);
  const apiToken = process.env.ENCLAVE_API_TOKEN || undefined;
  // The enclave accepts printable ASCII without spaces; anything else could not travel in a header.
  if (apiToken && !/^[\x21-\x7e]+$/.test(apiToken)) fail("ENCLAVE_API_TOKEN must be printable ASCII without spaces");
  const enclave = new EnclaveClient(process.env.ENCLAVE_URL ?? "http://127.0.0.1:8787", apiToken);
  const relay = new Relay(
    chain,
    enclave,
    { publicKey: relayerKey.publicKey(), signer: keypairSigner(relayerKey) },
    { channels: channelKeys.map((kp) => ({ publicKey: kp.publicKey(), signer: keypairSigner(kp) })), maxInFlight },
  );
  const channels = channelKeys.map((kp) => kp.publicKey());
  const corsOrigins = parseCorsOrigins(process.env.CORS_ORIGIN);

  const api = createApi({
    relay,
    health: async () => ({
      ok: true,
      relayer: relayerKey.publicKey(),
      channels,
      maxInFlight,
      enclave: await enclave.keys().catch((e: unknown) => ({ error: String(e) })),
      contracts: deployment.contracts,
    }),
    corsOrigins,
    rateLimit: new RateLimiter(ratePerMinute),
  });

  const host = process.env.AGENT_HOST ?? "127.0.0.1";
  const port = Number(process.env.AGENT_PORT ?? 8788);
  createServer(nodeListener(api)).listen(port, host, () => {
    console.log(`sigmax agent on http://${host}:${port}; relayer ${relayerKey.publicKey()}; factory ${deployment.contracts.vaultFactory}`);
    console.log(
      `browser origins: ${corsOrigins.join(", ") || "none"}; enclave token: ${apiToken ? "set" : "not set"}; ` +
        `signal posts per address per minute: ${ratePerMinute}`,
    );
    console.log(
      channels.length > 0
        ? `swaps from ${channels.length} channel accounts, at most ${maxInFlight} in flight: ${channels.join(", ")}`
        : "swaps from the relayer account, one at a time",
    );
  });
}

main();
