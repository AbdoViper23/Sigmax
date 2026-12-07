/**
 * "Get test funds": the three things a new Stellar Testnet account needs before it can deposit an
 * issued asset (USDC), each read from the chain and done from this card.
 *
 *   1. Fund the account with test XLM: a button that calls Friendbot directly.
 *   2. "Add USDC to your wallet": a changeTrust the connected wallet signs, through the shared
 *      `useTx` (`lib/tx.ts`, action `trust`).
 *   3. Get test USDC: "Test USDC comes from Circle's faucet (faucet.circle.com), on Stellar
 *      Testnet." (the same sentence as the vault's Funds card), with the address to paste and
 *      "Check again".
 *
 * The card shows the step the account is at (`useTestFunds`); finished steps get a check. It
 * renders nothing on Mainnet, for XLM (native, nothing to add), without an account, and once the
 * account holds the asset, unless `readyHint` asks for the one-line faucet sentence then.
 *
 * Usage:
 *   - Follow flow, amount step: `<TestFunds account={wallet.address} />`
 *   - A vault's Funds card (deposit tab): `<TestFunds account={me} compact readyHint />`
 *
 * Props:
 *   - `account`: the connected wallet's address (G...), or null (renders nothing). Friendbot and
 *     the trustline act on this account; the trustline is signed by the connected wallet, so pass
 *     the connected address only.
 *   - `symbol`: the deployment's asset to get, default "USDC" (`deployment.assets[symbol]`, which
 *     must have an issuer).
 *   - `compact`: tighter layout for a card inside another card: smaller type and buttons, no intro.
 *   - `readyHint`: when the account already holds the asset, show the one-line faucet sentence
 *     instead of nothing.
 *   - `headingLevel`: 2 or 3 (default 3: it sits under a step's or a card's own heading).
 *   - `className`, `data-testid` (default "test-funds"). The root carries `data-stage`
 *     (`fund` | `trust` | `get` | `ready`) for tests.
 *
 * `useTestFunds(account, symbol)` gives the same reading to callers that need to word around it
 * (the amount step's balance line); `testFundsKey(account)` is its query key, to refetch it.
 */

import { TESTNET_FRIENDBOT } from "@sigmax/stellar-client";
import { Asset, Operation, TransactionBuilder, rpc } from "@stellar/stellar-sdk";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckIcon } from "lucide-react";
import { useId, useState } from "react";

import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { chain, deployment, IS_TESTNET } from "@/lib/deployment";
import { friendbotOutcome, testFundsStage, type TestFundsStage, type TestFundsStatus } from "@/lib/follow";
import { errorMessage, shortAddress } from "@/lib/format";
import { qk } from "@/lib/queries";
import { isBusyPhase, useTx } from "@/lib/tx";
import { cn } from "@/lib/utils";
import { useWallet, walletName } from "@/lib/wallet/context";

import { CopyButton } from "./CopyButton";
import { ExternalLink } from "./ExternalLink";
import { TxFailure } from "./TxSteps";
import { TxLink } from "./TxLink";

/** Circle's faucet: test USDC on Stellar Testnet (the issuer in `deployments/testnet.json`). */
export const USDC_FAUCET_URL = "https://faucet.circle.com";
/** The Funds card's sentence about test USDC, said the same way everywhere. */
export const USDC_FAUCET_LINE = "Test USDC comes from Circle's faucet (faucet.circle.com), on Stellar Testnet.";

export interface TestFundsProps {
  account: string | null;
  symbol?: string;
  compact?: boolean;
  readyHint?: boolean;
  headingLevel?: 2 | 3;
  className?: string;
  "data-testid"?: string;
}

/** The classic asset behind `symbol`, or null when there is nothing to add (native XLM, no issuer). */
function classicAsset(symbol: string): Asset | null {
  const a = deployment.assets[symbol];
  if (!a || a.code === "native" || !a.issuer) return null;
  return new Asset(a.code, a.issuer);
}

/** Query key of an account's test-funds reading. */
export const testFundsKey = (account: string, symbol = "USDC") => ["chain", "test-funds", account, symbol] as const;

/** Whether `account` exists, trusts the asset, and how much of it it holds; read from Stellar RPC. */
async function readTestFunds(account: string, asset: Asset): Promise<TestFundsStatus> {
  try {
    await chain.server.getAccountEntry(account);
  } catch (e) {
    if (/not found/i.test(errorMessage(e))) return { funded: false, trusted: false, balance: 0n };
    throw e;
  }
  try {
    const line = await chain.server.getAssetBalance(account, asset);
    return { funded: true, trusted: true, balance: BigInt(line.balanceEntry?.amount ?? "0") };
  } catch (e) {
    if (/not found/i.test(errorMessage(e))) return { funded: true, trusted: false, balance: 0n };
    throw e;
  }
}

/**
 * The account's test-funds stage, on Testnet only. `stage` is undefined while reading, on Mainnet,
 * for a native asset, or without an account; `query` is the read itself (for errors and refetch).
 */
export function useTestFunds(account: string | null, symbol = "USDC") {
  const asset = IS_TESTNET ? classicAsset(symbol) : null;
  const query = useQuery({
    queryKey: testFundsKey(account ?? "", symbol),
    queryFn: () => readTestFunds(account!, asset!),
    enabled: !!account && !!asset,
    staleTime: 15_000,
  });
  const stage: TestFundsStage | undefined = query.data ? testFundsStage(query.data) : undefined;
  return { applies: !!account && !!asset, stage, status: query.data, query };
}

const STEPS: { stage: Exclude<TestFundsStage, "ready">; title: (symbol: string) => string }[] = [
  { stage: "fund", title: () => "Fund your account with test XLM" },
  { stage: "trust", title: (symbol) => `Add ${symbol} to your wallet` },
  { stage: "get", title: (symbol) => `Get test ${symbol}` },
];
const ORDER: TestFundsStage[] = ["fund", "trust", "get", "ready"];

export function TestFunds({
  account,
  symbol = "USDC",
  compact = false,
  readyHint = false,
  headingLevel = 3,
  className,
  "data-testid": testId = "test-funds",
}: TestFundsProps) {
  const id = useId();
  const wallet = useWallet();
  const queryClient = useQueryClient();
  const { applies, stage, status, query } = useTestFunds(account, symbol);
  const trustTx = useTx();
  const [friendbot, setFriendbot] = useState<{ busy: boolean; problem?: string }>({ busy: false });
  const [checked, setChecked] = useState<"idle" | "busy" | "still-zero">("idle");
  const asset = classicAsset(symbol);
  const token = deployment.assets[symbol]?.token;
  const H = `h${headingLevel}` as const;

  if (!applies || !account || !asset) return null;

  const refresh = async () => {
    const r = await query.refetch();
    if (token) void queryClient.invalidateQueries({ queryKey: qk.balance(token, account) });
    return r.data;
  };

  if (query.isError && !status) {
    return (
      <p className={cn("text-sm text-muted-foreground", className)} data-testid={testId} data-stage="">
        Could not read this account on Stellar: {errorMessage(query.error)}{" "}
        <Button variant="link" size="sm" className="h-auto p-0" onClick={() => void refresh()}>
          Try again
        </Button>
      </p>
    );
  }
  if (!stage) return null;
  if (stage === "ready") {
    if (!readyHint) return null;
    return (
      <p className={cn("text-xs text-muted-foreground", className)} data-testid={testId} data-stage="ready">
        {USDC_FAUCET_LINE}
      </p>
    );
  }

  const fund = async () => {
    setFriendbot({ busy: true });
    try {
      const res = await fetch(`${TESTNET_FRIENDBOT}?addr=${encodeURIComponent(account)}`);
      const outcome = friendbotOutcome(res.status, await res.text().catch(() => ""));
      if (outcome === "failed") throw new Error(`Friendbot answered HTTP ${res.status}.`);
      // The RPC can trail Friendbot by a ledger or two: read until the account shows.
      for (let i = 0; i < 6; i++) {
        const s = await refresh();
        if (s?.funded) break;
        await new Promise((r) => setTimeout(r, 2000));
      }
      setFriendbot({ busy: false });
    } catch (e) {
      setFriendbot({ busy: false, problem: `Friendbot did not fund the account: ${errorMessage(e)} Wait a minute, then try again.` });
    }
  };

  const trust = () =>
    void trustTx.start({
      action: "trust",
      label: `Add ${symbol} to your wallet`,
      doneText: `${symbol} added to your wallet.`,
      send: (signer, source) => submitClassic(source, signer, Operation.changeTrust({ asset })),
      onConfirmed: () => void refresh(),
    });

  const checkAgain = async () => {
    setChecked("busy");
    const s = await refresh();
    setChecked(s && s.balance === 0n ? "still-zero" : "idle");
  };

  const at = ORDER.indexOf(stage);
  const run = trustTx.run;
  const trusting = isBusyPhase(run?.phase);
  const size = compact ? "sm" : "default";
  const wrongNetwork = !wallet.networkOk;

  return (
    <section
      aria-labelledby={`${id}-title`}
      className={cn(compact ? "flex flex-col gap-3 rounded-lg border bg-muted/40 p-3 text-sm" : "flex flex-col gap-4 rounded-xl border bg-card p-4 md:p-5", className)}
      data-testid={testId}
      data-stage={stage}
    >
      <div>
        <H id={`${id}-title`} className={cn("font-semibold", compact ? "text-sm" : "text-base")}>
          Get test funds
        </H>
        {!compact && (
          <p className="mt-1 max-w-[65ch] text-sm text-muted-foreground">
            This account needs test {symbol} before it can deposit. Three steps, about a minute; Testnet assets have no value.
          </p>
        )}
      </div>
      <ol className="flex flex-col gap-3">
        {STEPS.map((s, i) => {
          const done = i < at;
          const current = i === at;
          return (
            <li key={s.stage} className="flex gap-3" data-testid={`test-funds-step-${s.stage}`} data-state={done ? "done" : current ? "current" : "todo"}>
              <span
                aria-hidden="true"
                className={cn(
                  "flex size-6 shrink-0 items-center justify-center rounded-full border text-xs font-medium tabular-nums",
                  done && "border-success bg-success text-primary-foreground",
                  current && "border-primary text-primary",
                  !done && !current && "text-muted-foreground",
                )}
              >
                {done ? <CheckIcon className="size-3.5" /> : i + 1}
              </span>
              <div className="flex min-w-0 flex-1 flex-col gap-2">
                <p className={cn("font-medium", !current && !done && "text-muted-foreground")}>
                  {s.title(symbol)}
                  <span className="sr-only">{done ? ": done" : current ? ": next step" : ": later"}</span>
                </p>
                {s.stage === "fund" && current && (
                  <>
                    <p className="text-muted-foreground">
                      Friendbot, Stellar&apos;s Testnet faucet, creates your account with test XLM for network fees.
                    </p>
                    <Button size={size} className="self-start" onClick={() => void fund()} disabled={friendbot.busy} data-testid="test-funds-friendbot">
                      {friendbot.busy && <Spinner data-icon="inline-start" aria-hidden="true" />}
                      {friendbot.busy ? "Funding…" : "Fund with Friendbot"}
                    </Button>
                    {friendbot.problem && (
                      <p className="text-danger" role="alert">
                        {friendbot.problem}
                      </p>
                    )}
                  </>
                )}
                {s.stage === "fund" && done && <p className="text-muted-foreground">Your account exists on Testnet.</p>}
                {s.stage === "trust" && current && (
                  <>
                    <p className="text-muted-foreground">
                      Your wallet signs a trustline, so the account can hold {symbol} (issued by{" "}
                      <span className="font-mono" translate="no" title={asset.issuer}>
                        {shortAddress(asset.issuer ?? "")}
                      </span>
                      ). It costs a tiny XLM fee.
                    </p>
                    <Button size={size} className="self-start" onClick={trust} disabled={trusting || wrongNetwork} data-testid="test-funds-trust">
                      {trusting && <Spinner data-icon="inline-start" aria-hidden="true" />}
                      {run?.phase === "signing"
                        ? `Confirm in ${walletName(wallet.kind)}…`
                        : run?.phase === "submitted" || run?.phase === "preparing"
                          ? "Waiting for the network…"
                          : run?.phase === "failed"
                            ? `Try again: add ${symbol}`
                            : `Add ${symbol} to your wallet`}
                    </Button>
                    {wrongNetwork && (
                      <p className="text-muted-foreground">Switch {walletName(wallet.kind)} to Testnet to sign.</p>
                    )}
                    {run?.phase === "failed" && run.problem && <TxFailure title={`Could not add ${symbol}`} problem={run.problem} hash={run.hash} />}
                  </>
                )}
                {s.stage === "trust" && done && (
                  <p className="text-muted-foreground">
                    Your wallet can hold {symbol}.
                    {run?.phase === "confirmed" && run.hash && (
                      <>
                        {" "}
                        Transaction <TxLink hash={run.hash} chars={4} />
                      </>
                    )}
                  </p>
                )}
                {s.stage === "get" && current && (
                  <>
                    <p className="text-muted-foreground">
                      {USDC_FAUCET_LINE} Open the faucet, choose Stellar Testnet, paste your address, then check again here.
                    </p>
                    <p className="flex min-w-0 items-center gap-1">
                      <span className="text-muted-foreground">Your address</span>
                      <code className="min-w-0 truncate font-mono text-xs" translate="no" title={account}>
                        {shortAddress(account, 6)}
                      </code>
                      <CopyButton value={account} label="Copy your address" />
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      <ExternalLink
                        href={USDC_FAUCET_URL}
                        className={cn(
                          "inline-flex items-center justify-center rounded-md border bg-background font-medium hover:bg-muted",
                          compact ? "h-8 px-2.5 text-sm" : "h-9 px-3 text-sm",
                        )}
                        data-testid="test-funds-faucet"
                      >
                        Open Circle&apos;s faucet
                      </ExternalLink>
                      <Button variant="outline" size={size} onClick={() => void checkAgain()} disabled={checked === "busy"} data-testid="test-funds-check">
                        {checked === "busy" && <Spinner data-icon="inline-start" aria-hidden="true" />}
                        Check again
                      </Button>
                    </div>
                  </>
                )}
              </div>
            </li>
          );
        })}
      </ol>
      <p role="status" className={cn("text-muted-foreground empty:hidden")} data-testid="test-funds-status">
        {stage === "get" && checked === "still-zero"
          ? `No ${symbol} in your wallet yet. The faucet can take a minute: check again shortly.`
          : ""}
      </p>
    </section>
  );
}

/**
 * Build, sign and send one classic operation from `source` (a changeTrust), then wait for the
 * network. `chain.submit` simulates first, which only Soroban operations support, so classic ones
 * go straight to `sendTransaction`.
 */
async function submitClassic(source: string, signer: (xdr: string, passphrase: string) => Promise<string>, op: ReturnType<typeof Operation.changeTrust>) {
  const account = await chain.server.getAccount(source);
  const tx = new TransactionBuilder(account, { fee: "10000", networkPassphrase: chain.passphrase }).addOperation(op).setTimeout(120).build();
  const signed = TransactionBuilder.fromXDR(await signer(tx.toXDR(), chain.passphrase), chain.passphrase);
  const hash = Buffer.from(signed.hash()).toString("hex");
  const sent = await chain.server.sendTransaction(signed);
  if (sent.status === "TRY_AGAIN_LATER") throw new Error("send TRY_AGAIN_LATER");
  if (sent.status === "ERROR") throw new Error(`transaction ${hash} was refused: ${sent.errorResult?.toXDR("base64") ?? "no detail"}`);
  const done = await chain.server.pollTransaction(hash, { attempts: 30 });
  if (done.status !== rpc.Api.GetTransactionStatus.SUCCESS) throw new Error(`transaction ${hash} ${done.status}`);
  return { hash, ledger: done.ledger };
}
