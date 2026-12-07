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
 * Read API (`read-api.ts`, `indexer.ts`):
 *   SIGMAX_DATA_DIR               directory of the indexer's data file, which keeps event history
 *                                 past the RPC's ~7-day window (default stellar/agent/.data, git-ignored)
 *   INDEXER_POLL_MS               pause between event polls once caught up, in ms (default 5000)
 *   INDEXER_SNAPSHOT_MS           how often every vault's owner, policy and balances and the oracle
 *                                 prices are read again, in ms (default 120000)
 *   AGENT_READ_RATE_LIMIT_PER_MIN read requests allowed per remote address per minute, counted apart
 *                                 from `POST /signals` (default 300); `GET /leaders/:address/identity`
 *                                 counts as a read
 *
 * Share pages (`share.ts`, `GET /l/:address` and `/l/:address/og.png`):
 *   WEB_ORIGIN                     origin of the web app the share page sends people to
 *                                  (default http://localhost:5174)
 *   PUBLIC_ORIGIN                  origin this relay is reached at from the internet, for the
 *                                  absolute `og:url` and `og:image` (default http://localhost:<AGENT_PORT>)
 *   AGENT_SHARE_RATE_LIMIT_PER_MIN `/l/` requests allowed per remote address per minute, counted
 *                                  apart from the reads (default 120)
 *
 * Positions (`positions.ts`):
 *   POSITION_DUST_USD              a holding worth less than this (7-decimal USD) after a sell or
 *                                  withdrawal closes the position (default 10000000 = $1; keep it
 *                                  equal to the enclave's ENCLAVE_MIN_TRADE_USD)
 *
 * Sessions, notebooks and owners' exits (`session.ts`, `notebook.ts`, `exits.ts`):
 *   AGENT_SESSION_RATE_LIMIT_PER_MIN  sign-in requests (challenge and session) allowed per remote
 *                                  address per minute (default 20)
 *   AGENT_EXIT_RATE_LIMIT_PER_MIN  exit records (`POST /vaults/:vault/exits`, each a few RPC reads)
 *                                  allowed per remote address per minute (default 20)
 *   AGENT_NOTEBOOK_WRITES_PER_MIN  notebook writes allowed per leader per minute (default 20)
 *   AGENT_MAX_NOTEBOOKS            leaders whose notebook the relay keeps, at most (default 2000);
 *                                  they are files under SIGMAX_DATA_DIR/notebooks-<network>/
 *   The session key is drawn at start and kept in memory only: a restart signs everyone out.
 *   Owners' exits are kept in the indexer's data file.
 *
 * Approved leaders and applications (`leaders.ts`):
 *   SIGMAX_ADMIN                   G... address that reads applications and approves, rejects and
 *                                  removes leaders (default: the deployment file's `admin`)
 *   SIGMAX_SEED_LEADERS            comma-separated G... addresses approved when the leaders file
 *                                  does not exist yet (default none); ignored once it exists
 *   AGENT_APPLY_RATE_LIMIT_PER_HOUR new applications to lead (`POST /applications`) accepted per
 *                                  remote address per hour (default 3); invalid or duplicate ones
 *                                  do not count
 *   The list and the applications are kept in SIGMAX_DATA_DIR/leaders-<network>.json (mode 0600).
 *   Only approved leaders are listed by `GET /leaders`, and the relay runs no signal of any other.
 *
 * The API itself is described in `http.ts`.
 */

import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { Chain, keypairSigner, parseDeployment } from "@sigmax/stellar-client";
import { Keypair, scValToNative } from "@stellar/stellar-sdk";

import { EnclaveClient } from "./enclave.js";
import { ExitRecorder, rpcTxSource } from "./exits.js";
import { createApi, nodeListener, parseCorsOrigins, RateLimiter } from "./http.js";
import { IdentityVerifier, rpcAccountReader } from "./identity.js";
import { IndexStore } from "./index-store.js";
import { Indexer, rpcIndexerSource } from "./indexer.js";
import { LeaderBook } from "./leaders.js";
import { Notebooks } from "./notebook.js";
import { OwnerLookup } from "./owners.js";
import { ReadApi } from "./read-api.js";
import { Relay } from "./relay.js";
import { Sessions } from "./session.js";
import { SharePages } from "./share.js";
import { VaultSnapshot } from "./vault-snapshot.js";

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

/** A whole number of at least `min` from the environment, or `fallback` when unset. */
function positiveInt(name: string, fallback: number, min = 1): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min) fail(`${name} must be a whole number of at least ${min}`);
  return n;
}

/** An http(s) origin from the environment (a trailing slash is dropped), or `fallback` when unset. */
function origin(name: string, fallback: string): string {
  const raw = process.env[name] || fallback;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return fail(`${name} must be an origin such as https://app.example`);
  }
  if ((url.protocol !== "https:" && url.protocol !== "http:") || url.pathname !== "/" || url.search || url.hash || url.username || url.password) {
    fail(`${name} must be an http(s) origin without a path, such as https://app.example`);
  }
  return url.origin;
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
  const dataDir = resolve(process.env.SIGMAX_DATA_DIR || fileURLToPath(new URL("../.data/", import.meta.url)));
  const leadersFile = join(dataDir, `leaders-${deployment.network}.json`);
  const seed = (process.env.SIGMAX_SEED_LEADERS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s !== "");
  const admin = process.env.SIGMAX_ADMIN || deployment.admin;
  let leaders: LeaderBook;
  try {
    leaders = new LeaderBook(leadersFile, { seed, admin });
  } catch (e) {
    return fail(`SIGMAX_ADMIN or SIGMAX_SEED_LEADERS: ${e instanceof Error ? e.message : String(e)}`);
  }
  const relay = new Relay(
    chain,
    enclave,
    { publicKey: relayerKey.publicKey(), signer: keypairSigner(relayerKey) },
    {
      channels: channelKeys.map((kp) => ({ publicKey: kp.publicKey(), signer: keypairSigner(kp) })),
      maxInFlight,
      isApprovedLeader: (leader) => leaders.isApproved(leader),
    },
  );
  const channels = channelKeys.map((kp) => kp.publicKey());
  const corsOrigins = parseCorsOrigins(process.env.CORS_ORIGIN);

  const store = new IndexStore(
    { network: deployment.network, signalRegistry: deployment.contracts.signalRegistry, vaultFactory: deployment.contracts.vaultFactory },
    join(dataDir, `index-${deployment.network}.json`),
  );
  const snapshot = new VaultSnapshot(chain);
  const indexer = new Indexer(deployment, rpcIndexerSource(chain.server), store, snapshot, relay, {
    pollIntervalMs: positiveInt("INDEXER_POLL_MS", 5_000, 500),
    snapshotIntervalMs: positiveInt("INDEXER_SNAPSHOT_MS", 120_000, 10_000),
  });
  const readRatePerMinute = positiveInt("AGENT_READ_RATE_LIMIT_PER_MIN", 300);
  const shareRatePerMinute = positiveInt("AGENT_SHARE_RATE_LIMIT_PER_MIN", 120);
  const host = process.env.AGENT_HOST ?? "127.0.0.1";
  const port = Number(process.env.AGENT_PORT ?? 8788);
  const webOrigin = origin("WEB_ORIGIN", "http://localhost:5174");
  const publicOrigin = origin("PUBLIC_ORIGIN", `http://localhost:${port}`);
  const identity = new IdentityVerifier({ readAccount: rpcAccountReader(chain.server) });
  const owners = new OwnerLookup({ read: async (vault) => scValToNative(await chain.read(vault, "owner")) as string });
  const read = new ReadApi({
    store,
    snapshot,
    indexer,
    relay,
    identity,
    dustUsd: BigInt(positiveInt("POSITION_DUST_USD", 10_000_000)),
    owners,
    feeBpsOf: (pool) => deployment.venues.find((v) => v.pool === pool)?.feeBps ?? null,
    isListed: (address) => leaders.isApproved(address),
  });
  const exits = new ExitRecorder({
    store,
    read,
    txs: rpcTxSource(chain.server),
    policyOf: (vault) => chain.vaultPolicy(vault),
    networkPassphrase: deployment.networkPassphrase,
  });
  const sessions = new Sessions({ webOrigin, relayOrigin: publicOrigin, network: deployment.network });
  const notebooks = new Notebooks(join(dataDir, `notebooks-${deployment.network}`), { maxNotebooks: positiveInt("AGENT_MAX_NOTEBOOKS", 2_000) });
  const sessionRatePerMinute = positiveInt("AGENT_SESSION_RATE_LIMIT_PER_MIN", 20);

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
    read,
    readRateLimit: new RateLimiter(readRatePerMinute),
    identity,
    share: new SharePages({ read, webOrigin, publicOrigin, network: deployment.network, identity, isListed: (address) => leaders.isApproved(address) }),
    shareRateLimit: new RateLimiter(shareRatePerMinute),
    sessions,
    sessionRateLimit: new RateLimiter(sessionRatePerMinute),
    notebooks,
    notebookRateLimit: new RateLimiter(positiveInt("AGENT_NOTEBOOK_WRITES_PER_MIN", 20)),
    exits,
    exitRateLimit: new RateLimiter(positiveInt("AGENT_EXIT_RATE_LIMIT_PER_MIN", 20)),
    isLeader: (address) => read.summaryOf(address) !== undefined,
    leaderBook: leaders,
    applyRateLimit: new RateLimiter(positiveInt("AGENT_APPLY_RATE_LIMIT_PER_HOUR", 3), 3_600_000),
  });

  const server = createServer(nodeListener(api));
  let stopping = false;
  const shutdown = (signal: string) => {
    if (stopping) return;
    stopping = true;
    console.log(`${signal}: stopping the indexer and writing its data file`);
    server.close();
    indexer
      .stop()
      .catch((e: unknown) => console.error(`indexer did not stop cleanly: ${String(e)}`))
      .finally(() => process.exit(0));
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));

  store
    .load()
    .then((what) => {
      console.log(`indexer data ${join(dataDir, `index-${deployment.network}.json`)}: ${what}`);
      indexer.start();
    })
    .catch((e: unknown) => fail(`indexer data file cannot be read: ${String(e)}`));

  // Listen only once the approved list is read, so no request is answered from the seed alone.
  leaders
    .load()
    .catch((e: unknown) => fail(`leaders file ${leadersFile} cannot be read: ${String(e)}`))
    .then(() => {
      server.listen(port, host, () => {
        console.log(`sigmax agent on http://${host}:${port}; relayer ${relayerKey.publicKey()}; factory ${deployment.contracts.vaultFactory}`);
        console.log(
          `browser origins: ${corsOrigins.join(", ") || "none"}; enclave token: ${apiToken ? "set" : "not set"}; ` +
            `signal posts per address per minute: ${ratePerMinute}; reads: ${readRatePerMinute}; share pages: ${shareRatePerMinute}; ` +
            `sign-ins: ${sessionRatePerMinute}`,
        );
        console.log(`share pages: ${publicOrigin}/l/<address> send people to ${webOrigin}/leaders/<address>`);
        console.log(
          channels.length > 0
            ? `swaps from ${channels.length} channel accounts, at most ${maxInFlight} in flight: ${channels.join(", ")}`
            : "swaps from the relayer account, one at a time",
        );
        console.log(`approved leaders: ${leaders.approved().length}; admin ${admin}`);
      });
    });
}

main();
