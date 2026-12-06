import { LockKeyholeIcon, SendIcon } from "lucide-react";
import { useEffect, useId, useState, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from "@/components/ui/input-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { deployment } from "@/lib/deployment";
import { formatDateTime, formatRelative, shortAddress } from "@/lib/format";
import { publishErrors, type PublishInput, type SentSignal } from "@/lib/studio";
import { cn } from "@/lib/utils";

const ASSETS = Object.keys(deployment.assets);
const SIZE_PRESETS = ["5", "10", "25", "50"] as const;

export const initialPublishInput = (): PublishInput => ({
  kind: "entry",
  base: ASSETS.includes("XLM") ? "XLM" : ASSETS[0]!,
  quote: ASSETS.includes("USDC") ? "USDC" : (ASSETS[1] ?? ASSETS[0]!),
  sizePct: "10",
  takeProfit: "",
  stopLoss: "",
  entryRef: "",
});

/**
 * The publish form: entry or close, the pair, the size, and the two sealed prices. Controlled by
 * the page so the sealed preview beside it can mirror it. Errors show after the first submit, so
 * nobody is scolded before they type.
 */
export function PublishForm({
  value,
  onChange,
  onPublish,
  history,
  busy,
  disabled,
  disabledReason,
}: {
  value: PublishInput;
  onChange: (v: PublishInput) => void;
  onPublish: (v: PublishInput) => void;
  history: SentSignal[];
  busy: boolean;
  disabled: boolean;
  disabledReason?: string;
}) {
  const id = useId();
  const [tried, setTried] = useState(false);
  const errors = publishErrors(value);
  const shown = tried ? errors : {};
  const entries = history.filter((h) => h.kind === "entry");
  const set = <K extends keyof PublishInput>(k: K, v: PublishInput[K]) => onChange({ ...value, [k]: v });

  // A close needs an entry: pick the latest one when switching to close with none chosen.
  useEffect(() => {
    if (value.kind === "close" && !value.entryRef && entries[0]) onChange({ ...value, entryRef: entries[0].commitment });
  }, [value, entries, onChange]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (Object.keys(errors).length || busy || disabled) return;
    setTried(false);
    onPublish(value);
  };

  const assetItems = ASSETS.map((a) => ({ label: a, value: a }));
  const isClose = value.kind === "close";

  return (
    <form onSubmit={submit} noValidate aria-labelledby={`${id}-title`} className="flex flex-col gap-6" data-testid="publish-form">
      <div className="flex flex-col gap-1">
        <h2 id={`${id}-title`} className="text-xl font-semibold tracking-tight">
          Publish a signal
        </h2>
        <p className="text-sm text-muted-foreground">Sealed in this browser, committed from your wallet, copied by every vault that follows you.</p>
      </div>

      <div className="flex flex-col gap-2">
        <span id={`${id}-kind`} className="text-sm font-medium">
          Signal
        </span>
        <ToggleGroup
          aria-labelledby={`${id}-kind`}
          value={[value.kind]}
          onValueChange={(v: string[]) => v[0] && set("kind", v[0] as PublishInput["kind"])}
          variant="outline"
          spacing={0}
          className="w-full"
          disabled={busy}
        >
          <ToggleGroupItem value="entry" className="h-10 flex-1 aria-pressed:bg-accent aria-pressed:text-accent-foreground" data-testid="kind-entry">
            Entry: buy
          </ToggleGroupItem>
          <ToggleGroupItem value="close" className="h-10 flex-1 aria-pressed:bg-accent aria-pressed:text-accent-foreground" data-testid="kind-close">
            Close: sell
          </ToggleGroupItem>
        </ToggleGroup>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field data-invalid={!!shown.base || undefined}>
          <FieldLabel id={`${id}-base-label`}>Asset traded</FieldLabel>
          <Select items={assetItems} value={value.base} onValueChange={(v) => v && set("base", v as string)} disabled={busy}>
            <SelectTrigger className="w-full" aria-labelledby={`${id}-base-label`} data-testid="base-asset">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {assetItems.map((a) => (
                <SelectItem key={a.value} value={a.value}>
                  {a.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Field data-invalid={!!shown.quote || undefined}>
          <FieldLabel id={`${id}-quote-label`}>Funding asset</FieldLabel>
          <Select items={assetItems} value={value.quote} onValueChange={(v) => v && set("quote", v as string)} disabled={busy}>
            <SelectTrigger
              className="w-full"
              aria-labelledby={`${id}-quote-label`}
              aria-invalid={!!shown.quote || undefined}
              aria-describedby={shown.quote ? `${id}-quote-error` : undefined}
              data-testid="quote-asset"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {assetItems.map((a) => (
                <SelectItem key={a.value} value={a.value}>
                  {a.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {shown.quote && <FieldError id={`${id}-quote-error`}>{shown.quote}</FieldError>}
        </Field>
      </div>

      <Field data-invalid={!!shown.sizePct || undefined}>
        <FieldLabel htmlFor={`${id}-size`}>{isClose ? `Size: share of each vault's ${value.base} to sell` : `Size: share of each vault's ${value.quote} to spend`}</FieldLabel>
        <div className="flex flex-wrap items-center gap-2">
          <InputGroup className="w-32">
            <InputGroupInput
              id={`${id}-size`}
              inputMode="decimal"
              autoComplete="off"
              value={value.sizePct}
              onChange={(e) => set("sizePct", e.target.value)}
              disabled={busy}
              aria-invalid={!!shown.sizePct || undefined}
              aria-describedby={`${id}-size-help${shown.sizePct ? ` ${id}-size-error` : ""}`}
              className="tabular-nums"
              data-testid="size-pct"
            />
            <InputGroupAddon align="inline-end">
              <InputGroupText>%</InputGroupText>
            </InputGroupAddon>
          </InputGroup>
          <div className="flex gap-1.5" role="group" aria-label="Common sizes">
            {SIZE_PRESETS.map((p) => (
              <Button
                key={p}
                type="button"
                variant="outline"
                size="sm"
                aria-pressed={value.sizePct === p}
                onClick={() => set("sizePct", p)}
                disabled={busy}
                className={cn("tabular-nums", value.sizePct === p && "border-primary/50 bg-accent text-accent-foreground")}
              >
                {p}%
              </Button>
            ))}
          </div>
        </div>
        <FieldDescription id={`${id}-size-help`}>
          Each vault applies this to its own balance, then caps it further with the limits its owner set.
        </FieldDescription>
        {shown.sizePct && <FieldError id={`${id}-size-error`}>{shown.sizePct}</FieldError>}
      </Field>

      {isClose && (
        <fieldset className="flex flex-col gap-2" aria-describedby={`${id}-entry-help`} data-testid="entry-picker">
          <legend className="mb-2 text-sm font-medium">Closes this entry</legend>
          {entries.length === 0 ? (
            <p className="rounded-lg border border-dashed p-3 text-sm text-muted-foreground" id={`${id}-entry-help`}>
              No entry sent from this browser yet. A close refers to an entry you published here: publish an entry first.
            </p>
          ) : (
            <>
              <div className="flex max-h-56 flex-col gap-1.5 overflow-y-auto p-0.5">
                {entries.slice(0, 8).map((h) => (
                  <label
                    key={h.commitment}
                    className={cn(
                      "flex cursor-pointer items-center gap-3 rounded-lg border bg-background px-3 py-2.5 text-sm transition-colors has-[:focus-visible]:ring-3 has-[:focus-visible]:ring-ring/50",
                      value.entryRef === h.commitment ? "border-primary/50 bg-accent/60" : "hover:bg-muted/60",
                    )}
                  >
                    <input
                      type="radio"
                      name={`${id}-entry`}
                      value={h.commitment}
                      checked={value.entryRef === h.commitment}
                      onChange={() => set("entryRef", h.commitment)}
                      disabled={busy}
                      className="size-4 accent-[var(--primary)]"
                    />
                    <span className="flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-3">
                      <span>
                        Entry <span className="text-muted-foreground">{formatRelative(h.at)}</span>
                      </span>
                      <span className="font-mono text-xs text-muted-foreground" translate="no" title={`${h.commitment}, ${formatDateTime(h.at)}`}>
                        {shortAddress(h.commitment, 6)}
                      </span>
                    </span>
                  </label>
                ))}
              </div>
              <p className="text-sm text-muted-foreground" id={`${id}-entry-help`}>
                Entries sent from this browser. Only their commitments are kept here, never what they contained.
              </p>
            </>
          )}
          {shown.entryRef && entries.length > 0 && <FieldError>{shown.entryRef}</FieldError>}
        </fieldset>
      )}

      <fieldset className="flex flex-col gap-4 rounded-xl border border-primary/25 bg-accent/30 p-4">
        <legend className="sr-only">Sealed prices (optional)</legend>
        <div className="flex items-start gap-2 text-sm">
          <LockKeyholeIcon className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
          <p>
            <span className="font-medium">Sealed prices, optional.</span>{" "}
            <span className="text-foreground/80">
              They travel encrypted inside the signal and never reach the chain. The enclave acts on them in a later release; today only
              the entry or close is traded.
            </span>
          </p>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <PriceField id={`${id}-tp`} label="Take profit" value={value.takeProfit} error={shown.takeProfit} quote={value.quote} base={value.base} onChange={(v) => set("takeProfit", v)} busy={busy} />
          <PriceField id={`${id}-sl`} label="Stop loss" value={value.stopLoss} error={shown.stopLoss} quote={value.quote} base={value.base} onChange={(v) => set("stopLoss", v)} busy={busy} />
        </div>
      </fieldset>

      <div className="flex flex-col gap-2">
        <Button type="submit" size="lg" className="h-11 w-full text-base hover:bg-[oklch(0.47_0.12_165)]" disabled={busy || disabled} data-testid="publish-submit">
          {busy ? <Spinner data-icon="inline-start" aria-hidden="true" /> : <SendIcon data-icon="inline-start" aria-hidden="true" />}
          {busy ? "Publishing…" : `Seal and publish ${isClose ? "close" : "entry"}`}
        </Button>
        {disabled && disabledReason && <p className="text-sm text-muted-foreground">{disabledReason}</p>}
        <p className="text-xs text-muted-foreground">
          Publish from a classic G… account. Signals from contract accounts (passkey or multisig wallets) are not supported yet.
        </p>
      </div>
    </form>
  );
}

function PriceField({
  id,
  label,
  value,
  error,
  base,
  quote,
  onChange,
  busy,
}: {
  id: string;
  label: string;
  value: string;
  error?: string;
  base: string;
  quote: string;
  onChange: (v: string) => void;
  busy: boolean;
}) {
  return (
    <Field data-invalid={!!error || undefined}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Input
        id={id}
        inputMode="decimal"
        autoComplete="off"
        spellCheck={false}
        placeholder="Not set"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        disabled={busy}
        aria-invalid={!!error || undefined}
        aria-describedby={`${id}-unit${error ? ` ${id}-error` : ""}`}
        className="bg-background tabular-nums"
      />
      <FieldDescription id={`${id}-unit`}>
        {quote} per {base}
      </FieldDescription>
      {error && <FieldError id={`${id}-error`}>{error}</FieldError>}
    </Field>
  );
}
