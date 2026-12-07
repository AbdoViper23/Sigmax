import { ChevronDownIcon, LockKeyholeIcon, RotateCcwIcon, SendIcon } from "lucide-react";
import { useEffect, useId, useState, type FormEvent } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Field, FieldDescription, FieldError, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from "@/components/ui/input-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { deployment } from "@/lib/deployment";
import { formatDateTime, formatRelative, shortAddress } from "@/lib/format";
import { ENTRY_STATE_LABEL, entryStatusDetail, publishErrors, type EntryStatus, type PublishInput, type SentSignal } from "@/lib/studio";
import { cn } from "@/lib/utils";

const ASSETS = Object.keys(deployment.assets);
const ENTRY_PRESETS = ["5", "10", "25", "50"] as const;
const CLOSE_PRESETS = ["25", "50", "75"] as const;

export const initialPublishInput = (): PublishInput => ({
  kind: "entry",
  base: ASSETS.includes("XLM") ? "XLM" : ASSETS[0]!,
  quote: ASSETS.includes("USDC") ? "USDC" : (ASSETS[1] ?? ASSETS[0]!),
  sizePct: "10",
  closeAll: true,
  closePct: "50",
  takeProfit: "",
  stopLoss: "",
  entryRef: "",
});

/** An entry the close picker offers (every entry not yet fully closed), with where it stands. */
export interface PickableEntry {
  signal: SentSignal;
  status: EntryStatus;
}

/**
 * The publish form: entry or close, the pair, the size, and (for entries) the two sealed prices,
 * folded away because the enclave does not act on them yet. Controlled by the page so the sealed
 * preview beside it can mirror it. Errors show after the first submit. Once a signal is published
 * the form is locked until the leader starts another, so one click cannot publish it twice.
 */
export function PublishForm({
  value,
  onChange,
  onPublish,
  entries,
  sentEntries,
  busy,
  disabled,
  disabledReason,
  locked = false,
  onStartAnother,
  preview = false,
}: {
  value: PublishInput;
  onChange: (v: PublishInput) => void;
  onPublish: (v: PublishInput) => void;
  /** Entries that can still be closed, newest first. */
  entries: PickableEntry[];
  /** How many entries this browser sent at all (to tell "none yet" from "all closed"). */
  sentEntries: number;
  busy: boolean;
  disabled: boolean;
  disabledReason?: string;
  /** The last signal is published: nothing here changes until `onStartAnother`. */
  locked?: boolean;
  onStartAnother?: () => void;
  /** A read-only picture of the form (guest studio): its own test id, so it is never taken for the real one. */
  preview?: boolean;
}) {
  const id = useId();
  const [tried, setTried] = useState(false);
  const [pricesOpen, setPricesOpen] = useState(false);
  const errors = publishErrors(value);
  const shown = tried ? errors : {};
  const set = <K extends keyof PublishInput>(k: K, v: PublishInput[K]) => onChange({ ...value, [k]: v });
  const frozen = busy || locked;

  // A close needs an entry: pick the latest open one when switching to close with none chosen.
  useEffect(() => {
    if (value.kind === "close" && !value.entryRef && entries[0]) onChange({ ...value, entryRef: entries[0].signal.commitment });
  }, [value, entries, onChange]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (locked) return;
    setTried(true);
    if (Object.keys(errors).length || busy || disabled) return;
    setTried(false);
    onPublish(value);
  };

  const assetItems = ASSETS.map((a) => ({ label: a, value: a }));
  const isClose = value.kind === "close";
  const hasPrices = !!value.takeProfit.trim() || !!value.stopLoss.trim();
  // Never fold away a price that is set or wrong: it would be sealed unseen.
  const pricesShown = pricesOpen || hasPrices || !!shown.takeProfit || !!shown.stopLoss;

  return (
    <form onSubmit={submit} noValidate aria-labelledby={`${id}-title`} className="flex flex-col gap-6" data-testid={preview ? "publish-form-preview" : "publish-form"} data-locked={locked || undefined}>
      <div className="flex flex-col gap-1">
        <h2 id={`${id}-title`} className="text-base font-semibold">
          Publish a signal
        </h2>
        <p className="text-sm text-muted-foreground">Sealed in this browser, committed from your wallet, copied by every vault that follows you.</p>
      </div>

      {/* A disabled fieldset disables every control inside it at once (locked after a publish). */}
      <fieldset disabled={frozen} className="flex min-w-0 flex-col gap-6">
        <div className="flex flex-col gap-2">
          <span id={`${id}-kind`} className="text-sm font-medium">
            Signal
          </span>
          <ToggleGroup
            aria-labelledby={`${id}-kind`}
            value={[value.kind]}
            onValueChange={(v: string[]) => v[0] && v[0] !== value.kind && onChange({ ...value, kind: v[0] as PublishInput["kind"], closeAll: true })}
            variant="outline"
            spacing={0}
            className="w-full"
            disabled={frozen}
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
            <Select items={assetItems} value={value.base} onValueChange={(v) => v && set("base", v as string)} disabled={frozen}>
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
            <Select items={assetItems} value={value.quote} onValueChange={(v) => v && set("quote", v as string)} disabled={frozen}>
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

        {isClose ? (
          <CloseSize id={id} value={value} set={set} error={shown.closePct} disabled={frozen} />
        ) : (
          <SizeField
            id={`${id}-size`}
            label={`Size: share of each vault's ${value.quote} to spend`}
            value={value.sizePct}
            onChange={(v) => set("sizePct", v)}
            presets={ENTRY_PRESETS}
            error={shown.sizePct}
            disabled={frozen}
            help="Each vault applies this to its own balance, then caps it further with the limits its owner set."
            testId="size-pct"
          />
        )}

        {isClose && (
          <FieldSet className="gap-2" aria-describedby={`${id}-entry-help`} data-testid="entry-picker">
            <FieldLegend variant="label" className="mb-1">
              Closes this entry
            </FieldLegend>
            {entries.length === 0 ? (
              <p className="rounded-lg border border-dashed p-3 text-sm text-muted-foreground" id={`${id}-entry-help`}>
                {sentEntries === 0
                  ? "No entry sent from this browser yet. A close refers to an entry you published here: publish an entry first."
                  : "Every entry sent from this browser is closed. Publish a new entry first."}
              </p>
            ) : (
              <>
                <div className="flex max-h-64 flex-col gap-1.5 overflow-y-auto p-0.5">
                  {entries.slice(0, 8).map(({ signal: h, status }) => {
                    const detail = entryStatusDetail(status);
                    return (
                      <label
                        key={h.commitment}
                        className={cn(
                          "flex cursor-pointer items-center gap-3 rounded-lg border bg-background px-3 py-2.5 text-sm transition-colors has-[:focus-visible]:ring-3 has-[:focus-visible]:ring-ring/50",
                          value.entryRef === h.commitment ? "border-primary/50 bg-accent/60" : "hover:bg-muted/60",
                        )}
                        data-testid="entry-option"
                        data-entry-state={status.state}
                      >
                        <input
                          type="radio"
                          name={`${id}-entry`}
                          value={h.commitment}
                          checked={value.entryRef === h.commitment}
                          onChange={() => set("entryRef", h.commitment)}
                          className="size-4 accent-[var(--primary)]"
                        />
                        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                            <span>
                              Entry <span className="text-muted-foreground">{formatRelative(h.at)}</span>
                            </span>
                            <EntryBadge state={status.state} />
                          </span>
                          <span className="flex flex-wrap justify-between gap-x-3 text-xs text-muted-foreground">
                            <span>{detail}</span>
                            <span className="font-mono" translate="no" title={`${h.commitment}, ${formatDateTime(h.at)}`}>
                              {shortAddress(h.commitment, 6)}
                            </span>
                          </span>
                        </span>
                      </label>
                    );
                  })}
                </div>
                <p className="text-sm text-muted-foreground" id={`${id}-entry-help`}>
                  Open entries sent from this browser. Fully closed ones are not listed.
                </p>
              </>
            )}
            {shown.entryRef && entries.length > 0 && <FieldError>{shown.entryRef}</FieldError>}
          </FieldSet>
        )}

        {!isClose && (
          <Collapsible open={pricesShown} onOpenChange={setPricesOpen} className="rounded-xl border border-primary/25 bg-accent/30">
            <CollapsibleTrigger
              disabled={frozen || hasPrices}
              className="flex w-full items-center gap-2 rounded-xl p-4 text-left text-sm font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-default"
              data-testid="prices-toggle"
            >
              <LockKeyholeIcon className="size-4 shrink-0 text-primary" aria-hidden="true" />
              <span className="flex-1">Add sealed take-profit and stop-loss (not acted on yet)</span>
              {!hasPrices && <ChevronDownIcon className={cn("size-4 shrink-0 transition-transform", pricesShown && "rotate-180")} aria-hidden="true" />}
            </CollapsibleTrigger>
            <CollapsibleContent>
              <FieldSet className="gap-4 px-4 pb-4">
                <FieldLegend className="sr-only">Sealed take-profit and stop-loss, optional</FieldLegend>
                <p className="text-sm text-foreground/80">
                  They travel sealed inside the signal and never reach the chain. The enclave does not act on them yet: today only the entry and
                  your closes are traded, so send a close to exit.
                </p>
                <div className="grid gap-4 sm:grid-cols-2">
                  <PriceField id={`${id}-tp`} label="Take profit" value={value.takeProfit} error={shown.takeProfit} quote={value.quote} base={value.base} onChange={(v) => set("takeProfit", v)} />
                  <PriceField id={`${id}-sl`} label="Stop loss" value={value.stopLoss} error={shown.stopLoss} quote={value.quote} base={value.base} onChange={(v) => set("stopLoss", v)} />
                </div>
              </FieldSet>
            </CollapsibleContent>
          </Collapsible>
        )}
      </fieldset>

      <div className="flex flex-col gap-2">
        {locked ? (
          <>
            <Button type="button" size="lg" className="h-11 w-full text-base" onClick={onStartAnother} data-testid="publish-unlock">
              <RotateCcwIcon data-icon="inline-start" aria-hidden="true" />
              Publish another signal
            </Button>
            <p className="text-sm text-muted-foreground">This signal is published. The form opens again for a new one.</p>
          </>
        ) : (
          <Button type="submit" size="lg" className="h-11 w-full text-base hover:bg-[oklch(0.47_0.12_165)]" disabled={busy || disabled} data-testid="publish-submit">
            {busy ? <Spinner data-icon="inline-start" aria-hidden="true" /> : <SendIcon data-icon="inline-start" aria-hidden="true" />}
            {busy ? "Publishing…" : `Seal and publish ${isClose ? "close" : "entry"}`}
          </Button>
        )}
        {disabled && disabledReason && <p className="text-sm text-muted-foreground">{disabledReason}</p>}
        <p className="text-xs text-muted-foreground">
          Publish from a classic account (address starting with G). Contract accounts (passkey or multisig) are not supported yet.
        </p>
      </div>
    </form>
  );
}

/** Open, Closed or Close skipped, as a quiet chip with a coloured dot. */
export function EntryBadge({ state }: { state: EntryStatus["state"] }) {
  return (
    <Badge variant="outline" className="gap-1.5 bg-background text-foreground" data-testid="entry-status">
      <span
        aria-hidden="true"
        className={cn("size-1.5 rounded-full", state === "open" ? "bg-primary" : state === "closed" ? "bg-muted-foreground" : "bg-warning")}
      />
      {ENTRY_STATE_LABEL[state]}
    </Badge>
  );
}

/** A close sells all of each vault's asset by default; "Partial close" reveals the share. */
function CloseSize({
  id,
  value,
  set,
  error,
  disabled,
}: {
  id: string;
  value: PublishInput;
  set: <K extends keyof PublishInput>(k: K, v: PublishInput[K]) => void;
  error?: string;
  disabled: boolean;
}) {
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-2">
        <span id={`${id}-close-mode`} className="text-sm font-medium">
          How much to sell
        </span>
        <ToggleGroup
          aria-labelledby={`${id}-close-mode`}
          aria-describedby={`${id}-close-help`}
          value={[value.closeAll ? "all" : "partial"]}
          onValueChange={(v: string[]) => v[0] && set("closeAll", v[0] === "all")}
          variant="outline"
          spacing={0}
          className="w-full"
          disabled={disabled}
        >
          <ToggleGroupItem value="all" className="h-10 flex-1 aria-pressed:bg-accent aria-pressed:text-accent-foreground" data-testid="close-all">
            Close all
          </ToggleGroupItem>
          <ToggleGroupItem value="partial" className="h-10 flex-1 aria-pressed:bg-accent aria-pressed:text-accent-foreground" data-testid="close-partial">
            Partial close
          </ToggleGroupItem>
        </ToggleGroup>
        <p id={`${id}-close-help`} className="text-sm text-muted-foreground">
          {value.closeAll
            ? `Each vault sells all of its ${value.base} back into ${value.quote}, as far as the pool's depth allows.`
            : `Each vault sells this share of its ${value.base} and keeps the rest.`}
        </p>
      </div>
      {!value.closeAll && (
        <SizeField
          id={`${id}-close-size`}
          label={`Share of each vault's ${value.base} to sell`}
          value={value.closePct}
          onChange={(v) => set("closePct", v)}
          presets={CLOSE_PRESETS}
          error={error}
          disabled={disabled}
          help="A share too small to trade is skipped, and the vault keeps the whole position."
          testId="close-pct"
        />
      )}
    </div>
  );
}

function SizeField({
  id,
  label,
  value,
  onChange,
  presets,
  error,
  disabled,
  help,
  testId,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  presets: readonly string[];
  error?: string;
  disabled: boolean;
  help: string;
  testId: string;
}) {
  return (
    <Field data-invalid={!!error || undefined}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <div className="flex flex-wrap items-center gap-2">
        <InputGroup className="w-32">
          <InputGroupInput
            id={id}
            inputMode="decimal"
            autoComplete="off"
            spellCheck={false}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            disabled={disabled}
            aria-invalid={!!error || undefined}
            aria-describedby={`${id}-help${error ? ` ${id}-error` : ""}`}
            className="tabular-nums"
            data-testid={testId}
          />
          <InputGroupAddon align="inline-end">
            <InputGroupText>%</InputGroupText>
          </InputGroupAddon>
        </InputGroup>
        <ToggleGroup
          aria-label="Common sizes"
          value={presets.includes(value) ? [value] : []}
          onValueChange={(v: string[]) => v[0] && onChange(v[0])}
          variant="outline"
          size="sm"
          spacing={1}
          disabled={disabled}
        >
          {presets.map((p) => (
            <ToggleGroupItem key={p} value={p} className="tabular-nums aria-pressed:border-primary/50 aria-pressed:bg-accent aria-pressed:text-accent-foreground">
              {p}%
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
      <FieldDescription id={`${id}-help`}>{help}</FieldDescription>
      {error && <FieldError id={`${id}-error`}>{error}</FieldError>}
    </Field>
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
}: {
  id: string;
  label: string;
  value: string;
  error?: string;
  base: string;
  quote: string;
  onChange: (v: string) => void;
}) {
  return (
    <Field data-invalid={!!error || undefined}>
      <FieldLabel htmlFor={id} className="flex flex-wrap items-center gap-2">
        {label}
        <Badge variant="outline" className="bg-background font-normal text-muted-foreground">
          Not acted on yet
        </Badge>
      </FieldLabel>
      <Input
        id={id}
        inputMode="decimal"
        autoComplete="off"
        spellCheck={false}
        placeholder="Not set"
        value={value}
        onChange={(e) => onChange(e.target.value)}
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
