/**
 * The live deployment this app talks to, and the one `Chain` instance every read and write goes
 * through. Contract addresses come from `stellar/deployments/testnet.json`; nothing is hard-coded.
 */

import { Chain, parseDeployment, symbolOf, type AssetConfig } from "@sigmax/stellar-client";

import deploymentJson from "../../../deployments/testnet.json";

import { createDemoChain } from "./demo/chain";
import { demoData } from "./demo/data";
import { DEMO } from "./demo/flag";

// The demo build (`VITE_DEMO=1`) swaps in an invented deployment and a chain that answers from it.
export const deployment = DEMO ? demoData().deployment : parseDeployment(deploymentJson);
export const chain = DEMO ? createDemoChain(demoData()) : new Chain(deployment);

/** True on Testnet; the UI says so wherever it matters (footer, status pill, wallet warnings). */
export const IS_TESTNET = deployment.network === "testnet";

/** Base URL of the Sigmax relay (`VITE_RELAY_URL`), without a trailing slash. */
export const RELAY_URL: string = (import.meta.env.VITE_RELAY_URL ?? "http://127.0.0.1:8788").replace(/\/$/, "");

/**
 * The origin of a leader's share link, `<origin>/l/<address>`: `value` when it is set and not
 * empty, else `fallback`, without a trailing slash. An empty value never yields a relative link.
 */
export function resolveShareOrigin(value: string | undefined, fallback: string): string {
  return (value?.trim() || fallback).replace(/\/+$/, "");
}

/**
 * Where share links point (`VITE_SHARE_ORIGIN`, default the relay): the relay serves `/l/<address>`,
 * a page with the leader's own link preview that sends people on to `/leaders/<address>` here. Set
 * it when a proxy serves `/l/*` under another origin, for example the app's own domain.
 */
export const SHARE_ORIGIN: string = DEMO ? window.location.origin : resolveShareOrigin(import.meta.env.VITE_SHARE_ORIGIN, RELAY_URL);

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
