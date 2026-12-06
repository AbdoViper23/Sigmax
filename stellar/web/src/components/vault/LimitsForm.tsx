import type { AssetConfig, Policy } from "@sigmax/stellar-client";
import { useId } from "react";

import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from "@/components/ui/input-group";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { LIMIT_LABELS } from "@/lib/copy";
import { IS_TESTNET } from "@/lib/deployment";
import { formatDateTime, toDate } from "@/lib/format";
import { MAX_BAND_PCT, MAX_DAILY_TRADES, type FormErrors, type PolicyForm } from "@/lib/policy";

/**
 * The vault's limits as a form: every field of `PolicyForm`, each with one plain sentence that
 * says what it limits and an analogy from exchanges where one exists. Values stay strings, so a bad
 * entry is reported (`policyErrors`) and never coerced.
 */
export function LimitsForm({
  form,
  onChange,
  errors,
  assets,
  base,
  disabled,
}: {
  form: PolicyForm;
  onChange: (f: PolicyForm) => void;
  errors: FormErrors;
  assets: AssetConfig[];
  /** The policy being edited: the length field may then stay empty to keep the end date. */
  base?: Policy;
  disabled?: boolean;
}) {
  const id = useId();
  const set = (k: keyof PolicyForm) => (e: React.ChangeEvent<HTMLInputElement>) => onChange({ ...form, [k]: e.target.value });
  const funding = assets.find((a) => a.token === form.fundingAsset)?.symbol ?? "the funding asset";
  const expired = !!base && base.expiresAt <= BigInt(Math.floor(Date.now() / 1000));

  const text = (k: keyof PolicyForm, label: string, hint: React.ReactNode, opts: { unit?: string; prefix?: string; inputMode?: "decimal" | "numeric"; placeholder?: string; mono?: boolean } = {}) => {
    const fid = `${id}-${k}`;
    const err = errors[k];
    const describedBy = `${fid}-hint${err ? ` ${fid}-error` : ""}`;
    const common = {
      id: fid,
      name: k,
      value: form[k],
      onChange: set(k),
      disabled,
      inputMode: opts.inputMode,
      autoComplete: "off",
      spellCheck: false,
      placeholder: opts.placeholder,
      "aria-invalid": err ? true : undefined,
      "aria-describedby": describedBy,
    } as const;
    return (
      <Field data-invalid={err ? true : undefined}>
        <FieldLabel htmlFor={fid}>{label}</FieldLabel>
        {opts.unit || opts.prefix ? (
          <InputGroup>
            {opts.prefix && (
              <InputGroupAddon>
                <InputGroupText>{opts.prefix}</InputGroupText>
              </InputGroupAddon>
            )}
            <InputGroupInput {...common} className="tabular-nums" />
            {opts.unit && (
              <InputGroupAddon align="inline-end">
                <InputGroupText>{opts.unit}</InputGroupText>
              </InputGroupAddon>
            )}
          </InputGroup>
        ) : (
          <Input {...common} className={opts.mono ? "font-mono text-sm" : "tabular-nums"} />
        )}
        <FieldDescription id={`${fid}-hint`}>{hint}</FieldDescription>
        {err && <FieldError id={`${fid}-error`}>{err}</FieldError>}
      </Field>
    );
  };

  return (
    <FieldGroup className="gap-6">
      {text("leader", "Leader to follow", "The Stellar account whose signals this vault copies. A new leader takes effect from their next signal.", {
        placeholder: "G…",
        mono: true,
      })}

      <Field data-invalid={errors.fundingAsset ? true : undefined}>
        <FieldLabel id={`${id}-funding-label`}>Funding asset</FieldLabel>
        <div>
          <ToggleGroup
            aria-labelledby={`${id}-funding-label`}
            aria-describedby={`${id}-funding-hint`}
            variant="outline"
            spacing={0}
            value={[form.fundingAsset]}
            onValueChange={(v) => v[0] && onChange({ ...form, fundingAsset: v[0] as string })}
            disabled={disabled}
          >
            {assets.map((a) => (
              <ToggleGroupItem key={a.token} value={a.token} className="min-w-16">
                {a.symbol}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>
        <FieldDescription id={`${id}-funding-hint`}>
          What you fund the vault with. A trade back into {funding} is an exit: the limits below never limit an exit, so a close can leave a
          position in full.
        </FieldDescription>
        {errors.fundingAsset && <FieldError>{errors.fundingAsset}</FieldError>}
      </Field>

      <div className="grid gap-6 md:grid-cols-2">
        {text("maxTradePct", LIMIT_LABELS.maxTradePct, "The most of the vault's balance one copied buy may spend, like a fixed ratio on an exchange.", {
          unit: "%",
          inputMode: "decimal",
        })}
        {text("maxTradeUsd", LIMIT_LABELS.maxTradeUsd, "A dollar ceiling on any single copied buy, like an amount per order.", {
          prefix: "$",
          inputMode: "decimal",
        })}
        {text("maxDailyUsd", LIMIT_LABELS.maxDailyUsd, "What all copied buys may add up to in any rolling 24 hours.", {
          prefix: "$",
          inputMode: "decimal",
        })}
        {text("maxDailyTrades", LIMIT_LABELS.maxDailyTrades, `How many buys the vault may copy in any rolling 24 hours, from 1 to ${MAX_DAILY_TRADES}.`, {
          unit: "trades",
          inputMode: "numeric",
        })}
        {text(
          "bandPct",
          LIMIT_LABELS.bandPct,
          `How far below the Reflector price a copied trade may fill, pool fee included: the most one trade can lose to a pushed price. At most ${MAX_BAND_PCT}%.${IS_TESTNET ? " The Testnet pool charges 1%." : ""}`,
          { unit: "%", inputMode: "decimal" },
        )}
        {text(
          "days",
          LIMIT_LABELS.days,
          base
            ? expired
              ? "The copying period has ended. Enter how many days from now the enclave may trade again."
              : `Leave empty to keep the current end, ${formatDateTime(toDate(base.expiresAt))}. A number moves it to that many days from now.`
            : "How many days the enclave may trade this vault before you renew.",
          { unit: "days", inputMode: "numeric", placeholder: base && !expired ? "Keep current end" : undefined },
        )}
      </div>
    </FieldGroup>
  );
}
