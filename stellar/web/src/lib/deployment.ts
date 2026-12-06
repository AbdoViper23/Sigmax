/**
 * The live deployment this app talks to, and the one `Chain` instance every read and write goes
 * through. Contract addresses come from `stellar/deployments/testnet.json`; nothing is hard-coded.
 */

import { Chain, parseDeployment, symbolOf, type AssetConfig } from "@sigmax/stellar-client";

import deploymentJson from "../../../deployments/testnet.json";

export const deployment = parseDeployment(deploymentJson);
export const chain = new Chain(deployment);

/** True on Testnet; the UI says so wherever it matters (footer, status pill, wallet warnings). */
export const IS_TESTNET = deployment.network === "testnet";

/** Base URL of the Sigmax relay (`VITE_RELAY_URL`), without a trailing slash. */
export const RELAY_URL: string = (import.meta.env.VITE_RELAY_URL ?? "http://127.0.0.1:8788").replace(/\/$/, "");

const EXPLORER = `https://stellar.expert/explorer/${IS_TESTNET ? "testnet" : "public"}`;

export type ExplorerKind = "account" | "contract" | "tx";

/** Stellar Expert page of an account (G...), a contract (C...) or a transaction hash. */
export function explorerUrl(kind: ExplorerKind, id: string): string {
  return `${EXPLORER}/${kind}/${id}`;
}

/** Explorer kind of an address: contracts start with C, accounts with G. */
export const addressKind = (address: string): "account" | "contract" => (address.startsWith("C") ? "contract" : "account");

/** The pool every vault trades on in Tranche 1 (one Aquarius XLM/USDC pool). */
export const primaryVenue = deployment.venues[0]!;

/** Ticker of a token contract, for example "USDC"; a short address when the token is not listed. */
export function symbolFor(token: string): string {
  return symbolOf(deployment, token) ?? `${token.slice(0, 4)}…${token.slice(-4)}`;
}

/** Every asset of the deployment, in the shape a vault policy lists them. */
export function deploymentAssets(): AssetConfig[] {
  return Object.entries(deployment.assets).map(([symbol, a]) => ({ token: a.token, symbol, decimals: a.decimals }));
}
