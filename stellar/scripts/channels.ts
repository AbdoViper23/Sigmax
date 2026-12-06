/**
 * Channel accounts for the relayer (Testnet only).
 *
 *   pnpm channels setup <n>
 *       Make sure n channel accounts exist and are funded by friendbot. Safe to re-run: a key is
 *       stored before its account is funded, so a run that stops halfway is picked up where it
 *       stopped, and accounts already funded are left alone. Asking for fewer than the file holds
 *       removes none.
 *
 *   pnpm --silent channels env
 *       Print `RELAYER_CHANNEL_SECRETS=S...,S...` for the agent, listing every funded channel. This
 *       is the only line written to stdout, so the operator can pipe or source it; every other
 *       message goes to stderr. `--silent` keeps pnpm's own banner off stdout.
 *
 * Secrets live in ~/.sigmax-loadtest/channels.json (directory mode 700, file mode 600), outside the
 * repo, and are never printed by `setup`.
 *
 *   SIGMAX_LOADTEST_DIR  state directory (default ~/.sigmax-loadtest)
 */

import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { Chain, TESTNET_PASSPHRASE, withRetry } from "@sigmax/stellar-client";
import { Keypair } from "@stellar/stellar-sdk";

import { fundWithFriendbot, loadDeployment } from "./lib.js";

const DIR = process.env.SIGMAX_LOADTEST_DIR ?? join(homedir(), ".sigmax-loadtest");
const PATH = join(DIR, "channels.json");
/** The enclave runs at most 64 workers, and the agent needs `ENCLAVE_WORKERS` of at least one per channel. */
const MAX_CHANNELS = 64;

interface Channel {
  publicKey: string;
  /** Throwaway Testnet secret. Never printed by `setup`. */
  secret: string;
  funded: boolean;
}

interface Channels {
  version: 1;
  networkPassphrase: string;
  channels: Channel[];
}

function load(): Channels | null {
  if (!existsSync(PATH)) return null;
  chmodSync(PATH, 0o600);
  const file = JSON.parse(readFileSync(PATH, "utf-8")) as Channels;
  if (file.networkPassphrase !== TESTNET_PASSPHRASE) throw new Error(`${PATH} is not for Testnet`);
  return file;
}

/** Write the file atomically (temp file, then rename), mode 600, in a directory of mode 700. */
function save(file: Channels): void {
  mkdirSync(DIR, { recursive: true, mode: 0o700 });
  chmodSync(DIR, 0o700);
  const tmp = `${PATH}.tmp`;
  writeFileSync(tmp, JSON.stringify(file, null, 2) + "\n", { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, PATH);
}

async function setup(count: number): Promise<void> {
  const deployment = loadDeployment();
  if (deployment.networkPassphrase !== TESTNET_PASSPHRASE) throw new Error("channel setup uses friendbot: Testnet only");
  const chain = new Chain(deployment);
  const file = load() ?? { version: 1, networkPassphrase: TESTNET_PASSPHRASE, channels: [] };

  while (file.channels.length < count) {
    const kp = Keypair.random();
    file.channels.push({ publicKey: kp.publicKey(), secret: kp.secret(), funded: false });
  }
  save(file);

  for (const [i, channel] of file.channels.entries()) {
    if (!channel.funded) {
      await fundWithFriendbot(channel.publicKey);
      await withRetry(() => chain.server.getAccount(channel.publicKey), 4, 2_000);
      channel.funded = true;
      save(file);
    }
    console.error(`channel ${i + 1}: ${channel.publicKey} (funded)`);
  }
  console.error(`${file.channels.length} channels in ${PATH}; run the agent with \`pnpm --silent channels env\`'s line`);
}

function env(): void {
  const funded = (load()?.channels ?? []).filter((c) => c.funded);
  if (funded.length === 0) throw new Error(`no funded channels in ${PATH}; run \`pnpm channels setup <n>\` first`);
  console.error(`${funded.length} channels: ${funded.map((c) => c.publicKey).join(", ")}`);
  process.stdout.write(`RELAYER_CHANNEL_SECRETS=${funded.map((c) => c.secret).join(",")}\n`);
}

async function main(): Promise<void> {
  const [cmd, arg] = process.argv.slice(2);
  if (cmd === "setup") {
    const n = Number(arg);
    if (!Number.isInteger(n) || n < 1 || n > MAX_CHANNELS) throw new Error(`usage: pnpm channels setup <n>, n from 1 to ${MAX_CHANNELS}`);
    return setup(n);
  }
  if (cmd === "env") return env();
  throw new Error("usage: pnpm channels setup <n> | pnpm --silent channels env");
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
});
