import { Address as ScAddress, nativeToScVal } from "@stellar/stellar-sdk";
import { useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";

import { Amount } from "@/components/sigmax/Amount";
import { TestFunds } from "@/components/sigmax/TestFunds";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput, InputGroupText } from "@/components/ui/input-group";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { chain } from "@/lib/deployment";
import { amountError, formatToken, parseAmount, plainAmount } from "@/lib/format";
import { awaitSummaryChange, pk, viewAssets, type FundsAction, type VaultSummary } from "@/lib/portfolio";
import { qk, useTokenBalance } from "@/lib/queries";
import type { TxController } from "@/lib/tx";
import type { VaultView } from "@/lib/vault";

import { Section } from "@/components/sigmax/Section";
import { OwnerOnlyNote } from "./OwnerOnlyNote";
import { TxStatus } from "@/components/sigmax/TxSteps";

/** What the Funds card needs from the vault page (also what `FundsSheet` passes through). */
export interface FundsProps {
  view: VaultView;
  me: string | null;
  isOwner: boolean;
  /** `chain.verifyVault` passed. Undefined while the check runs. */
  verified: boolean | undefined;
  /** Why this visitor cannot act, when they are not the owner. */
  ownerReason: string | null;
  tx: TxController;
}

/**
 * Deposit and withdraw, owner only. Deposits open only for a vault that passed verification;
 * withdrawals always work for the owner, paused or expired alike. Amounts are checked against the
 * wallet's or the vault's balance and reported, never cut down to fit.
 */
export function FundsCard({
  view,
  me,
  isOwner,
  verified,
  ownerReason,
  tx,
  tab: tabProp,
  onTabChange,
  className,
}: FundsProps & {
  /** The open tab, when the caller holds it (the phone sheet opens on the button pressed). */
  tab?: FundsAction;
  onTabChange?: (tab: FundsAction) => void;
  className?: string;
}) {
  const [ownTab, setOwnTab] = useState<FundsAction>("deposit");
  const tab = tabProp ?? ownTab;
  const setTab = (t: FundsAction) => (onTabChange ? onTabChange(t) : setOwnTab(t));
  const assets = viewAssets(view);
  const [token, setToken] = useState(view.state?.policy.fundingAsset ?? assets[0]!.token);

  return (
    <Section id="funds" title="Funds" description="Move money between your wallet and this vault." className={className}>
      <Tabs value={tab} onValueChange={(v) => setTab(v as FundsAction)}>
        <TabsList className="w-full">
          <TabsTrigger value="deposit">Deposit</TabsTrigger>
          <TabsTrigger value="withdraw">Withdraw</TabsTrigger>
        </TabsList>
        <TabsContent value="deposit" className="pt-3">
          <FundsForm action="deposit" view={view} me={me} token={token} setToken={setToken} isOwner={isOwner} verified={verified} ownerReason={ownerReason} tx={tx} />
        </TabsContent>
        <TabsContent value="withdraw" className="pt-3">
          <FundsForm action="withdraw" view={view} me={me} token={token} setToken={setToken} isOwner={isOwner} verified={verified} ownerReason={ownerReason} tx={tx} />
        </TabsContent>
      </Tabs>
      <TxStatus tx={tx} actions={["deposit", "withdraw"]} />
    </Section>
  );
}

function FundsForm({
  action,
  view,
  me,
  token,
  setToken,
  isOwner,
  verified,
  ownerReason,
  tx,
}: {
  action: FundsAction;
  view: VaultView;
  me: string | null;
  token: string;
  setToken: (t: string) => void;
  isOwner: boolean;
  verified: boolean | undefined;
  ownerReason: string | null;
  tx: TxController;
}) {
  const id = useId();
  const queryClient = useQueryClient();
  const inputRef = useRef<HTMLInputElement>(null);
  const [text, setText] = useState("");
  const [tried, setTried] = useState(false);
  const assets = viewAssets(view);
  const asset = assets.find((a) => a.token === token) ?? assets[0]!;
  const wallet = useTokenBalance(asset.token, action === "deposit" && isOwner ? me : null);
  const available = action === "deposit" ? wallet.data : (view.balances[asset.token] ?? 0n);
  const error = amountError(text, { available, symbol: asset.symbol, action });
  const shownError = tried || text.trim() !== "" ? error : null;

  const blocked = !isOwner ? ownerReason : action === "deposit" && verified !== true ? (verified === undefined ? "Deposits open once the vault's code and registries are checked." : "Deposits are off: this vault failed verification.") : null;
  const canAct = isOwner && !blocked;
  /** Assets the vault holds now: a full exit takes one withdrawal each. */
  const held = assets.filter((a) => (view.balances[a.token] ?? 0n) > 0n).map((a) => a.symbol);
  const verb = action === "deposit" ? "Deposit" : "Withdraw";

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (!canAct || tx.busy) return;
    if (error) {
      inputRef.current?.focus();
      return;
    }
    const amount = parseAmount(text);
    const netBefore = queryClient.getQueryData<VaultSummary | null>(pk.summary(view.vault))?.netDeposited[asset.token];
    const shown = `${formatToken(amount, "detail")} ${asset.symbol}`;
    void tx.start({
      action,
      label: `${verb} ${shown}`,
      doneText: action === "deposit" ? `Deposited ${shown}.` : `Withdrew ${shown} to your wallet.`,
      send: (signer, source) =>
        action === "deposit"
          ? chain.invoke(source, signer, view.vault, "deposit", [new ScAddress(source).toScVal(), new ScAddress(asset.token).toScVal(), nativeToScVal(amount, { type: "i128" })])
          : chain.invoke(source, signer, view.vault, "withdraw", [new ScAddress(asset.token).toScVal(), nativeToScVal(amount, { type: "i128" }), new ScAddress(source).toScVal()]),
      invalidate: [qk.vault(view.vault), ...(me ? [qk.balance(asset.token, me)] : [])],
      onConfirmed: () => {
        setText("");
        setTried(false);
        // Net deposited comes from the relay's index, which trails the chain by a few ledgers.
        void awaitSummaryChange(queryClient, view.vault, asset.token, netBefore);
      },
    });
  };

  const fid = `${id}-amount`;
  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4" data-testid={`${action}-form`}>
      <Field>
        <FieldLabel id={`${id}-asset`}>Asset</FieldLabel>
        <div>
          <ToggleGroup
            aria-labelledby={`${id}-asset`}
            variant="outline"
            spacing={0}
            value={[asset.token]}
            onValueChange={(v) => v[0] && setToken(v[0] as string)}
          >
            {assets.map((a) => (
              <ToggleGroupItem key={a.token} value={a.token} className="min-w-16">
                {a.symbol}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>
      </Field>
      <Field data-invalid={shownError ? true : undefined}>
        <FieldLabel htmlFor={fid}>Amount</FieldLabel>
        <InputGroup>
          <InputGroupInput
            ref={inputRef}
            id={fid}
            name={`${action}-amount`}
            inputMode="decimal"
            autoComplete="off"
            spellCheck={false}
            placeholder="0.00"
            value={text}
            onChange={(e) => setText(e.target.value)}
            aria-invalid={shownError ? true : undefined}
            aria-describedby={`${action}-balance${shownError ? ` ${fid}-error` : ""}`}
            className="tabular-nums"
            disabled={!canAct}
          />
          <InputGroupAddon align="inline-end">
            <InputGroupText>{asset.symbol}</InputGroupText>
            {available !== undefined && available > 0n && canAct && (
              <InputGroupButton
                variant="outline"
                className="text-primary"
                onClick={() => setText(plainAmount(available))}
                aria-label={`Max: ${formatToken(available, "detail")} ${asset.symbol}`}
              >
                Max
              </InputGroupButton>
            )}
          </InputGroupAddon>
        </InputGroup>
        <FieldDescription id={`${action}-balance`} className="flex flex-wrap justify-between gap-x-2 text-xs">
          <span>{action === "deposit" ? "In your wallet" : "In the vault"}</span>
          <span className="tabular-nums">
            {action === "deposit" && !isOwner ? (
              "—"
            ) : available === undefined ? (
              wallet.isError ? (
                "could not be read"
              ) : (
                "Reading…"
              )
            ) : (
              <Amount value={available} symbol={asset.symbol} />
            )}
          </span>
        </FieldDescription>
        {shownError && <FieldError id={`${fid}-error`}>{shownError}</FieldError>}
      </Field>
      <Button type="submit" disabled={!canAct || tx.busy} className="w-full" data-testid={`${action}-submit`}>
        {verb}
      </Button>
      {blocked && <OwnerOnlyNote>{blocked}</OwnerOnlyNote>}
      {action === "deposit" && canAct && asset.symbol === "XLM" && <p className="text-xs text-muted-foreground">Keep a little XLM in your wallet for network fees.</p>}
      {/* No trustline or no test USDC yet: the steps to get some; otherwise the faucet line. Nothing on Mainnet. */}
      {action === "deposit" && canAct && asset.symbol === "USDC" && <TestFunds account={me} symbol="USDC" compact readyHint data-testid="funds-test-funds" />}
      {action === "withdraw" && canAct && (
        <p className="text-xs text-muted-foreground">
          Withdrawals always work, even while the vault is paused or its copying period has ended.
          {held.length > 1 && ` To empty the vault, withdraw each asset it holds (${held.join(" and ")}), one at a time.`}
        </p>
      )}
    </form>
  );
}
