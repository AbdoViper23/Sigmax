import { policyToScVal } from "@sigmax/stellar-client";
import { Address as ScAddress, nativeToScVal, scValToNative } from "@stellar/stellar-sdk";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowLeftIcon, ArrowRightIcon, CircleCheckBigIcon, InfoIcon, TriangleAlertIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { Address } from "@/components/sigmax/Address";
import { AddressAvatar } from "@/components/sigmax/AddressAvatar";
import { ButtonLink } from "@/components/sigmax/ButtonLink";
import { ConnectWalletState } from "@/components/sigmax/ConnectWalletState";
import { TxLink } from "@/components/sigmax/TxLink";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { chain, deployment, deploymentAssets, IS_TESTNET } from "@/lib/deployment";
import { amountError, matchingPreset, presetById, presetForm, trackedSigner, txProblem, useWalletBalance, workedExample, type PresetId } from "@/lib/follow";
import { errorMessage, parseAmount, shortAddress } from "@/lib/format";
import { buildPolicy, policyErrors, type PolicyForm } from "@/lib/policy";
import { qk, useOwnedVaults } from "@/lib/queries";
import { loadList, saveList, storageKeys } from "@/lib/storage";
import { checkVault, loadVault } from "@/lib/vault";
import { useWallet } from "@/lib/wallet/context";

import { AmountStep } from "./AmountStep";
import { limitText } from "./limits";
import { LimitsStep, type Choice } from "./LimitsStep";
import { ReviewStep } from "./ReviewStep";
import { Stepper } from "./Stepper";
import { TxProgress, type TxItem } from "./TxProgress";

const STEPS = ["Limits", "Deposit", "Review", "Sign", "Done"] as const;
const DEFAULT_PRESET: PresetId = "balanced";

type TxId = "create" | "verify" | "deposit";
type TxState = Pick<TxItem, "stage" | "hash" | "problem">;
const IDLE: Record<TxId, TxState> = { create: { stage: "idle" }, verify: { stage: "idle" }, deposit: { stage: "idle" } };

/**
 * The guided way to copy a leader: limits from a preset (or custom), an amount with a worked
 * example, a plain review, then two signatures (create the vault, deposit) with a check of the new
 * vault's code and registries between them. The vault address is kept once created, so a failed
 * deposit is retried on its own and never creates a second vault.
 */
export function FollowFlow({ leader }: { leader: string }) {
  const wallet = useWallet();
  const owner = wallet.address;
  const queryClient = useQueryClient();
  const assets = useMemo(() => deploymentAssets(), []);
  const defaultAsset = deployment.assets.USDC?.token ?? assets[0]!.token;

  const [step, setStep] = useState(0);
  const [choice, setChoice] = useState<Choice>(DEFAULT_PRESET);
  const [form, setForm] = useState<PolicyForm>(() => presetForm(DEFAULT_PRESET, leader, defaultAsset));
  const [amount, setAmount] = useState("");
  const [tried, setTried] = useState<[boolean, boolean]>([false, false]);
  const [tx, setTx] = useState(IDLE);
  const [vault, setVault] = useState<string | null>(null);
  const [verified, setVerified] = useState(false);
  const [running, setRunning] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);

  const symbol = assets.find((a) => a.token === form.fundingAsset)?.symbol ?? "";
  const balance = useWalletBalance(form.fundingAsset, owner);
  const owned = useOwnedVaults(owner);
  const already = owned.data?.filter((v) => v.leader === leader) ?? [];

  const errors = policyErrors(form, assets);
  const limitsOk = Object.keys(errors).length === 0;
  const amtError = amountError(amount, balance.data, symbol);
  // Signals buy XLM with USDC, so only a USDC-funded vault copies entries; the example is for that case.
  const usdPerUnit = symbol === "USDC" ? 1 : undefined;
  const example = limitsOk && !amtError && usdPerUnit ? workedExample(form, Number(amount.trim()), usdPerUnit) : null;
  const signingStarted = vault !== null || running;

  // A different account mid-flow starts over: the vault and deposit belong to the account that signs.
  const lastOwner = useRef(owner);
  useEffect(() => {
    if (lastOwner.current && owner && lastOwner.current !== owner) {
      setStep(0);
      setTx(IDLE);
      setVault(null);
      setVerified(false);
      setAmount("");
    }
    lastOwner.current = owner;
  }, [owner]);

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

  const update = (id: TxId, patch: Partial<TxState>) => setTx((t) => ({ ...t, [id]: { ...t[id], ...patch } }));

  async function sign() {
    if (!owner || running || !wallet.networkOk) return;
    setRunning(true);
    try {
      let v = vault;
      if (!v) {
        update("create", { stage: "preparing", problem: undefined, hash: undefined });
        try {
          const policy = buildPolicy(form); // now: the copying period starts at signing
          const r = await chain.invoke(
            owner,
            trackedSigner(wallet.signer, (stage, hash) => update("create", { stage, hash })),
            deployment.contracts.vaultFactory,
            "create_vault",
            [new ScAddress(owner).toScVal(), policyToScVal(policy)],
          );
          v = scValToNative(r.returnValue!) as string;
          setVault(v);
          rememberVault(owner, v);
          update("create", { stage: "done", hash: r.hash });
        } catch (e) {
          update("create", { stage: "failed", problem: txProblem(e, "create the vault") });
          return;
        }
      }

      if (!verified) {
        update("verify", { stage: "preparing", problem: undefined });
        try {
          const view = await loadVault(v).catch(async () => {
            await new Promise((r) => setTimeout(r, 2500));
            return loadVault(v!);
          });
          if (view.owner !== owner) throw new Error(`the vault's owner is ${shortAddress(view.owner)}, not your account`);
          const check = await checkVault(view);
          if (!check.ok) throw new Error(`this vault failed verification: ${check.reason}`);
          setVerified(true);
          update("verify", { stage: "done" });
        } catch (e) {
          update("verify", {
            stage: "failed",
            problem: { message: "Your vault did not pass the check, so nothing was deposited. Try the check again; if it fails again, do not deposit.", detail: errorMessage(e) },
          });
          return;
        }
      }

      update("deposit", { stage: "preparing", problem: undefined, hash: undefined });
      try {
        const r = await chain.invoke(owner, trackedSigner(wallet.signer, (stage, hash) => update("deposit", { stage, hash })), v, "deposit", [
          new ScAddress(owner).toScVal(),
          new ScAddress(form.fundingAsset).toScVal(),
          nativeToScVal(parseAmount(amount), { type: "i128" }),
        ]);
        update("deposit", { stage: "done", hash: r.hash });
        void queryClient.invalidateQueries({ queryKey: qk.ownedVaults(owner) });
        void queryClient.invalidateQueries({ queryKey: qk.vault(v) });
        void queryClient.invalidateQueries({ queryKey: ["chain", "balance"] });
        void queryClient.invalidateQueries({ queryKey: qk.leaders() });
        setStep(4);
      } catch (e) {
        update("deposit", { stage: "failed", problem: txProblem(e, "deposit") });
      }
    } finally {
      setRunning(false);
    }
  }

  const items: TxItem[] = [
    { id: "create", title: "Create your vault", note: "Your wallet asks you to sign. No funds move yet.", ...tx.create },
    { id: "verify", title: "Check the new vault", note: "Its code, owner and registries are compared with this deployment.", check: true, ...tx.verify },
    { id: "deposit", title: `Deposit ${amount.trim()} ${symbol}`, note: "Your wallet asks you to sign again.", ...tx.deposit },
  ];
  const failed = items.some((i) => i.stage === "failed");
  const signLabel = vault ? (verified ? `Deposit ${amount.trim()} ${symbol}` : "Check the vault again") : "Create vault and deposit";

  const needsWallet = step >= 1 && step <= 3 && !owner;

  return (
    <div className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_18rem]">
      <div className="flex min-w-0 flex-col gap-8">
        <Stepper steps={STEPS} current={step} canGoBack={!signingStarted && step < 4} onSelect={setStep} />

        {already.length > 0 && step < 4 && (
          <Alert variant="info" data-testid="already-following">
            <InfoIcon aria-hidden="true" />
            <AlertTitle>You already have {already.length === 1 ? "a vault" : `${already.length} vaults`} copying this leader</AlertTitle>
            <AlertDescription>
              <p>
                You can add funds to vault{" "}
                <Link
                  to="/portfolio/$vault"
                  params={{ vault: already[0]!.vault }}
                  className="font-mono font-medium text-foreground underline underline-offset-4"
                  translate="no"
                  title={already[0]!.vault}
                >
                  {shortAddress(already[0]!.vault)}
                </Link>{" "}
                instead, or carry on to create another with different limits.
              </p>
            </AlertDescription>
          </Alert>
        )}

        <div ref={panelRef} className="min-w-0" data-testid={`follow-step-${step}`}>
          {needsWallet ? (
            <ConnectWalletState
              title="Connect your wallet to continue"
              description="Your vault is owned by the account you connect. Creating it costs a small Testnet fee and moves no funds; the deposit comes from the same wallet."
            />
          ) : step === 0 ? (
            <LimitsStep choice={choice} form={form} errors={errors} showErrors={tried[0]} onChoose={choose} onChange={edit} />
          ) : step === 1 ? (
            <AmountStep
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
              </div>
              {!wallet.networkOk && (
                <Alert variant="warning" data-testid="follow-wrong-network">
                  <TriangleAlertIcon aria-hidden="true" />
                  <AlertTitle>Switch your wallet to {IS_TESTNET ? "Testnet" : "Mainnet"} to sign</AlertTitle>
                  <AlertDescription>
                    Your wallet is on another network, so signing is turned off. Open Varial, choose {IS_TESTNET ? "Testnet" : "Mainnet"}, then come back to
                    this tab.
                  </AlertDescription>
                </Alert>
              )}
              <TxProgress items={items} />
            </section>
          ) : (
            <Done leader={leader} vault={vault!} amount={amount.trim()} symbol={symbol} createTx={tx.create.hash} depositTx={tx.deposit.hash} />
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
                {running ? "Signing…" : failed ? `Try again: ${signLabel.charAt(0).toLowerCase()}${signLabel.slice(1)}` : signLabel}
              </Button>
            )}
          </div>
        )}
      </div>

      {step < 4 && <Summary leader={leader} choice={choice} form={form} amount={amount.trim()} symbol={symbol} />}
    </div>
  );
}

function Summary({ leader, choice, form, amount, symbol }: { leader: string; choice: Choice; form: PolicyForm; amount: string; symbol: string }) {
  const preset = choice === "custom" ? (matchingPreset(form) ? presetById(matchingPreset(form)!).name : "Custom") : presetById(choice).name;
  return (
    <aside aria-label="Your vault so far" className="h-fit rounded-xl border bg-card p-5 lg:sticky lg:top-20">
      <div className="flex items-center gap-3">
        <AddressAvatar address={leader} size={36} />
        <div className="min-w-0">
          <div className="text-sm text-muted-foreground">Copying</div>
          <Address value={leader} copy={false} explorer={false} leaderLink />
        </div>
      </div>
      <dl className="mt-4 flex flex-col gap-2 border-t pt-4 text-sm">
        <SummaryRow term="Limits" value={preset} />
        <SummaryRow term="Per trade" value={`${limitText("maxTradePct", form)} or ${limitText("maxTradeUsd", form)}`} />
        <SummaryRow term="Per 24 hours" value={`${limitText("maxDailyTrades", form)}, ${limitText("maxDailyUsd", form)}`} />
        <SummaryRow term="Price band" value={limitText("bandPct", form)} />
        <SummaryRow term="Copying for" value={limitText("days", form)} />
        <SummaryRow term="Deposit" value={amount && Number(amount) > 0 ? `${amount} ${symbol}` : "Not set"} />
      </dl>
      <p className="mt-4 border-t pt-4 text-xs text-muted-foreground">Only you can withdraw, pause or change these limits. No lockup.</p>
    </aside>
  );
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
  createTx,
  depositTx,
}: {
  leader: string;
  vault: string;
  amount: string;
  symbol: string;
  createTx?: string;
  depositTx?: string;
}) {
  return (
    <section aria-labelledby="done-title" className="flex flex-col items-start gap-5 rounded-xl border bg-card p-6 md:p-8" data-testid="follow-done" data-vault={vault}>
      <CircleCheckBigIcon className="size-8 text-success" aria-hidden="true" />
      <div>
        <h2 id="done-title" className="text-2xl font-semibold tracking-tight">
          Your vault is copying {shortAddress(leader)}
        </h2>
        <p className="mt-2 max-w-[60ch] text-muted-foreground">
          It holds {amount} {symbol}. The next signal this leader commits is copied into it within your limits. You can pause, change limits or withdraw from
          your vault page at any time.
        </p>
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
