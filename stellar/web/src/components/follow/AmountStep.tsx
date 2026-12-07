import { TriangleAlertIcon } from "lucide-react";

import { TestFunds, useTestFunds } from "@/components/sigmax/TestFunds";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Field, FieldDescription, FieldError, FieldLabel, FieldTitle } from "@/components/ui/field";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput, InputGroupText } from "@/components/ui/input-group";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { AssetConfig } from "@sigmax/stellar-client";
import { formatToken, plainAmount } from "@/lib/format";
import type { WorkedExample as Example } from "@/lib/follow";
import type { PolicyForm } from "@/lib/policy";

import { WorkedExample } from "./WorkedExample";

/** The asset every signal today buys with (the pair is XLM against USDC). */
const QUOTE = "USDC";

/**
 * Step 2: the funding asset (what copied buys spend, and what exits return to) and how much of it
 * to move from the wallet into the vault, with the worked example on that amount.
 */
export function AmountStep({
  account,
  assets,
  form,
  amount,
  balance,
  balanceError,
  error,
  showError,
  example,
  onAsset,
  onAmount,
}: {
  /** The connected account, which the deposit comes from. */
  account: string | null;
  assets: AssetConfig[];
  form: PolicyForm;
  amount: string;
  /** Wallet balance of the funding asset; undefined while loading. */
  balance: bigint | undefined;
  balanceError: string | null;
  error: string | null;
  showError: boolean;
  example: Example | null;
  onAsset: (token: string) => void;
  onAmount: (v: string) => void;
}) {
  const symbol = assets.find((a) => a.token === form.fundingAsset)?.symbol ?? "";
  const shown = !!error && (showError || amount.trim() !== "");
  // A new Testnet account: no XLM, no USDC trustline or no USDC yet. The card says what to do next.
  const funds = useTestFunds(account, symbol);
  const needsFunds = funds.stage !== undefined && funds.stage !== "ready";
  return (
    <div className="flex flex-col gap-8">
      <section aria-labelledby="amount-title" className="flex flex-col gap-6">
        <div>
          <h2 id="amount-title" className="text-xl font-semibold tracking-tight">
            How much goes into your vault?
          </h2>
          <p className="mt-1 max-w-[65ch] text-muted-foreground">
            It moves from your wallet into a vault only you own. You can add more or withdraw it all at any time; there is no lockup.
          </p>
        </div>

        <Field>
          <FieldTitle id="asset-label">Funding asset</FieldTitle>
          <div>
            <ToggleGroup
              value={[form.fundingAsset]}
              onValueChange={(v) => v[0] && onAsset(v[0] as string)}
              aria-labelledby="asset-label"
              variant="outline"
              spacing={0}
            >
              {assets.map((a) => (
                <ToggleGroupItem key={a.token} value={a.token} className="min-w-16" data-testid={`asset-${a.symbol}`}>
                  {a.symbol}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </div>
          <FieldDescription>
            Leaders trade XLM against {QUOTE}: their buys spend {QUOTE}, held to your limits. Selling back into your funding asset is an exit, and
            it is never limited.
          </FieldDescription>
          {symbol !== QUOTE && (
            <Alert variant="warning" data-testid="funding-warning">
              <TriangleAlertIcon aria-hidden="true" />
              <AlertTitle>A vault funded with {symbol} skips the leader's buys</AlertTitle>
              <AlertDescription>
                Signals buy with {QUOTE}, and this vault would hold none, so it would copy nothing until you also deposit {QUOTE}. Choose {QUOTE} unless
                you know you need {symbol}.
              </AlertDescription>
            </Alert>
          )}
        </Field>

        {funds.applies && <TestFunds account={account} symbol={symbol} />}

        <Field data-invalid={shown || undefined} className="max-w-sm">
          <FieldLabel htmlFor="deposit-amount">Amount to deposit</FieldLabel>
          <InputGroup>
            <InputGroupInput
              id="deposit-amount"
              name="amount"
              inputMode="decimal"
              autoComplete="off"
              spellCheck={false}
              placeholder="20"
              value={amount}
              onChange={(e) => onAmount(e.target.value)}
              aria-invalid={shown || undefined}
              aria-describedby={`deposit-balance${shown ? " deposit-error" : ""}`}
              className="text-base tabular-nums"
              data-testid="deposit-amount"
            />
            <InputGroupAddon align="inline-end">
              <InputGroupText>{symbol}</InputGroupText>
              {balance !== undefined && balance > 0n && (
                <InputGroupButton onClick={() => onAmount(plainAmount(balance))} aria-label={`Max: use all ${formatToken(balance, "detail")} ${symbol}`}>
                  Max
                </InputGroupButton>
              )}
            </InputGroupAddon>
          </InputGroup>
          <FieldDescription id="deposit-balance" className="tabular-nums">
            {needsFunds ? (
              `Your wallet holds no ${symbol} yet. Get test ${symbol} with the steps above, then enter an amount.`
            ) : balanceError ? (
              `Your wallet balance could not be read: ${balanceError}`
            ) : balance === undefined ? (
              "Reading your wallet balance…"
            ) : (
              `Your wallet holds ${formatToken(balance)} ${symbol}.`
            )}
          </FieldDescription>
          {shown && <FieldError id="deposit-error">{error}</FieldError>}
        </Field>
      </section>

      {symbol !== QUOTE ? null : example ? (
        <WorkedExample example={example} form={form} amount={amount.trim()} symbol={symbol} />
      ) : (
        <p className="rounded-xl border border-dashed p-5 text-sm text-muted-foreground">
          Enter an amount to see what one copied buy could take from it.
        </p>
      )}
    </div>
  );
}
