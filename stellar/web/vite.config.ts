import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv, type Plugin } from "vite";

const DEFAULT_RELAY_URL = "http://127.0.0.1:8788";

/** Origin of a URL, for a CSP source list. */
const origin = (url: string) => new URL(url).origin;

/**
 * Content-Security-Policy for the production build, as a meta tag at the top of `<head>`.
 *
 * Build only: in dev, Vite and the React plugin inject inline scripts (the Fast Refresh preamble)
 * and inline styles, and HMR talks over `ws:`, none of which a strict policy allows. The build
 * emits only external scripts and stylesheets, so it needs no `unsafe-*` source.
 *
 * `connect-src` lists the Soroban RPC of the deployment file and the relay (`VITE_RELAY_URL`).
 * The wallet extension talks to the page by `postMessage`, and Stellar Expert is only linked, so
 * neither needs a source. `frame-ancestors` cannot be set from a meta tag; send it as a header
 * from whatever hosts the build.
 */
function contentSecurityPolicy(relayUrl: string | undefined): Plugin {
  const deployment = JSON.parse(
    readFileSync(fileURLToPath(new URL("../deployments/testnet.json", import.meta.url)), "utf-8"),
  ) as { rpcUrl: string };
  // The relay's default address answers on both loopback names.
  const relay = relayUrl ? [origin(relayUrl)] : [origin(DEFAULT_RELAY_URL), "http://localhost:8788"];
  const policy = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data:",
    "font-src 'self'",
    `connect-src 'self' ${origin(deployment.rpcUrl)} ${relay.join(" ")}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join("; ");
  return {
    name: "sigmax-csp",
    apply: "build",
    // Right after the charset, so it comes before every script and stylesheet it governs.
    transformIndexHtml(html) {
      const charset = /<meta charset="UTF-8" \/>/i;
      if (!charset.test(html)) throw new Error("index.html has no charset meta to place the CSP after");
      return html.replace(charset, (m) => `${m}\n    <meta http-equiv="Content-Security-Policy" content="${policy}" />`);
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "VITE_");
  return {
    plugins: [react(), contentSecurityPolicy(env.VITE_RELAY_URL || undefined)],
    // stellar-sdk expects Node's `global`; the Buffer polyfill is installed in src/main.tsx.
    define: { global: "globalThis" },
    server: { port: 5174 },
  };
});
