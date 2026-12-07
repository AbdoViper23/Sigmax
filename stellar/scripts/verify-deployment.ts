/**
 * Read-only check of a live deployment against its deployment file. Run it after every deploy or
 * upgrade, and in CI for release branches.
 *
 *   cd stellar && npx tsx scripts/verify-deployment.ts
 *
 * Checks: each contract's on-chain Wasm hash, admin and timelock, the factory's vault Wasm and
 * config, the registered enclave keys, the code of every vault in the factory index, the venue's
 * token order and fee, oracle freshness, and how far the pool sits from the oracle.
 *
 * Also lists every pending governance proposal (admin, upgrade, enclave keys, factory defaults).
 * A pending proposal is not a mismatch, but it is printed prominently: once its timelock passes it
 * can be applied, so check that each one is expected.
 */
import { Chain, vaultConfigFromScVal } from "@sigmax/stellar-client";
import { scValToNative } from "@stellar/stellar-sdk";

import { loadDeployment } from "./lib.js";

const d = loadDeployment();
const chain = new Chain(d);
let problems = 0;
let pending = 0;
const flag = (ok: boolean, good: string, bad: string) => {
  if (!ok) problems++;
  return ok ? good : `MISMATCH: ${bad}`;
};

const ledger = await chain.latestLedger();
console.log(`${d.network} ledger ${ledger.sequence}`);

/** Print a pending proposal, with when it can be applied relative to the latest ledger. */
const announce = (what: string, detail: string, effectiveAt: bigint) => {
  pending++;
  const wait = Number(effectiveAt) - ledger.closeTime;
  const when = wait > 0 ? `can be applied in ${wait} s` : "can be applied now";
  console.log(`  >>> PENDING ${what}: ${detail}; ${when} (effective_at ${effectiveAt})`);
};

for (const name of ["signalRegistry", "enclaveRegistry", "vaultFactory"] as const) {
  const id = d.contracts[name];
  const [hash, admin, timelock, pendingAdmin, pendingUpgrade] = await Promise.all([
    chain.wasmHash(id),
    chain.admin(id),
    chain.timelockSecs(id),
    chain.pendingAdmin(id),
    chain.pendingUpgrade(id),
  ]);
  const wasm = flag(hash === d.wasm?.[name], "matches the deployment file", `file says ${d.wasm?.[name]}`);
  const lock =
    d.timelockSecs === undefined
      ? "not in the deployment file"
      : flag(timelock === BigInt(d.timelockSecs), "matches the deployment file", `file says ${d.timelockSecs}`);
  console.log(`${name}: wasm ${hash?.slice(0, 12) ?? "none"}… ${wasm}; admin ${admin}${admin === d.admin ? " (the deployer key)" : ""}`);
  console.log(`  timelock_secs ${timelock}: ${lock}`);
  if (pendingAdmin) announce("admin handover", `to ${pendingAdmin.admin}`, pendingAdmin.effectiveAt);
  if (pendingUpgrade) announce("upgrade", `to wasm ${pendingUpgrade.wasmHash}`, pendingUpgrade.effectiveAt);
}

const factory = d.contracts.vaultFactory;
const vaultWasm = Buffer.from(scValToNative(await chain.read(factory, "vault_wasm")) as Uint8Array).toString("hex");
console.log(`factory.vault_wasm: ${vaultWasm.slice(0, 12)}… ${flag(vaultWasm === d.wasm?.vault, "matches the deployment file", `file says ${d.wasm?.vault}`)}`);
const cfg = vaultConfigFromScVal(await chain.read(factory, "config"));
const cfgOk = cfg.enclaveRegistry === d.contracts.enclaveRegistry && cfg.signalRegistry === d.contracts.signalRegistry && cfg.oracle === d.oracle;
console.log(`factory.config: ${flag(cfgOk, "registries and oracle match the deployment file", JSON.stringify(cfg))}`);
const defaults = await chain.pendingDefaults();
if (defaults) announce("factory defaults", `vault wasm ${defaults.vaultWasm}, config ${JSON.stringify(defaults.config)}`, defaults.effectiveAt);

const signing = await chain.enclaveSigningKey();
const encryption = await chain.enclaveEncryptionKey();
console.log(`enclaveRegistry.signing_key: ${signing ? Buffer.from(signing).toString("hex") : "none registered"}`);
console.log(`enclaveRegistry.encryption_key: ${encryption ? `${Buffer.from(encryption).toString("hex").slice(0, 20)}…` : "none registered"}`);
const keys = await chain.pendingKeys();
if (keys) announce("enclave keys", `signing ${keys.signingKey}, encryption ${keys.encryptionKey.slice(0, 20)}…`, keys.effectiveAt);

const vaults = await chain.vaults();
let foreign = 0;
for (const v of vaults) if ((await chain.wasmHash(v)) !== d.wasm?.vault) foreign++;
console.log(`factory index: ${vaults.length} vault(s), ${foreign} running code other than deployments.wasm.vault`);

const venue = d.venues[0]!;
const pool = await chain.poolState(venue.pool);
console.log(`venue ${venue.pool.slice(0, 8)}…: ${flag(JSON.stringify(pool.tokens) === JSON.stringify(venue.tokens) && pool.feeBps === venue.feeBps, "token order and fee match the deployment file", `on-chain ${JSON.stringify(pool.tokens)} fee ${pool.feeBps}`)}`);

const symbols = Object.keys(d.assets);
const oracle = await chain.oracleState(symbols);
for (const s of symbols) {
  const p = oracle.prices[s];
  console.log(`oracle ${s}: ${p ? `${Number(p.price) / 10 ** oracle.decimals} USD, ${ledger.closeTime - Number(p.timestamp)} s old` : "no price"}`);
}
const [r0, r1] = pool.reserves as [bigint, bigint];
const [s0, s1] = pool.tokens.map((t) => symbols.find((s) => d.assets[s]!.token === t)) as [string, string];
if (oracle.prices[s0] && oracle.prices[s1]) {
  const poolPrice = Number(r0) / Number(r1);
  const oraclePrice = Number(oracle.prices[s1]!.price) / Number(oracle.prices[s0]!.price);
  console.log(`pool price ${poolPrice.toFixed(6)} ${s0}/${s1}, oracle ${oraclePrice.toFixed(6)}: ${(((poolPrice - oraclePrice) / oraclePrice) * 100).toFixed(2)}% apart (informational; run align-pool before a demo)`);
}

if (pending) console.log(`>>> ${pending} governance proposal(s) pending: check each one above is expected`);
console.log(problems ? `${problems} mismatch(es)` : "deployment matches its file");
process.exit(problems ? 1 : 0);
