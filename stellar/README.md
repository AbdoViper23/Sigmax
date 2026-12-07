# Sigmax on Stellar: Tranche 1 MVP (Testnet)

A leader's trade signal is sealed in their browser to an enclave key. Only its hash goes on-chain. The
enclave sizes each follower's trade, and every swap runs from the follower's own Soroban vault, which
re-checks the enclave's signature, the follower's limits and the Reflector price on-chain before an
Aquarius pool settles the trade.

**Status:** running on Stellar Testnet. The enclave runs in **software mode** (no hardware attestation
until Tranche 2), registry admin keys are single Testnet keys, and nothing is audited. Testnet only.
Design: [ARCHITECTURE.md](../docs/stellar/ARCHITECTURE.md) · build decisions:
[decisions.md](../docs/stellar/decisions.md).

## What is built

707 automated tests: 106 contract, 117 enclave, 22 client, 271 agent, 191 web, plus a live Testnet read test (`cargo test -- --ignored live_`) and headless browser journeys (`pnpm e2e:web`).

| Part | Path | What it does | Tests |
| --- | --- | --- | --- |
| Vault | `contracts/vault` | Soroban custom account. `__check_auth` accepts one enclave-signed swap that fits the owner's policy: allowlisted pool and assets, oracle bound on `min_amount_out`, one trade per signal, and for entries the share-of-balance and USD caps and the rolling 24 h count and volume. A swap back into the owner's funding asset is an exit and is never capped, so a follower can always leave a position. Owner deposits, withdraws, pauses, changes limits and hands the vault to a new owner in two steps | 49 |
| Signal Registry | `contracts/signal-registry` | Leaders commit a hash bound to their own address, plus the hash of the sealed ciphertext, before any trade. Entry and close are both opaque commitments | 18 |
| Enclave Registry | `contracts/enclave-registry` | The enclave signing key vaults trust and the key leaders seal to. A new key takes effect only after a timelock; revoking is immediate and stops every vault at once | 18 |
| Vault factory | `contracts/vault-factory` | Deploys vaults from a fixed Wasm hash and keeps an on-chain index of them. Admin, upgrades and the code new vaults use change only after a timelock | 18 |
| Enclave | `enclave` (Rust) | Decrypts sealed signals, checks them against their commitments, sizes each vault's trade, builds and signs the Soroban authorization. Reads all chain state from Stellar RPC itself, needs an API token, signs only for official vaults and pinned pools, refuses pools far from the oracle, plans one fair budget per signal. Never returns or logs the signal | 117 |
| Client | `client` (TS) | Signal sealing, contract encoding, RPC reads, swap authorization, vault verification | 22 |
| Agent | `agent` (TS) | Relay (holds ciphertext) and relayer (asks the enclave per vault, checks the payload, submits, pays fees, retries failed vaults, serves vaults in random order, optionally from parallel channel accounts). Also a read-only index of leaders, signals, vaults, copied trades and positions (open and finished trades), per-leader share pages, the SEP-1 domain check, wallet-signed sessions (SEP-53), each leader's encrypted notebook, and verified owner exits | 271 |
| Web app | `web` (React) | Leaders directory and profiles with finished trades, follow flow, portfolio and vault controls with private open trades and Exit now, leader studio (seal and publish, private open trades with Close now, encrypted signal notes), network transparency page. See [Web app](#web-app) | 191, plus e2e journeys |
| Scripts | `scripts` | Deploy, register the enclave, verify the deployment, align the Testnet pool, end-to-end demo, 50-vault load test, channel accounts, web smoke and e2e journeys | |

Cross-checks that matter:

- `enclave/tests/vault_interop.rs` runs the enclave's own code against the real vault contract. The
  enclave decrypts, sizes and signs, and the host runs the vault's `__check_auth` on the result.
- The Rust enclave and the TypeScript relayer must compute the same Soroban authorization payload. Shared
  known-answer vectors pin both (`enclave/src/auth.rs`, `client/test/client.test.ts`).
- Both decrypt a real go-ethereum ECIES vector.
- `vault-factory` tests swap through a factory-deployed **Wasm** vault under mainnet resource limits.
  Measured: about 2.3M instructions.

## Testnet deployment

| Contract | Address |
| --- | --- |
| Signal Registry | [`CB6QQMGGQB775GZVLW3SPGNXNXRLSQXRE36EICLMFGFAORW2JVFLWG6C`](https://stellar.expert/explorer/testnet/contract/CB6QQMGGQB775GZVLW3SPGNXNXRLSQXRE36EICLMFGFAORW2JVFLWG6C) |
| Enclave Registry | [`CA7LKZFSGYVV3VFL4S7N6FMQPRMLOIVJXNJ6QS77HKTNC3ZM7LGEKMZV`](https://stellar.expert/explorer/testnet/contract/CA7LKZFSGYVV3VFL4S7N6FMQPRMLOIVJXNJ6QS77HKTNC3ZM7LGEKMZV) |
| Vault factory | [`CCKUVEBZVESWSLUD2DSOOLS5FGBASH6IJLWTV3LUFZLHYFLKSNBQZ7OY`](https://stellar.expert/explorer/testnet/contract/CCKUVEBZVESWSLUD2DSOOLS5FGBASH6IJLWTV3LUFZLHYFLKSNBQZ7OY) |
| Oracle: Reflector, CEX/DEX feed | `CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63` |
| Venue: Aquarius XLM/USDC pool, 1% fee | `CDVB6O3WX24AAZ77SQRN52ABU4ECB66N36FG5BFVPTV54DPG3V6MOTOD` |
| USD: Circle Testnet USDC (SAC) | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` |

All addresses and Wasm hashes are in [`deployments/testnet.json`](deployments/testnet.json).

## Verified on Testnet (2026-12-06)

`pnpm demo` against the deployment above, with nothing mocked. The enclave read every value it sized and
priced the trades from on Stellar RPC itself; the relay sent it only the commitment, the vault and a nonce.
Vault [`CA4LEW3SHJZSPGP2PINMNHJEWGICXNOJPDOH5ZGJVSIRTLQPHIQT4E72`](https://stellar.expert/explorer/testnet/contract/CA4LEW3SHJZSPGP2PINMNHJEWGICXNOJPDOH5ZGJVSIRTLQPHIQT4E72), whose policy caps each entry at 50% of the
balance and $50:

| Step | Transaction |
| --- | --- |
| Follower vault created through the factory | [`31cf11b0…`](https://stellar.expert/explorer/testnet/tx/31cf11b033c70b7231e6bc180b3c10533e930c01f5f0d03d4da1a94424a7485b) |
| 300 USDC deposited | [`d4e5d502…`](https://stellar.expert/explorer/testnet/tx/d4e5d502f8c8d342b0faddb73c7928462fb139d4a2e5808e07b087278c24f9c4) |
| Leader commits a sealed entry signal (only hashes are on-chain) | [`5de1a7f6…`](https://stellar.expert/explorer/testnet/tx/5de1a7f64382de5c1fa3cf8c836351386cf9217a00292c45e69e8b194b73e73e) |
| Enclave-authorized entry, capped at $50: 49.97 USDC → 410.64 XLM | [`e3d1cc45…`](https://stellar.expert/explorer/testnet/tx/e3d1cc455bd0800c894e76afe537421f9917e6823a684d07566d894274c88023) |
| Leader commits a sealed close signal | [`97d1e383…`](https://stellar.expert/explorer/testnet/tx/97d1e383a6e584a0f80f41d580d449440e6f9a1871883639b9130bdafef6ecdc) |
| Enclave-authorized exit: the whole 410.64 XLM back to USDC, past the 50% entry cap | [`3e1cadb4…`](https://stellar.expert/explorer/testnet/tx/3e1cadb4c3cd659d8de60ac7851deb957b1d094c6b64a1f180fc77c1c62f6f09) |
| Owner proposes a new owner | [`f4fe13be…`](https://stellar.expert/explorer/testnet/tx/f4fe13be17509cdd10b4cda43729a234980577569e9702d0e0b2fede6e4af195) |
| New owner accepts | [`055a197f…`](https://stellar.expert/explorer/testnet/tx/055a197f9e7f09cd56a3f0e542e12a39bf10f7c39e8ce7fbbb2d4f7f03692353) |
| New owner withdraws 1 USDC | [`7891b117…`](https://stellar.expert/explorer/testnet/tx/7891b11768c06b55767d337c572b7e92630bf65be11e5e9551419c524fdbe926) |

The round trip cost about $1 (two 1% pool fees), and the vault ended with 298.01 USDC after the withdrawal.
The enclave key was registered through the registry's 60-second timelock: proposed, then applied.

Load test: [one signal, 50 vaults](../docs/stellar/load-test/README.md). One signal filled all 50 vaults,
with 5 channel accounts in 10 ledgers.

## Run it

Prerequisites: Rust 1.100 with `wasm32v1-none` (pinned by `rust-toolchain.toml`), stellar-cli 30 or
later, Node 22 or later, pnpm 11.

```bash
# Contracts: build first (soroban-sdk 29 needs stellar-cli to build), then test
cd stellar/contracts && stellar contract build && cargo test

# Enclave
cd stellar/enclave && cargo test && cargo build --release

# Deploy your own copy (optional: the deployment above is live)
cd stellar && ./scripts/deploy-testnet.sh && ./scripts/register-enclave.sh

# Services (separate terminals). The enclave and the agent share one API token.
export ENCLAVE_API_TOKEN=$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')
cd stellar/enclave && ENCLAVE_KEY_FILE=$PWD/.enclave/keys.json \
  ENCLAVE_DEPLOYMENT=$PWD/../deployments/testnet.json \
  ENCLAVE_MAX_POOL_DEVIATION_BPS=300 ./target/release/sigmax-enclave
cd stellar && pnpm install
stellar keys generate sigmax-relayer --network testnet --fund
RELAYER_SECRET=$(stellar keys show sigmax-relayer) pnpm agent

# Testnet pools drift from the oracle: align the demo pool, then run the whole flow
pnpm align-pool --execute
pnpm demo

# Check the live contracts against the deployment file (read-only)
pnpm verify-deployment

# 50-vault load test (Testnet): create the fleet once, then run signals against it
pnpm load-test setup --vaults 50
pnpm load-test run --label mine

# Web app on http://localhost:5174 (needs Varial, formerly Freighter, on Testnet)
pnpm --filter @sigmax/stellar-web dev
pnpm smoke:web   # headless check against live Testnet
```

See [Web app](#web-app) for the pages, the relay's read API and share links, and the e2e journeys.

Service settings that matter:

| Variable | Service | Meaning |
| --- | --- | --- |
| `ENCLAVE_API_TOKEN` | enclave, agent | Shared secret, at least 32 characters. The enclave refuses `POST /signals` and `POST /authorize` without it, and refuses to listen on a non-loopback address when it is unset. |
| `ENCLAVE_DEPLOYMENT` | enclave | Deployment file the enclave pins. It sizes trades only for the assets and constant-product pools listed there, and signs only for vaults running its vault Wasm. Required to serve. |
| `ENCLAVE_RPC_URL` | enclave | Stellar RPC the enclave reads all chain state from (default: the deployment file's `rpcUrl`). HTTPS only, except loopback. |
| `ENCLAVE_MAX_POOL_DEVIATION_BPS` | enclave | Furthest a pool's price may be from Reflector before the enclave refuses it, whatever band a vault allows. Default 100; Testnet pools drift, so the demo uses 300. |
| `CORS_ORIGIN` | agent | Comma-separated browser origins allowed to call the relay. Default: the web dev server only. |
| `AGENT_RATE_LIMIT_PER_MIN` | agent | `POST /signals` requests per address per minute (default 30). |
| `ENCLAVE_FANOUT_MARGIN_BPS` | enclave | Safety margin inside the tightest follower band when one signal's budget is planned (default 50). |
| `ENCLAVE_WORKERS` | enclave | Request threads (default 4). Set it to at least the relay's channel count plus one. |
| `RELAYER_CHANNEL_SECRETS` | agent | Comma-separated secrets of funded channel accounts. When set, swaps are submitted from them in parallel instead of one at a time from the relayer account. `pnpm channels setup <n>` creates them on Testnet. |
| `RELAYER_MAX_IN_FLIGHT` | agent | Most swaps in flight at once with channels (default: the channel count). |
| `SIGMAX_DATA_DIR` | agent | Directory of the indexer's data file, which keeps event history past the RPC's ~7-day window (default `agent/.data`, git-ignored). |
| `WEB_ORIGIN` | agent | Origin of the web app that share pages send people to (default `http://localhost:5174`). |
| `PUBLIC_ORIGIN` | agent | Origin the relay is reached at from the internet, for the share pages' absolute `og:url` and `og:image` (default `http://localhost:<AGENT_PORT>`). |
| `AGENT_SHARE_RATE_LIMIT_PER_MIN` | agent | `/l/` requests per address per minute, counted apart from reads (default 120). |
| `AGENT_SESSION_RATE_LIMIT_PER_MIN` | agent | Session challenge and sign-in requests per address per minute (default 20). |
| `AGENT_EXIT_RATE_LIMIT_PER_MIN` | agent | `POST /vaults/:vault/exits` requests per address per minute (default 20). |
| `AGENT_NOTEBOOK_WRITES_PER_MIN`, `AGENT_MAX_NOTEBOOKS` | agent | Notebook writes per leader per minute (default 20) and most notebooks kept (default 2000). |
| `POSITION_DUST_USD` | agent | A position ends when what is left is worth less than this, 7-decimal USD (default 10000000, the enclave's $1 minimum trade; keep them equal). |
| `VITE_RELAY_URL` | web | Relay base URL, inlined at build time and allowed in the build's CSP (default `http://127.0.0.1:8788`). |
| `VITE_SHARE_ORIGIN` | web | Origin of leaders' share links, `<origin>/l/<address>` (default `VITE_RELAY_URL`). Set it when a proxy serves `/l/*` under another origin. See `web/.env.example`. |

`register-enclave.sh` registers whatever key file the enclave uses. A different key file means a
different enclave key, and vaults then reject the running enclave until you register its key.

## Web app

`web` is a React app (Vite, TanStack Router and Query, shadcn/ui on Base UI) with a strict
Content-Security-Policy in production builds. Your wallet signs every transaction in the page.

| Page | Path | What it does |
| --- | --- | --- |
| Landing | `/` | What Sigmax does, how a signal is sealed, committed and copied, what you trust, live network checks |
| Leaders | `/leaders` | Every leader with signals, vaults following, funds following, copied trades and last signal; search and sort |
| Leader profile | `/leaders/<G-address>` | One leader's record: stats, finished trades with entry and exit prices and results from the chain (never open trades), each signal's outcome, the verified domain if any, share link |
| Follow | `/leaders/<G-address>/follow` | Pick a risk preset or set limits, review a worked example, create and fund your vault |
| Portfolio | `/portfolio` | Your vaults, their balances and status, net deposited, open trades after you unlock |
| Vault | `/portfolio/<C-address>` | Balances, finished trades, and for the owner after one signature: open trades with Exit now (withdraw, then sell from the wallet), signals not copied and why. Deposit and withdraw, pause, edit limits, renew the copying period, hand over ownership |
| Studio | `/studio` | For leaders: seal and publish an entry or a close, see every vault's result; after one unlock, your open trades with Close now and your signal details from an encrypted notebook; finished trades, your record, your share link |
| Network | `/network` | Enclave mode and keys, contract addresses and timelocks, pool against oracle price |

The relay serves the read API the pages use. Every number comes from chain events and vault state;
until the indexer has read up to the chain's tip once, the index-backed routes and the share pages
answer 503 (`/index/status` and the identity check do not wait for it).

| Route | Answers |
| --- | --- |
| `GET /leaders` | Every leader with its stats |
| `GET /leaders/:address` | One leader's stats, recent signals and copied trades, and `homeDomain`/`verified` as last checked |
| `GET /leaders/:address/identity` | `{ address, homeDomain, verified, checkedAt, reason? }`: verified only when the account's home domain lists the address under `ACCOUNTS` in its `stellar.toml` (SEP-1, both ways) |
| `GET /vaults?owner=G...` | Factory vaults the account owns, with net deposited |
| `GET /leaders/:address/positions?state=closed` | The leader's finished trades (public) |
| `GET /leaders/:address/positions?state=open` | The leader's open trades and follower holdings (the leader's session only) |
| `GET`, `PUT /leaders/:address/notebook` | The leader's encrypted signal notes, ciphertext only (the leader's session only) |
| `POST /sessions/:address/challenge`, `POST /sessions/:address` | Sign-in: a one-time message signed by the wallet (SEP-53), then a 12-hour token for that address |
| `GET /vaults/:vault/activity` | One vault's copied trades; swaps of still-open trades only for the owner |
| `GET /vaults/:vault/positions?state=closed\|open` | One vault's finished trades (public) or open trades (owner only) |
| `GET /vaults/:vault/outcomes` | Signals the vault did not copy, with a reason code (owner only) |
| `POST /vaults/:vault/exits` | Records an owner's exit after checking the withdrawal and the wallet sale on chain (owner only) |
| `GET /vaults/:vault/summary` | One vault's deposits, withdrawals and net deposited |
| `GET /index/status` | How far the indexer has read (always served) |
| `GET /l/:address` | Share page: the leader's own Open Graph and X card tags, then a meta refresh to `WEB_ORIGIN/leaders/:address` |
| `GET /l/:address/og.png` | The leader's 1200x630 preview card |

The studio and the profile hand out `<VITE_SHARE_ORIGIN>/l/<address>` as the leader's link.

Open trades are never listed publicly: a leader's open positions, a vault's open positions and the
per-vault results of signals are served only to the leader or the vault owner. Copied swaps are still
public on Stellar itself, so the web app says so rather than promising more.

End-to-end journeys (`scripts/e2e-web.ts`, Playwright with axe) drive a development build through a
test wallet bridge that exists only in development builds; the secret stays in Node. Each step is
screenshotted at 1280 and 390 px.

```bash
# relay (any port) with CORS for the web port, and the web app pointed at it
CORS_ORIGIN=http://localhost:5180 WEB_ORIGIN=http://localhost:5180 RELAYER_SECRET=... pnpm agent
VITE_RELAY_URL=http://localhost:8788 pnpm --filter @sigmax/stellar-web dev --port 5180

pnpm e2e:web                                         # routes, and portfolio when a secret is set
E2E_WALLET_SECRET=S... E2E_JOURNEYS=follow pnpm e2e:web   # creates and funds a vault on Testnet
E2E_WALLET_SECRET=S... E2E_JOURNEYS=leader pnpm e2e:web   # commits real signals on Testnet
E2E_JOURNEYS=exit pnpm e2e:web   # a leader entry copied into a vault, then Exit now and the recorded sale
# production build under its CSP: build, then `vite preview`, then
WEB_URL=http://localhost:5190 E2E_JOURNEYS=csp pnpm e2e:web
```

`WEB_URL` (default `http://localhost:5180`), `E2E_OUT` (screenshot folder) and `E2E_JOURNEYS` select
what runs. Journeys that sign need a funded Testnet `E2E_WALLET_SECRET`; follow, leader, exit and csp run
only when named. The exit journey reads its two wallets from `~/.sigmax-loadtest/e2e-wallets.json`.

## Limits of this MVP

- **Software-mode enclave.** Signals are confidential from the chain, not from whoever runs the enclave.
  Hardware attestation is Tranche 2.
- **The relayer sees each trade first.** The enclave reads every value a trade is sized and priced from
  on Stellar RPC itself, so the relayer cannot change a trade. It still receives each signed plan a few
  seconds before the chain does, so it learns the pair, direction and size first, and it chooses when to
  submit, within the signal's age limit. Take-profit and stop-loss stay sealed from it. Moving submission
  into the attested enclave (Tranche 2) removes this. See decisions.md, D13, and ADR 0002.
- **One RPC provider.** The enclave trusts the Stellar RPC it reads (`ENCLAVE_RPC_URL`). The attested
  enclave will require two independent providers to agree.
- **Single admin key, short timelock.** One Testnet key administers the registries and the factory. Every
  change that widens trust (new enclave key, new admin, upgrade, new vault code) is proposed, announced by
  an event, and applied only after the contract's timelock: 60 seconds on Testnet, 48 hours on Mainnet.
  Revoking the enclave key is immediate. Tranche 2 moves the admin to a 2-of-3 multisig.
- **Leaders are classic `G...` accounts.** The contracts accept any address as a leader, but the enclave
  only binds a signal to an ed25519 account, so a contract-account leader (passkey or multisig wallet)
  cannot publish yet.
- **Allowlisted pools are trusted to enforce `min_amount_out`.** See decisions.md, D7.
- **Not yet built:** take-profit and stop-loss execution (they travel sealed but are not acted on),
  averaged performance or rankings (only each finished trade's own result is shown), and Stellar
  Wallets Kit. All are Tranche 2.
- **Exit is two signatures.** The deployed vault lets its owner withdraw but not swap, so Exit now
  withdraws the asset and then sells it from the owner's wallet. A one-step owner exit inside the vault
  needs a new vault version.
- **Testnet pools need alignment** before demos (decisions.md, D10).
- **Wallet flows untested with a real wallet.** The web app's Varial flows, including message signing
  for sessions, were built against `@stellar/freighter-api` 6.0.1 and tested through a development-only
  wallet bridge, not with the extension itself. Phones need WalletConnect, which is not supported yet.
- **Not audited.**
