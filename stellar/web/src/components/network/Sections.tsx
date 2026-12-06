import { MAX_SLIPPAGE_BPS } from "@sigmax/stellar-client";
import { CircleAlertIcon, HourglassIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Address } from "@/components/sigmax/Address";
import { Amount } from "@/components/sigmax/Amount";
import { ErrorState, LoadingState } from "@/components/sigmax/states";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { deployment, primaryVenue } from "@/lib/deployment";
import { formatBps, formatDateTime, formatPercent, formatPrice, formatRelative, plural } from "@/lib/format";
import { ADMIN_CONTRACTS, contractLabel, formatDuration, proposalsOf, useGovernance } from "@/lib/network";
import { useIndexStatus, useMarket, useRegistryKeys, useRelayHealth } from "@/lib/queries";
import { enclaveKeysOf, RelayError } from "@/lib/relay";

import { Fact, Facts, Hex, Section, Verdict } from "./parts";

// -- enclave ------------------------------------------------------------------------------------

export function EnclaveSection() {
  const keys = useRegistryKeys();
  const health = useRelayHealth();
  const relayKeys = enclaveKeysOf(health.data);
  const relayProblem = health.isError ? "The relay did not answer." : health.data && !relayKeys && "error" in health.data.enclave ? health.data.enclave.error : null;

  const compare = (onChain: string | null | undefined, reported: string | undefined) => {
    if (!reported) return <Verdict tone="warning">Not reported: the relay cannot reach the enclave</Verdict>;
    if (!onChain) return <Verdict tone="danger">Nothing registered to compare with</Verdict>;
    return reported.toLowerCase() === onChain ? <Verdict tone="success">Same as the registry</Verdict> : <Verdict tone="danger">Differs from the registry: vaults refuse its trades</Verdict>;
  };

  return (
    <Section
      id="enclave"
      title="Enclave"
      description="The enclave opens sealed signals and signs one swap per vault. Vaults accept only signatures from the key registered in the Enclave Registry, so that key, not this page, decides who can trade."
    >
      {keys.isPending ? (
        <LoadingState label="Reading the Enclave Registry…" />
      ) : keys.isError ? (
        <ErrorState title="The Enclave Registry could not be read" error={keys.error} onRetry={() => void keys.refetch()} />
      ) : (
        <Facts>
          <Fact label="Mode">
            <span className="flex flex-wrap items-center gap-2">
              <Badge variant="outline" className="border-warning/50 bg-warning/10 text-foreground">Software mode</Badge>
              <Badge variant="outline">Testnet only</Badge>
              {relayKeys && relayKeys.mode !== "software" && <span className="text-muted-foreground">The enclave reports “{relayKeys.mode}”.</span>}
            </span>
            <p className="mt-2 text-muted-foreground">
              Signals are hidden from the chain, not from whoever runs the enclave. Hardware attestation, which would prove the code it runs, comes in a
              later release.
            </p>
          </Fact>
          <Fact label="Signing key (registry)">{keys.data.signingKey ? <Hex value={keys.data.signingKey} label="registered signing key" /> : <Verdict tone="danger">None registered</Verdict>}</Fact>
          <Fact label="Encryption key (registry)">
            {keys.data.encryptionKey ? <Hex value={keys.data.encryptionKey} label="registered encryption key" /> : <Verdict tone="danger">None registered</Verdict>}
            <p className="mt-1 text-muted-foreground">Leaders' browsers seal every signal to this key.</p>
          </Fact>
          <Fact label="Signing key (relay reports)">
            {health.isPending ? (
              <span className="text-muted-foreground">Asking the relay…</span>
            ) : (
              <div className="flex flex-col gap-1.5">
                {relayKeys && <Hex value={relayKeys.signing_key.toLowerCase()} label="signing key the relay reports" />}
                {compare(keys.data.signingKey, relayKeys?.signing_key)}
                {relayProblem && <span className="break-words text-muted-foreground">Relay says: {relayProblem}</span>}
              </div>
            )}
          </Fact>
          <Fact label="Encryption key (relay reports)">
            {health.isPending ? <span className="text-muted-foreground">Asking the relay…</span> : compare(keys.data.encryptionKey, relayKeys?.encryption_key)}
          </Fact>
        </Facts>
      )}
      {!health.isPending && !relayKeys && (
        <p className="text-sm text-muted-foreground">
          While the enclave is offline no signal is copied, and no vault can trade on the enclave's behalf. Funds stay where they are, and owners can
          still withdraw or pause.
        </p>
      )}
    </Section>
  );
}

// -- contracts ----------------------------------------------------------------------------------

export function ContractsSection() {
  const gov = useGovernance();
  const byName = new Map(gov.data?.contracts.map((c) => [c.contract, c]));
  const fileVault = deployment.wasm?.vault ?? null;

  const onChain = (actual: string | null | undefined, expected: string | null) => {
    if (gov.isPending) return <span className="text-muted-foreground">Reading…</span>;
    if (gov.isError) return <Verdict tone="danger">Could not read</Verdict>;
    if (!expected) return <Verdict tone="warning">Not in the deployment file</Verdict>;
    return actual === expected ? <Verdict tone="success">Matches on-chain</Verdict> : <Verdict tone="danger">On-chain code differs: {actual ?? "none"}</Verdict>;
  };

  return (
    <Section
      id="contracts"
      title="Contracts"
      description="Every rule that protects funds lives in these contracts. Each Wasm hash below comes from the deployment file in the repository; this page reads the code each contract runs now and compares."
    >
      {gov.isError && <ErrorState title="The contracts' code could not be read" error={gov.error} onRetry={() => void gov.refetch()} />}
      <ul className="grid gap-3 md:grid-cols-2" data-testid="contracts-list">
        {ADMIN_CONTRACTS.map((name) => {
          const expected = deployment.wasm?.[name] ?? null;
          return (
            <ContractCard key={name} title={contractLabel[name]} address={deployment.contracts[name]}>
              {expected && (
                <Fact label="Wasm hash" className="sm:grid-cols-1 sm:gap-1">
                  <Hex value={expected} label={`${contractLabel[name]} Wasm hash`} />
                </Fact>
              )}
              <Fact label="Code check" className="sm:grid-cols-1 sm:gap-1">
                {onChain(byName.get(name)?.wasmHash, expected)}
              </Fact>
            </ContractCard>
          );
        })}
        <ContractCard title="Vault code" note="Every follower vault the factory creates runs this code; the factory holds its hash.">
          {fileVault && (
            <Fact label="Wasm hash" className="sm:grid-cols-1 sm:gap-1">
              <Hex value={fileVault} label="vault Wasm hash" />
            </Fact>
          )}
          <Fact label="Code check" className="sm:grid-cols-1 sm:gap-1">
            {onChain(gov.data?.vaultWasm, fileVault)}
          </Fact>
        </ContractCard>
      </ul>

      <h3 className="mt-2 font-semibold">Contracts Sigmax relies on</h3>
      <Facts>
        <Fact label="Price oracle (Reflector)">
          <Address value={deployment.oracle} />
        </Fact>
        <Fact label={`Pool (${primaryVenue.dex === "aquarius" ? "Aquarius" : primaryVenue.dex}, XLM/USDC)`}>
          <Address value={primaryVenue.pool} />
        </Fact>
        {Object.entries(deployment.assets).map(([symbol, a]) => (
          <Fact key={symbol} label={`${symbol} token`}>
            <Address value={a.token} />
          </Fact>
        ))}
      </Facts>
    </Section>
  );
}

function ContractCard({ title, address, note, children }: { title: string; address?: string; note?: string; children: ReactNode }) {
  return (
    <li className="flex min-w-0 flex-col gap-1 rounded-xl border bg-card p-4">
      <h3 className="font-semibold">{title}</h3>
      {address && <Address value={address} chars={6} />}
      {note && <p className="text-sm text-muted-foreground">{note}</p>}
      <dl className="divide-y">{children}</dl>
    </li>
  );
}

// -- governance ---------------------------------------------------------------------------------

export function GovernanceSection() {
  const gov = useGovernance();
  const timelock = gov.data?.contracts[0]?.timelockSecs ?? deployment.timelockSecs ?? null;

  return (
    <Section
      id="governance"
      title="Governance"
      description="An admin key can propose new enclave keys, a new admin, new contract code, or new vault defaults. Each proposal waits out a timelock on-chain before it can be applied; revoking the enclave key takes effect at once, because it only removes trust."
    >
      {gov.isPending ? (
        <LoadingState label="Reading governance…" />
      ) : gov.isError ? (
        <ErrorState title="Governance could not be read" error={gov.error} onRetry={() => void gov.refetch()} />
      ) : (
        <>
          <Facts>
            {gov.data.contracts.map((c) => (
              <Fact key={c.contract} label={contractLabel[c.contract]}>
                <div className="flex flex-col gap-1">
                  <span className="flex flex-wrap items-center gap-x-2">
                    <span className="text-muted-foreground">Admin</span>
                    <Address value={c.admin} />
                    {c.admin === deployment.admin && <span className="text-muted-foreground">(the deployer key)</span>}
                  </span>
                  <span>
                    <span className="text-muted-foreground">Timelock</span> <span className="tabular-nums">{formatDuration(c.timelockSecs)}</span>
                  </span>
                </div>
              </Fact>
            ))}
          </Facts>
          {timelock !== null && timelock < 86_400 && (
            <Alert variant="warning">
              <HourglassIcon aria-hidden="true" />
              <AlertTitle>The timelock is {formatDuration(timelock)} on this Testnet deployment</AlertTitle>
              <AlertDescription>
                Long enough to show the mechanism works, far too short for anyone to react to a bad proposal. A Mainnet deployment needs days, and
                the admin moves to a 2-of-3 multisig in a later release.
              </AlertDescription>
            </Alert>
          )}
          <Proposals gov={gov.data} />
        </>
      )}
    </Section>
  );
}

function Proposals({ gov }: { gov: NonNullable<ReturnType<typeof useGovernance>["data"]> }) {
  const list = proposalsOf(gov);
  if (!list.length) {
    return (
      <p className="flex items-center gap-2 text-sm" data-testid="no-proposals">
        <Verdict tone="success">No pending proposals</Verdict>
        <span className="text-muted-foreground">as of ledger {gov.ledger.toLocaleString("en-US")}.</span>
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <h3 className="font-semibold">Pending proposals</h3>
      <ul className="flex flex-col gap-2">
        {list.map((p) => {
          const wait = p.effectiveAt - gov.ledgerTime;
          return (
            <li key={`${p.contract}-${p.what}`} className="rounded-xl border border-warning/40 bg-warning/5 p-4 text-sm">
              <div className="font-medium">{p.contract}</div>
              <div className="mt-1 break-all text-foreground/80">{p.what}</div>
              <div className="mt-1 text-muted-foreground" title={formatDateTime(p.effectiveAt)}>
                {wait > 0 ? `Can be applied in ${formatDuration(wait)}` : "Can be applied now"}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

// -- market -------------------------------------------------------------------------------------

export function MarketSection() {
  const market = useMarket();
  return (
    <Section
      id="market"
      title="Pool and oracle"
      description={`Every copied trade is held to the Reflector price: a vault refuses any swap whose minimum output is worse than that price minus the owner's oracle band, which a vault caps at ${formatBps(MAX_SLIPPAGE_BPS)}.`}
    >
      {market.isPending ? (
        <LoadingState label="Reading the pool and the oracle…" />
      ) : market.isError ? (
        <ErrorState title="The pool or the oracle could not be read" error={market.error} onRetry={() => void market.refetch()} />
      ) : (
        <Facts>
          <Fact label="Pool price">
            <span className="tabular-nums">{formatPrice(market.data.poolPrice)} USDC per XLM</span>
          </Fact>
          <Fact label="Reflector price">
            <span className="tabular-nums">{formatPrice(market.data.oraclePrice)} USDC per XLM</span>
          </Fact>
          <Fact label="Difference">
            <Verdict tone={Math.abs(market.data.deviation) < 0.01 ? "success" : "warning"}>
              <span className="tabular-nums">{formatPercent(market.data.deviation)}</span>
            </Verdict>
            {Math.abs(market.data.deviation) >= 0.01 && (
              <p className="mt-1 text-muted-foreground">Testnet pools drift: while the gap is wider than a vault's band, that vault skips trades instead of trading at a bad price.</p>
            )}
          </Fact>
          <Fact label="Reserves">
            <span className="flex flex-wrap gap-x-3">
              <Amount value={market.data.reserves.USDC} symbol="USDC" digits={0} />
              <Amount value={market.data.reserves.XLM} symbol="XLM" digits={0} />
            </span>
          </Fact>
          <Fact label="Pool fee">
            <span className="tabular-nums">{formatBps(market.data.feeBps)}</span>
          </Fact>
        </Facts>
      )}
    </Section>
  );
}

// -- indexer ------------------------------------------------------------------------------------

export function IndexerSection() {
  const index = useIndexStatus();
  return (
    <Section
      id="indexer"
      title="Relay index"
      description="Leader records and copied trades come from the relay's index of chain events. Stellar RPC keeps about seven days of events; the relay stores what it read, so history outlives that window. Every number can be rebuilt from the chain."
    >
      {index.isPending ? (
        <LoadingState label="Asking the relay…" />
      ) : index.isError ? (
        <ErrorState
          title="The relay did not answer"
          error={index.error instanceof RelayError && index.error.status === 0 ? "Leader records cannot be shown until it is back. Your funds are not affected." : index.error}
          onRetry={() => void index.refetch()}
        />
      ) : (
        <Facts>
          <Fact label="State">
            <Verdict tone={index.data.ready && index.data.caughtUp ? "success" : "info"}>
              {index.data.ready ? (index.data.caughtUp ? "Caught up with the chain" : "Catching up") : "Still reading the chain"}
            </Verdict>
          </Fact>
          <Fact label="Latest ledger read">
            <span className="tabular-nums">{index.data.latestLedger?.toLocaleString("en-US") ?? "Not yet"}</span>
          </Fact>
          <Fact label="History from ledger">
            <span className="tabular-nums">{index.data.historyFromLedger?.toLocaleString("en-US") ?? "Not yet"}</span>
          </Fact>
          <Fact label="Indexed">
            {plural(index.data.factoryVaults, "vault")}, {plural(index.data.signals, "signal")}, {plural(index.data.swaps, "copied trade")}
          </Fact>
          {index.data.snapshotAt && (
            <Fact label="Vault balances read">
              <span title={formatDateTime(index.data.snapshotAt)}>{formatRelative(index.data.snapshotAt)}</span>
            </Fact>
          )}
          {index.data.gaps.length > 0 && (
            <Fact label="Gaps">
              <Verdict tone="warning">{plural(index.data.gaps.length, "gap")} in the indexed history</Verdict>
            </Fact>
          )}
          {index.data.lastError && (
            <Fact label="Last error">
              <span className="break-words text-muted-foreground">{index.data.lastError}</span>
            </Fact>
          )}
        </Facts>
      )}
    </Section>
  );
}

// -- verify it yourself -------------------------------------------------------------------------

const STEPS: { title: string; body: ReactNode }[] = [
  {
    title: "Compare the code hashes",
    body: (
      <>
        Open each contract above on Stellar Expert and compare the Wasm hash it shows with the one on this page and in{" "}
        <code className="rounded bg-muted px-1 py-0.5 font-mono text-xs">stellar/deployments/testnet.json</code>.
      </>
    ),
  },
  {
    title: "Rebuild the contracts from source",
    body: (
      <>
        <code className="rounded bg-muted px-1 py-0.5 font-mono text-xs break-all">cd stellar/contracts && stellar contract build</code>, then{" "}
        <code className="rounded bg-muted px-1 py-0.5 font-mono text-xs break-all">sha256sum target/wasm32v1-none/release/*.wasm</code>. With the pinned
        toolchain the hashes match the deployment file.
      </>
    ),
  },
  {
    title: "Run the deployment check",
    body: (
      <>
        <code className="rounded bg-muted px-1 py-0.5 font-mono text-xs">cd stellar && pnpm verify-deployment</code> reads every contract's code, admin
        and timelock, the factory's settings, the enclave keys, the code of every vault, the pool and the oracle, and lists any pending proposal.
        Read-only: it needs no key.
      </>
    ),
  },
  {
    title: "Check a copied trade",
    body: "Open any trade link on a leader's page: the transaction shows the vault calling the pool, its amounts, and the SwapAuthorized event naming the signal it copied.",
  },
];

export function VerifySection() {
  return (
    <Section id="verify" title="How to verify it yourself" description="None of this needs our word. Four checks, from a minute to a quarter of an hour.">
      <ol className="grid gap-3 md:grid-cols-2">
        {STEPS.map((s, i) => (
          <li key={s.title} className="flex gap-3 rounded-xl border bg-card p-4">
            <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-accent text-sm font-semibold text-accent-foreground tabular-nums" aria-hidden="true">
              {i + 1}
            </span>
            <div className="min-w-0">
              <h3 className="font-semibold">{s.title}</h3>
              <p className="mt-1 text-sm text-muted-foreground">{s.body}</p>
            </div>
          </li>
        ))}
      </ol>
    </Section>
  );
}

// -- risks --------------------------------------------------------------------------------------

const RISKS: { title: string; body: string }[] = [
  {
    title: "The enclave runs in software mode",
    body: "Whoever operates it could read signals and sign trades. Vault limits still bound every trade, but the strategy is only hidden from the chain until hardware attestation arrives.",
  },
  {
    title: "The contracts are not audited",
    body: "They are tested, and their code is public, but no outside firm has reviewed them yet. A bug could lose funds.",
  },
  {
    title: "This is Testnet",
    body: "Assets here have no value, and Stellar resets Testnet from time to time. Do not send real funds.",
  },
  {
    title: "One admin key, short timelock",
    body: "A single key can propose new enclave keys or new code. The timelock makes each change public before it applies, but on Testnet it is short.",
  },
  {
    title: "Leaders can lose money",
    body: "A leader's trades can go against you, within the limits you set. There is no automatic stop-loss: pause or withdraw at any time.",
  },
  {
    title: "Copying can stop",
    body: "If the relay or the enclave is down, no trade is copied. Nothing moves your funds while it is down, and withdrawals never depend on either.",
  },
];

export function RisksSection() {
  return (
    <Section id="risks" title="What can go wrong" description="Said plainly, so you can decide with the full picture.">
      <ul className="grid gap-3 md:grid-cols-2" data-testid="risks">
        {RISKS.map((r) => (
          <li key={r.title} className="flex gap-3 rounded-xl border bg-card p-4">
            <CircleAlertIcon className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
            <div>
              <h3 className="font-semibold">{r.title}</h3>
              <p className="mt-1 text-sm text-muted-foreground">{r.body}</p>
            </div>
          </li>
        ))}
      </ul>
    </Section>
  );
}
