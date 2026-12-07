/**
 * Headless end-to-end check of the web app (`pnpm e2e:web`). Runs each journey in ./e2e/journeys,
 * saves a screenshot per step, and exits non-zero on any console error, uncaught exception,
 * serious or critical axe violation, wrong title, failed assertion, or sideways scroll at 390 px.
 *
 *   pnpm --filter @sigmax/stellar-web dev --port 5180   (development build: the wallet bridge works there only)
 *   pnpm e2e:web
 *
 *   WEB_URL             app to test (default http://localhost:5180)
 *   E2E_OUT             screenshot folder (default ~/.sigmax-loadtest/e2e/latest)
 *   E2E_WALLET_SECRET   S... secret of the test wallet (Testnet only). Never printed and never sent
 *                       to the page. Without it a random, unfunded account is used: enough for
 *                       rendering, not for journeys that sign.
 *   E2E_JOURNEYS        comma-separated journey names (default: every journey not marked opt-in;
 *                       `csp` is opt-in and needs `vite preview` of a production build;
 *                       `leader` is opt-in: it commits signals and needs a funded leader secret;
 *                       `exit` is opt-in: live Testnet, it reads the leader and follower2 secrets
 *                       from ~/.sigmax-loadtest/e2e-wallets.json itself, see journeys/exit.ts)
 *   CHROMIUM_PATH       browser binary (default: Playwright's cached headless shell)
 *
 * The routes journey also follows a leader's share link to the relay's `/l/<address>` page: run it
 * against a relay that serves `/l/` and whose `WEB_ORIGIN` is `WEB_URL`, and point the app at that
 * relay (`VITE_RELAY_URL`, or `VITE_SHARE_ORIGIN`).
 *
 * To add a journey: write a `Journey` in ./e2e/journeys/<name>.ts and list it in JOURNEYS below.
 */

import { homedir } from "node:os";
import { join } from "node:path";

import { Keypair } from "@stellar/stellar-sdk";

import { Harness, launch, type Journey } from "./e2e/harness.js";
import { cspJourney } from "./e2e/journeys/csp.js";
import { exitJourney } from "./e2e/journeys/exit.js";
import { leaderJourney } from "./e2e/journeys/leader.js";
import { followJourney } from "./e2e/journeys/follow.js";
import { portfolioJourney } from "./e2e/journeys/portfolio.js";
import { routesJourney } from "./e2e/journeys/routes.js";

const JOURNEYS: Journey[] = [routesJourney, cspJourney, followJourney, portfolioJourney, leaderJourney, exitJourney];

async function main() {
  const baseUrl = (process.env.WEB_URL ?? "http://localhost:5180").replace(/\/$/, "");
  const outDir = process.env.E2E_OUT ?? join(homedir(), ".sigmax-loadtest", "e2e", "latest");
  const secret = process.env.E2E_WALLET_SECRET;
  const wallet = secret ? Keypair.fromSecret(secret) : Keypair.random();
  const wanted = process.env.E2E_JOURNEYS?.split(",").map((s) => s.trim()).filter(Boolean);
  const journeys = wanted ? JOURNEYS.filter((j) => wanted.includes(j.name)) : JOURNEYS.filter((j) => !j.optIn);
  if (wanted && journeys.length !== wanted.length) throw new Error(`unknown journey in E2E_JOURNEYS; known: ${JOURNEYS.map((j) => j.name).join(", ")}`);

  console.log(`app ${baseUrl}; screenshots ${outDir}`);
  console.log(`test wallet ${wallet.publicKey()} (${secret ? "from E2E_WALLET_SECRET" : "random, unfunded"})`);

  const browser = await launch();
  const h = new Harness(browser, baseUrl, outDir, wallet);
  try {
    for (const j of journeys) {
      const before = h.issues.length;
      const t0 = Date.now();
      console.log(`\njourney ${j.name}: ${j.description}`);
      try {
        await j.run(h);
      } catch (e) {
        h.fail(j.name, `journey stopped: ${e instanceof Error ? e.message : String(e)}`);
      }
      console.log(`  ${h.issues.length - before} issue(s) in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    }
  } finally {
    await browser.close();
  }

  if (h.issues.length) {
    console.log(`\n${h.issues.length} issue(s):`);
    for (const i of h.issues) console.log(`  [${i.kind}] ${i.where}: ${i.detail}`);
    process.exit(1);
  }
  console.log("\nno issues");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
