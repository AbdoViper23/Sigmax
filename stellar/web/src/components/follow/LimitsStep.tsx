import { Field, FieldContent, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldTitle } from "@/components/ui/field";
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from "@/components/ui/input-group";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { PRESETS, type PresetId } from "@/lib/follow";
import type { FormErrors, PolicyForm } from "@/lib/policy";
import { MAX_BAND_PCT, MAX_DAILY_TRADES } from "@/lib/policy";
import { IS_TESTNET } from "@/lib/deployment";

import { LIMITS, limitText } from "./limits";

export type Choice = PresetId | "custom";

/**
 * Step 1: a preset, or "Custom" with every field. A preset shows its values with one plain
 * sentence each; Custom makes them editable and reports out-of-range values without changing them.
 */
export function LimitsStep({
  choice,
  form,
  errors,
  showErrors,
  onChoose,
  onChange,
}: {
  choice: Choice;
  form: PolicyForm;
  errors: FormErrors;
  /** Show every error (after Continue was pressed); otherwise only fields the user has edited. */
  showErrors: boolean;
  onChoose: (c: Choice) => void;
  onChange: (key: keyof PolicyForm, value: string) => void;
}) {
  return (
    <div className="flex flex-col gap-8">
      <section aria-labelledby="preset-title">
        <h2 id="preset-title" className="text-xl font-semibold tracking-tight">
          How closely should your vault copy?
        </h2>
        <p className="mt-1 max-w-[65ch] text-muted-foreground">
          Pick a starting point. Every limit is enforced by your vault contract on Stellar, and you can change them later from your portfolio.
        </p>
        <RadioGroup value={choice} onValueChange={(v) => onChoose(v as Choice)} aria-labelledby="preset-title" className="mt-5 grid gap-3 sm:grid-cols-2">
          {PRESETS.map((p) => (
            <FieldLabel key={p.id} htmlFor={`preset-${p.id}`} className="bg-card">
              <Field orientation="horizontal">
                <FieldContent>
                  <FieldTitle>{p.name}</FieldTitle>
                  <FieldDescription>{p.summary}</FieldDescription>
                  <p className="mt-1 text-sm text-foreground tabular-nums">
                    Up to {limitText("maxTradePct", p.limits)} or {limitText("maxTradeUsd", p.limits)} a trade, {limitText("maxDailyUsd", p.limits)} a day
                  </p>
                </FieldContent>
                <RadioGroupItem value={p.id} id={`preset-${p.id}`} data-testid={`preset-${p.id}`} />
              </Field>
            </FieldLabel>
          ))}
          <FieldLabel htmlFor="preset-custom" className="bg-card">
            <Field orientation="horizontal">
              <FieldContent>
                <FieldTitle>Custom</FieldTitle>
                <FieldDescription>Set each limit yourself. Values outside what the vault accepts are flagged, never changed for you.</FieldDescription>
              </FieldContent>
              <RadioGroupItem value="custom" id="preset-custom" data-testid="preset-custom" />
            </Field>
          </FieldLabel>
        </RadioGroup>
      </section>

      <section aria-labelledby="limits-title">
        <h2 id="limits-title" className="text-xl font-semibold tracking-tight">
          {choice === "custom" ? "Your limits" : "What these limits mean"}
        </h2>
        <p className="mt-1 max-w-[65ch] text-muted-foreground">
          They hold every buy the enclave makes for you. Selling back into your funding asset is never capped, so you can always get out.
        </p>
        {choice === "custom" ? (
          <FieldGroup className="mt-5 grid gap-5 sm:grid-cols-2">
            {LIMITS.map((l) => {
              const error = errors[l.key];
              const shown = !!error && (showErrors || form[l.key].trim() !== "");
              const id = `limit-${l.key}`;
              const range =
                l.key === "bandPct"
                  ? `0.01 to ${MAX_BAND_PCT}`
                  : l.key === "maxDailyTrades"
                    ? `1 to ${MAX_DAILY_TRADES}`
                    : l.key === "maxTradePct"
                      ? "0.01 to 100"
                      : l.key === "days"
                        ? "at least 1"
                        : "above 0";
              return (
                <Field key={l.key} data-invalid={shown || undefined}>
                  <FieldLabel htmlFor={id}>{l.label}</FieldLabel>
                  <InputGroup>
                    {l.unit === "$" && (
                      <InputGroupAddon>
                        <InputGroupText>$</InputGroupText>
                      </InputGroupAddon>
                    )}
                    <InputGroupInput
                      id={id}
                      name={l.key}
                      inputMode={l.inputMode}
                      autoComplete="off"
                      spellCheck={false}
                      value={form[l.key]}
                      onChange={(e) => onChange(l.key, e.target.value)}
                      aria-invalid={shown || undefined}
                      aria-describedby={`${id}-help${shown ? ` ${id}-error` : ""}`}
                      className="tabular-nums"
                    />
                    {l.unit !== "$" && (
                      <InputGroupAddon align="inline-end">
                        <InputGroupText>{l.unit}</InputGroupText>
                      </InputGroupAddon>
                    )}
                  </InputGroup>
                  <FieldDescription id={`${id}-help`}>
                    {l.explain} Allowed: {range}.
                  </FieldDescription>
                  {shown && <FieldError id={`${id}-error`}>{error}</FieldError>}
                </Field>
              );
            })}
          </FieldGroup>
        ) : (
          <dl className="mt-5 grid gap-x-8 gap-y-5 sm:grid-cols-2">
            {LIMITS.map((l) => (
              <div key={l.key} className="grid grid-cols-[1fr_auto] items-baseline gap-x-3 border-t pt-3">
                <dt className="text-sm font-medium">{l.label}</dt>
                <dd className="text-lg font-semibold tabular-nums" data-testid={`value-${l.key}`}>
                  {limitText(l.key, form)}
                </dd>
                <dd className="col-span-2 mt-1 text-sm text-muted-foreground">{l.explain}</dd>
              </div>
            ))}
          </dl>
        )}
        {IS_TESTNET && (
          <p className="mt-5 max-w-[65ch] text-sm text-muted-foreground">
            On Testnet every preset uses the widest price band, {MAX_BAND_PCT}%: the demo pool charges 1% and drifts from the oracle, so a tighter
            band would refuse most copies.
          </p>
        )}
      </section>
    </div>
  );
}
