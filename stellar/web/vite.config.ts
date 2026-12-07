import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv, type Plugin } from "vite";

const DEFAULT_RELAY_URL = "http://127.0.0.1:8788";

/** WalletConnect's relay and Verify API (`@walletconnect/core` 2.23 defaults), allowed only with a project ID. */
const WALLETCONNECT_CONNECT = [
  "wss://relay.walletconnect.org",
  "https://verify.walletconnect.org",
  "https://verify.walletconnect.com",
];
const WALLETCONNECT_FRAME = ["https://verify.walletconnect.org", "https://verify.walletconnect.com"];

/** Origin of a URL, for a CSP source list. */
const origin = (url: string) => new URL(url).origin;

/**
 * Content-Security-Policy for the production build, as a meta tag at the top of `<head>`.
 *
 * Build only: in dev, Vite and the React plugin inject inline scripts (the Fast Refresh preamble)
 * and inline styles, and HMR talks over `ws:`, none of which a strict policy allows. The build
 * emits only external scripts and stylesheets, so scripts need no `unsafe-*` source.
 *
 * `connect-src` lists the Soroban RPC of the deployment file and the relay (`VITE_RELAY_URL`), and
 * on Testnet Friendbot (the "Get test funds" card);
 * `img-src` adds the share origin (`VITE_SHARE_ORIGIN`, default the relay) for the studio's preview
 * of a leader's link card.
 * Wallets: the browser extensions (Varial, LOBSTR, Hana, xBull's) talk to the page by
 * `postMessage`; Albedo and the xBull web wallet open their own window (`window.open`, which CSP
 * does not govern) and answer by `postMessage`. None needs a source. Wallet icons are self-hosted
 * (`public/wallets`). WalletConnect, only when `VITE_WALLETCONNECT_PROJECT_ID` is set, adds its relay
 * (`wss://relay.walletconnect.org`) and Verify (`https://verify.walletconnect.org`,
 * `.com`) to `connect-src`, and Verify's attestation page to `frame-src` (the dapp registers the
 * pairing there so phone wallets can show the site as verified). Its telemetry is off. Stellar
 * Expert is only linked. Fonts are self-hosted (`public/fonts`). `frame-ancestors` cannot be set
 * from a meta tag; send it as a header from whatever hosts the build.
 *
 * Styles: `style-src 'self'` with no exception. The UI library is Base UI (shadcn's Base UI base),
 * rendered under `<CSPProvider disableStyleElements>` (src/main.tsx), so it never injects a
 * `<style>` element; its scroll lock and positioning write through the CSSOM (`element.style`),
 * which CSP does not govern, and so do React's `style` props. Libraries that inject `<style>`
 * (Radix modal layers through react-remove-scroll, sonner, vaul, shadcn's chart `ChartStyle`) are
 * not used for that reason; `pnpm e2e:web` and a preview check catch a regression.
 */
function contentSecurityPolicy(relayUrl: string | undefined, shareOrigin: string | undefined, walletConnect: boolean): Plugin {
  const deployment = JSON.parse(
    readFileSync(fileURLToPath(new URL("../deployments/testnet.json", import.meta.url)), "utf-8"),
  ) as { rpcUrl: string; network: string };
  // The relay's default address answers on both loopback names.
  const relay = relayUrl ? [origin(relayUrl)] : [origin(DEFAULT_RELAY_URL), "http://localhost:8788"];
  // The studio shows the leader's link preview image, served at the share origin (default: the relay).
  const share = shareOrigin ? [origin(shareOrigin)] : relay;
  // Testnet only: the "Get test funds" card calls Friendbot to create a new account.
  const friendbot = deployment.network === "testnet" ? " https://friendbot.stellar.org" : "";
  const wc = walletConnect ? WALLETCONNECT_CONNECT.map((o) => ` ${o}`).join("") : "";
  const policy = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    `img-src 'self' data: ${[...new Set(share)].join(" ")}`,
    "font-src 'self'",
    `connect-src 'self' ${origin(deployment.rpcUrl)} ${relay.join(" ")}${friendbot}${wc}`,
    ...(walletConnect ? [`frame-src ${WALLETCONNECT_FRAME.join(" ")}`] : []),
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
    plugins: [
      // File-based routes in src/routes; writes src/routeTree.gen.ts (committed, so tsc works on a clean checkout).
      tanstackRouter({ target: "react", autoCodeSplitting: true, quoteStyle: "double", semicolons: true }),
      react(),
      tailwindcss(),
      contentSecurityPolicy(env.VITE_RELAY_URL || undefined, env.VITE_SHARE_ORIGIN?.trim() || undefined, !!env.VITE_WALLETCONNECT_PROJECT_ID?.trim()),
    ],
    resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
    // stellar-sdk expects Node's `global`; the Buffer polyfill is installed in src/polyfills.ts.
    define: { global: "globalThis" },
    server: { port: 5174 },
    build: {
      // stellar-sdk alone is ~1 MB minified; it is needed on first paint (live network reads).
      chunkSizeWarningLimit: 1600,
    },
  };
});
