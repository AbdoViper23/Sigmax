import { policyToScVal } from "@sigmax/stellar-client";
import { Address as ScAddress, nativeToScVal, scValToNative } from "@stellar/stellar-sdk";
import { Link } from "@tanstack/react-router";
import { ArrowLeftIcon, ArrowRightIcon, ChevronDownIcon, CircleCheckBigIcon, InfoIcon, TriangleAlertIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { Address } from "@/components/sigmax/Address";
import { AddressAvatar } from "@/components/sigmax/AddressAvatar";
import { ButtonLink } from "@/components/sigmax/ButtonLink";
import { TxLink } from "@/components/sigmax/TxLink";
import { TxSteps, type TxStep } from "@/components/sigmax/TxSteps";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { cardClass } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Spinner } from "@/components/ui/spinner";
import { LIMIT_LABELS } from "@/lib/copy";
import { chain, deployment, deploymentAssets, IS_TESTNET } from "@/lib/deployment";
import { matchingPreset, presetById, presetForm, workedExample, type PresetId } from "@/lib/follow";
import { amountError, errorMessage, formatDateTime, formatToken, parseAmount, shortAddress } from "@/lib/format";
import { buildPolicy, policyErrors, type PolicyForm } from "@/lib/policy";
import { qk, useOwnedVaults, useTokenBalance } from "@/lib/queries";
import { loadList, saveList, storageKeys } from "@/lib/storage";
import { useTx, type TxPhase, type TxProblem } from "@/lib/tx";
import type { OwnedVault } from "@/lib/relay";
import { cn } from "@/lib/utils";
import { checkVault, loadVault } from "@/lib/vault";
import { useWallet, walletName } from "@/lib/wallet/context";

import { AmountStep } from "./AmountStep";
import { ConnectPanel, WhatYouNeed } from "./ConnectPanel";
import { limitText } from "./limits";
import { LimitsStep, type Choice } from "./LimitsStep";
import { ReviewStep } from "./ReviewStep";
import { Stepper } from "./Stepper";

const STEPS = ["Limits", "Deposit", "Review", "Sign", "Done"] as const;
const DEFAULT_PRESET: PresetId = "balanced";

type Check = { phase: TxPhase; problem?: TxProblem };
const CHECK_IDLE: Check = { phase: "idle" };

/**
 * The guided way to copy a leader: limits from a preset (or custom), an amount with a worked
 * example, a plain review, then two signatures (create the vault, deposit) with a check of the new
 * vault's code and registries between them. The vault address is kept once created, so a failed
 * deposit is retried on its own and never creates a second vault.
 */
export function FollowFlow({ leader }: { leader: string }) {
  const wallet = useWallet();
  const owner = wallet.address;
  const assets = useMemo(() => deploymentAssets(), []);
  const defaultAsset = deployment.assets.USDC?.token ?? assets[0]!.token;

  const [step, setStep] = useState(0);
  const [choice, setChoice] = useState<Choice>(DEFAULT_PRESET);
  const [form, setForm] = useState<PolicyForm>(() => presetForm(DEFAULT_PRESET, leader, defaultAsset));
  const [amount, setAmount] = useState("");
  const [tried, setTried] = useState<[boolean, boolean]>([false, false]);
  const createTx = useTx();
  const depositTx = useTx();
  const [check, setCheck] = useState<Check>(CHECK_IDLE);
  const [vault, setVault] = useState<string | null>(null);
  /** When the new vault's copying period ends (Unix seconds), fixed when its policy is built. */
  const [endsAt, setEndsAt] = useState<number | null>(null);
  const [verified, setVerified] = useState(false);
  const [running, setRunning] = useState(false);
  // Guards the whole create, check, deposit sequence against a second click in the same frame.
  const signing = useRef(false);
  const panelRef = useRef<HTMLDivElement>(null);

  const symbol = assets.find((a) => a.token === form.fundingAsset)?.symbol ?? "";
  const balance = useTokenBalance(form.fundingAsset, owner);
  const owned = useOwnedVaults(owner);
  const already = owned.data?.filter((v) => v.leader === leader) ?? [];

  const errors = policyErrors(form, assets);
  const limitsOk = Object.keys(errors).length === 0;
  const amtError = amountError(amount, { available: balance.data, symbol, action: "deposit" });
  // Signals buy XLM with USDC, so only a USDC-funded vault copies entries; the example is for that case.
  const usdPerUnit = symbol === "USDC" ? 1 : undefined;
  const example = limitsOk && !amtError && usdPerUnit ? workedExample(form, Number(amount.trim()), usdPerUnit) : null;
  const signingStarted = vault !== null || running;

  // A different account mid-flow starts over: the vault and deposit belong to the account that signs.
  const lastOwner = useRef(owner);
  useEffect(() => {
    if (lastOwner.current && owner && lastOwner.current !== owner) {
      setStep(0);
      createTx.reset();
      depositTx.reset();
      setCheck(CHECK_IDLE);
      setVault(null);
      setVerified(false);
      setAmount("");
    }
    lastOwner.current = owner;
  }, [owner, createTx.reset, depositTx.reset]);

  // Move focus to the new step's heading, so keyboard and screen reader users start there. Keyed on
  // the step actually changing (not on mount, which StrictMode runs twice in development).
  const shownStep = useRef(step);
  useEffect(() => {
    if (shownStep.current === step) return;
    shownStep.current = step;
    const h = panelRef.current?.querySelector("h2");
    if (h) {
      h.setAttribute("tabindex", "-1");
      h.classList.add("outline-none");
      h.focus();
    }
  }, [step]);

  const choose = (c: Choice) => {
    setChoice(c);
    if (c !== "custom") setForm((f) => presetForm(c, leader, f.fundingAsset));
  };
  const edit = (key: keyof PolicyForm, value: string) => setForm((f) => ({ ...f, [key]: value }));

  const next = () => {
    if (step === 0) {
      setTried(([, b]) => [true, b]);
      if (!limitsOk) return focusFirstInvalid(panelRef.current);
    }
    if (step === 1) {
      setTried(([a]) => [a, true]);
      if (amtError) return focusFirstInvalid(panelRef.current);
    }
    setStep((s) => Math.min(s + 1, STEPS.length - 1));
  };

  async function sign() {
    if (!owner || signing.current || !wallet.networkOk) return;
    signing.current = true;
    setRunning(true);
    try {
      let v = vault;
      if (!v) {
        const policy = buildPolicy(form); // now: the copying period starts at signing
        setEndsAt(Number(policy.expiresAt));
        const r = await createTx.start({
          action: "create",
          label: "Create your vault",
          doneText: "Vault created.",
          send: (signer, source) => chain.invoke(source, signer, deployment.contracts.vaultFactory, "create_vault", [new ScAddress(source).toScVal(), policyToScVal(policy)]),
        });
        if (!r) return;
        v = scValToNative(r.returnValue!) as string;
        setVault(v);
        rememberVault(owner, v);
      }

      if (!verified) {
        setCheck({ phase: "preparing" });
        try {
          const view = await loadVault(v).catch(async () => {
            await new Promise((r) => setTimeout(r, 2500));
            return loadVault(v!);
          });
          if (view.owner !== owner) throw new Error(`the vault's owner is ${shortAddress(view.owner)}, not your account`);
          const c = await checkVault(view);
          if (!c.ok) throw new Error(`this vault failed verification: ${c.reason}`);
          setVerified(true);
          setCheck({ phase: "confirmed" });
        } catch (e) {
          setCheck({
            phase: "failed",
            problem: { message: "Your vault did not pass the check, so nothing was deposited. Try the check again; if it fails again, do not deposit.", detail: errorMessage(e) },
          });
          return;
        }
      }

      const units = parseAmount(amount);
      const shown = `${formatToken(units, "detail")} ${symbol}`;
      const r = await depositTx.start({
        action: "deposit",
        label: `Deposit ${shown}`,
        doneText: `Deposited ${shown}.`,
        send: (signer, source) =>
          chain.invoke(source, signer, v, "deposit", [new ScAddress(source).toScVal(), new ScAddress(form.fundingAsset).toScVal(), nativeToScVal(units, { type: "i128" })]),
        invalidate: [qk.ownedVaults(owner), qk.vault(v), ["chain", "balance"], qk.leaders()],
      });
      if (r) setStep(4);
    } finally {
      signing.current = false;
      setRunning(false);
    }
  }

  const items: TxStep[] = [
    {
      id: "create",
      title: "Create your vault",
      note: "Your wallet asks you to sign. No funds move yet.",
      phase: createTx.run?.phase ?? (vault ? "confirmed" : "idle"),
      hash: createTx.run?.hash,
      problem: createTx.run?.problem,
    },
    { id: "verify", title: "Check the new vault", note: "We check it is the official Sigmax vault and that you own it.", kind: "check", ...check },
    {
      id: "deposit",
      title: `Deposit ${amount.trim()} ${symbol}`,
      note: "Your wallet asks you to sign again.",
      phase: depositTx.run?.phase ?? "idle",
      hash: depositTx.run?.hash,
      problem: depositTx.run?.problem,
    },
  ];
  const failed = items.some((i) => i.phase === "failed");
  const signLabel = vault ? (verified ? `Deposit ${amount.trim()} ${symbol}` : "Check the vault again") : "Create vault and deposit";

  const needsWallet = step >= 1 && step <= 3 && !owner;
  // The summary sits beside the steps, but not on Review, which already lists every limit.
  const showSummary = step < 4 && step !== 2;

  return (
    <div className={cn("grid gap-10", showSummary && "lg:grid-cols-[minmax(0,1fr)_18rem]")}>
      <div className="flex min-w-0 flex-col gap-8">
        <Stepper steps={STEPS} current={step} finished={step === STEPS.length - 1} canGoBack={!signingStarted && step < 4} onSelect={setStep} />

        {already.length > 0 && step < 4 && <AlreadyFollowing vaults={already} full={step === 0} />}

        {showSummary && <MobileSummary leader={leader} choice={choice} form={form} amount={amount.trim()} symbol={symbol} />}

        <div ref={panelRef} className="min-w-0" data-testid={`follow-step-${step}`}>
          {needsWallet ? (
            <ConnectPanel />
          ) : step === 0 ? (
            <div className="flex flex-col gap-8">
              <LimitsStep choice={choice} form={form} errors={errors} showErrors={tried[0]} onChoose={choose} onChange={edit} />
              {!owner && <WhatYouNeed />}
            </div>
          ) : step === 1 ? (
            <AmountStep
              account={owner}
              assets={assets}
              form={form}
              amount={amount}
              balance={balance.data}
              balanceError={balance.isError ? errorMessage(balance.error) : null}
              error={amtError}
              showError={tried[1]}
              example={example}
              onAsset={(t) => edit("fundingAsset", t)}
              onAmount={setAmount}
            />
          ) : step === 2 ? (
            <ReviewStep leader={leader} form={form} amount={amount.trim()} symbol={symbol} example={example} />
          ) : step === 3 ? (
            <section aria-labelledby="sign-title" className="flex flex-col gap-5">
              <div>
                <h2 id="sign-title" className="text-xl font-semibold tracking-tight">
                  Sign in your wallet
                </h2>
                <p className="mt-1 max-w-[65ch] text-muted-foreground">
                  Your wallet opens twice. The transaction link appears as soon as you sign, before the network confirms.
                </p>
                <p className="mt-2 max-w-[65ch] text-sm text-muted-foreground">
                  If you stop after the first signature, the empty vault is still yours: fund it later from Portfolio.
                </p>
              </div>
              {!wallet.networkOk && (
                <Alert variant="warning" data-testid="follow-wrong-network">
                  <TriangleAlertIcon aria-hidden="true" />
                  <AlertTitle>Switch your wallet to {IS_TESTNET ? "Testnet" : "Mainnet"} to sign</AlertTitle>
                  <AlertDescription>
                    Your wallet is on another network, so signing is turned off. Open {walletName(wallet.kind)}, choose {IS_TESTNET ? "Testnet" : "Mainnet"}, then
                    come back to this tab.
                  </AlertDescription>
                </Alert>
              )}
              <TxSteps steps={items} data-testid="tx-progress" />
            </section>
          ) : (
            <Done
              leader={leader}
              vault={vault!}
              amount={amount.trim()}
              symbol={symbol}
              endsAt={endsAt}
              days={form.days.trim()}
              createTx={createTx.run?.hash}
              depositTx={depositTx.run?.hash}
            />
          )}
        </div>

        {step < 4 && !needsWallet && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-6">
            {step > 0 && !signingStarted ? (
              <Button variant="ghost" onClick={() => setStep((s) => s - 1)}>
                <ArrowLeftIcon data-icon="inline-start" aria-hidden="true" />
                Back
              </Button>
            ) : (
              <span />
            )}
            {step < 3 ? (
              <Button size="lg" onClick={next} data-testid="follow-continue">
                {step === 2 ? "Continue to signing" : "Continue"}
                <ArrowRightIcon data-icon="inline-end" aria-hidden="true" />
              </Button>
            ) : (
              <Button size="lg" onClick={() => void sign()} disabled={running || !wallet.networkOk} data-testid="follow-sign">
                {running && <Spinner data-icon="inline-start" aria-hidden="true" />}
                {running ? runningLabel(items) : failed ? `Try again: ${signLabel.charAt(0).toLowerCase()}${signLabel.slice(1)}` : signLabel}
              </Button>
            )}
          </div>
        )}
      </div>

      {showSummary && (
        <aside aria-label="Your vault so far" className={cn(cardClass, "h-fit max-lg:hidden lg:sticky lg:top-20")}>
          <Summary leader={leader} choice={choice} form={form} amount={amount.trim()} symbol={symbol} />
        </aside>
      )}
    </div>
  );
}

type SummaryProps = { leader: string; choice: Choice; form: PolicyForm; amount: string; symbol: string };

const presetName = (choice: Choice, form: PolicyForm) =>
  choice === "custom" ? (matchingPreset(form) ? presetById(matchingPreset(form)!).name : "Custom") : presetById(choice).name;

/** What the follower has chosen so far: the leader, the limits and the deposit. */
function Summary({ leader, choice, form, amount, symbol }: SummaryProps) {
  return (
    <>
      <div className="flex items-center gap-3">
        <AddressAvatar address={leader} size={36} />
        <div className="min-w-0">
          <div className="text-sm text-muted-foreground">Copying</div>
          <Address value={leader} copy={false} explorer={false} leaderLink />
        </div>
      </div>
      <SummaryList choice={choice} form={form} amount={amount} symbol={symbol} className="mt-4 border-t pt-4" />
      <p className="mt-4 border-t pt-4 text-xs text-muted-foreground">Only you can withdraw, pause or change these limits. No lockup.</p>
    </>
  );
}

function SummaryList({ choice, form, amount, symbol, className }: Omit<SummaryProps, "leader"> & { className?: string }) {
  return (
    <dl className={cn("flex flex-col gap-2 text-sm", className)}>
      <SummaryRow term="Limits" value={presetName(choice, form)} />
      <SummaryRow term="Per buy" value={`${limitText("maxTradePct", form)}, never more than ${limitText("maxTradeUsd", form)}`} />
      <SummaryRow term="Per 24 hours" value={`${limitText("maxDailyTrades", form)}, ${limitText("maxDailyUsd", form)}`} />
      <SummaryRow term={LIMIT_LABELS.bandPct} value={limitText("bandPct", form)} />
      <SummaryRow term={LIMIT_LABELS.days} value={limitText("days", form)} />
      <SummaryRow term="Deposit" value={amount && Number(amount) > 0 ? `${amount} ${symbol}` : "Not set"} />
    </dl>
  );
}

/** Phones: the summary as one collapsed row above the step, instead of repeating under it. */
function MobileSummary({ choice, form, amount, symbol }: SummaryProps) {
  const deposit = amount && Number(amount) > 0 ? `, ${amount} ${symbol}` : "";
  return (
    <Collapsible className={cn(cardClass, "p-0 lg:hidden")} data-testid="mobile-summary">
      <CollapsibleTrigger className="group flex min-h-11 w-full items-center justify-between gap-3 rounded-xl px-4 py-2.5 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background">
        <span>
          <span className="text-muted-foreground">Summary: </span>
          <span className="font-medium">
            {presetName(choice, form)}
            {deposit}
          </span>
        </span>
        <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground transition-transform group-data-[panel-open]:rotate-180" aria-hidden="true" />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <SummaryList choice={choice} form={form} amount={amount} symbol={symbol} className="border-t px-4 py-3" />
      </CollapsibleContent>
    </Collapsible>
  );
}

/**
 * The connected account already has vaults copying this leader. On the first step: every one of
 * them, linked, with what to do instead. On later steps: one line, so it stays in view without
 * repeating the whole note.
 */
function AlreadyFollowing({ vaults, full }: { vaults: OwnedVault[]; full: boolean }) {
  const count = vaults.length === 1 ? "a vault" : `${vaults.length} vaults`;
  const portfolio = (
    <Link to="/portfolio" className="font-medium text-foreground underline underline-offset-4">
      See {vaults.length === 1 ? "it" : "them"} in Portfolio
    </Link>
  );
  if (!full) {
    return (
      <p className="flex items-start gap-2 text-sm text-muted-foreground" data-testid="already-following" data-compact="">
        <InfoIcon className="mt-0.5 size-4 shrink-0 text-info" aria-hidden="true" />
        <span>
          You already have {count} copying this leader. {portfolio}
        </span>
      </p>
    );
  }
  const shown = vaults.slice(0, 3);
  return (
    <Alert variant="info" data-testid="already-following">
      <InfoIcon aria-hidden="true" />
      <AlertTitle>You already have {count} copying this leader</AlertTitle>
      <AlertDescription>
        <p>
          You can add funds to {vaults.length === 1 ? "it" : vaults.length <= 3 ? "one of them" : `one of your ${vaults.length} vaults`} (
          {shown.map((v, i) => (
            <span key={v.vault}>
              {i > 0 && (i === shown.length - 1 && vaults.length <= 3 ? " or " : ", ")}
              <Link
                to="/portfolio/$vault"
                params={{ vault: v.vault }}
                className="font-mono font-medium text-foreground underline underline-offset-4"
                translate="no"
                title={v.vault}
              >
                {shortAddress(v.vault)}
              </Link>
            </span>
          ))}
          {vaults.length > 3 && ` and ${vaults.length - 3} more`}) instead, or carry on to create another with different limits. {portfolio}.
        </p>
      </AlertDescription>
    </Alert>
  );
}

/** The sign button while the run is under way, worded like the step it waits on. */
function runningLabel(items: TxStep[]): string {
  if (items.some((i) => i.phase === "submitted")) return "Waiting for the network…";
  if (items.some((i) => i.phase === "signing")) return "Confirm in your wallet…";
  if (items.some((i) => i.kind === "check" && i.phase === "preparing")) return "Checking the vault…";
  return "Preparing…";
}

function SummaryRow({ term, value }: { term: string; value: string }) {
  return (
    <div className="flex justify-between gap-3">
      <dt className="text-muted-foreground">{term}</dt>
      <dd className="text-right font-medium tabular-nums">{value}</dd>
    </div>
  );
}

function Done({
  leader,
  vault,
  amount,
  symbol,
  endsAt,
  days,
  createTx,
  depositTx,
}: {
  leader: string;
  vault: string;
  amount: string;
  symbol: string;
  /** End of the copying period (Unix seconds), when known. */
  endsAt: number | null;
  /** The copying period in days, as chosen. */
  days: string;
  createTx?: string;
  depositTx?: string;
}) {
  return (
    <section aria-labelledby="done-title" className={cn(cardClass, "flex flex-col items-start gap-5")} data-testid="follow-done" data-vault={vault}>
      <CircleCheckBigIcon className="size-8 text-success" aria-hidden="true" />
      <div>
        <h2 id="done-title" className="text-xl font-semibold tracking-tight">
          Your vault is copying {shortAddress(leader)}
        </h2>
        <p className="mt-2 max-w-[60ch] text-muted-foreground">
          It holds {amount} {symbol}. The next signal this leader commits is copied into it within your limits. You can pause, change limits or withdraw from
          your vault page at any time.
        </p>
        {endsAt !== null && (
          <p className="mt-2 max-w-[60ch] text-muted-foreground" data-testid="follow-done-ends">
            Copying ends {formatDateTime(endsAt)} (your time, {days === "1" ? "1 day" : `${days} days`}). Renew it from your vault page to keep copying.
          </p>
        )}
      </div>
      <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-[auto_1fr]">
        <dt className="text-muted-foreground">Your vault</dt>
        <dd>
          <Address value={vault} chars={6} />
        </dd>
        {createTx && (
          <>
            <dt className="text-muted-foreground">Created in</dt>
            <dd>
              <TxLink hash={createTx} />
            </dd>
          </>
        )}
        {depositTx && (
          <>
            <dt className="text-muted-foreground">Funded in</dt>
            <dd>
              <TxLink hash={depositTx} />
            </dd>
          </>
        )}
      </dl>
      <div className="flex flex-wrap gap-3">
        <ButtonLink to="/portfolio/$vault" params={{ vault }} size="lg" data-testid="open-vault">
          Open your vault
        </ButtonLink>
        <ButtonLink to="/leaders/$address" params={{ address: leader }} size="lg" variant="outline">
          Back to the leader
        </ButtonLink>
      </div>
    </section>
  );
}

/** Remember a new vault in this browser's list, as the earlier follower page did (a convenience only). */
function rememberVault(owner: string, vault: string) {
  const key = storageKeys.vaults(owner);
  const list = loadList<string>(key);
  if (!list.includes(vault)) saveList(key, [...list, vault]);
}

function focusFirstInvalid(root: HTMLElement | null) {
  // After the render that marks the fields invalid.
  setTimeout(() => root?.querySelector<HTMLElement>("[aria-invalid=true]")?.focus(), 0);
}
