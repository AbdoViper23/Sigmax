import { ChevronDownIcon, LockKeyholeIcon, RotateCcwIcon, SendIcon } from "lucide-react";
import { useId, useState, type FormEvent, type ReactNode } from "react";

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
import { formatDateTime, formatRelative } from "@/lib/format";
import { CLOSE_LIMITS, closeOutcomeLine, publishErrors, sizeBpsOf, type PairPosition, type PublishInput } from "@/lib/studio";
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
});

/**
 * The publish form: entry or close, the pair, the size, and (for entries) the two sealed prices,
 * folded away because the enclave does not act on them yet. A close never names an entry: each
 * vault sells its share of everything it holds of the asset, so it can be sent from any browser.
 * Controlled by the page so the sealed preview beside it can mirror it. Errors show after the
 * first submit. Once a signal is published the form is locked until the leader starts another, so
 * one click cannot publish it twice.
 */
export function PublishForm({
  value,
  onChange,
  onPublish,
  position,
  busy,
  disabled,
  disabledReason,
  locked = false,
  onStartAnother,
  preview = false,
  aside,
}: {
  value: PublishInput;
  onChange: (v: PublishInput) => void;
  onPublish: (v: PublishInput) => void;
  /** For a close: who holds the asset now and how the last close went (absent in the guest preview). */
  position?: PairPosition;
  busy: boolean;
  disabled: boolean;
  disabledReason?: string;
  /** The last signal is published: nothing here changes until `onStartAnother`. */
  locked?: boolean;
  onStartAnother?: () => void;
  /** A read-only picture of the form (guest studio): its own test id, so it is never taken for the real one. */
  preview?: boolean;
  /** Beside the title, outside the heading (for example who publishes). */
  aside?: ReactNode;
}) {
  const id = useId();
  const [tried, setTried] = useState(false);
  const [pricesOpen, setPricesOpen] = useState(false);
  const errors = publishErrors(value);
  const shown = tried ? errors : {};
  const set = <K extends keyof PublishInput>(k: K, v: PublishInput[K]) => onChange({ ...value, [k]: v });
  const frozen = busy || locked;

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
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <h2 id={`${id}-title`} className="text-base font-semibold">
            Publish a signal
          </h2>
          {aside}
        </div>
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
            <ToggleGroupItem value="entry" className="h-10 flex-1" data-testid="kind-entry">
              Entry: buy {value.base}
            </ToggleGroupItem>
            <ToggleGroupItem value="close" className="h-10 flex-1" data-testid="kind-close">
              Close: sell back {value.base}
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

        {isClose && position && <ClosePosition symbol={value.base} position={position} />}

        {!isClose && (
          <Collapsible open={pricesShown} onOpenChange={setPricesOpen} className="rounded-xl border border-primary/25 bg-accent/30">
            <CollapsibleTrigger
              disabled={frozen || hasPrices}
              className="flex w-full items-center gap-2 rounded-xl p-4 text-left text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-default"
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
          <Button type="submit" size="lg" className="h-11 w-full text-base hover:bg-primary-hover" disabled={busy || disabled} data-testid="publish-submit">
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

/**
 * Where followers stand in this asset before a close: how many follower vaults hold it now (the
 * relay's snapshot; hidden when the relay does not say), and how the last close from this browser
 * went. True whichever browser or entry bought the asset.
 */
function ClosePosition({ symbol, position }: { symbol: string; position: PairPosition }) {
  const { vaultsHolding, updating, lastClose, closing, openTrade } = position;
  const outcome = lastClose && closeOutcomeLine(lastClose);
  if (vaultsHolding === null && !lastClose && !closing && !openTrade) return null;
  return (
    <div className="flex flex-col gap-2 rounded-lg border bg-muted/40 p-3 text-sm" data-testid="close-position">
      {openTrade && (
        <p data-testid="close-open-trade">
          You have an open {symbol} trade: to sell all of it, use{" "}
          <a href="#open-trades-title" className="font-medium underline underline-offset-4">
            Close now under Open trades
          </a>
          . This form also sends partial closes.
        </p>
      )}
      <dl className="grid gap-2">
        {vaultsHolding !== null && (
          <div className="flex flex-wrap items-baseline justify-between gap-x-3" data-testid="holding-count">
            <dt className="text-muted-foreground">Followers&apos; vaults holding {symbol}</dt>
            <dd className="font-medium tabular-nums">
              {updating ? (
                <span className="inline-flex items-center gap-1.5 font-normal text-muted-foreground">
                  <Spinner className="size-3" aria-hidden="true" />
                  Updating…
                </span>
              ) : (
                vaultsHolding.toLocaleString("en-US")
              )}
            </dd>
          </div>
        )}
        {closing ? (
          <div className="flex flex-wrap items-baseline justify-between gap-x-3" data-testid="last-close" data-running="">
            <dt className="text-muted-foreground">This close</dt>
            <dd className="inline-flex items-center gap-1.5">
              <Spinner className="size-3" aria-hidden="true" />
              Copying into vaults…
            </dd>
          </div>
        ) : (
          lastClose && (
            <div className="flex flex-wrap items-baseline justify-between gap-x-3" data-testid="last-close">
              <dt className="text-muted-foreground">Last close from this browser</dt>
              <dd>
                <time dateTime={new Date(lastClose.at).toISOString()} title={formatDateTime(lastClose.at)}>
                  {formatRelative(lastClose.at)}
                </time>
                {": "}
                {outcome ?? "its outcome was not seen here"}
              </dd>
            </div>
          )
        )}
      </dl>
      {vaultsHolding === 0 && !updating && (
        <p className="text-muted-foreground">At the relay&apos;s last read, no vault that follows you held {symbol}.</p>
      )}
    </div>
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
          <ToggleGroupItem value="all" className="h-10 flex-1" data-testid="close-all">
            Close all
          </ToggleGroupItem>
          <ToggleGroupItem value="partial" className="h-10 flex-1" data-testid="close-partial">
            Partial close
          </ToggleGroupItem>
        </ToggleGroup>
        <p id={`${id}-close-help`} className="text-sm text-muted-foreground" data-testid="close-help">
          <span className="text-foreground">
            Each vault sells {closeShare(value)} of all the {value.base} it holds, including what earlier entries bought.
          </span>{" "}
          {value.closeAll
            ? `It goes back into ${value.quote}, as far as the pool's depth allows. ${CLOSE_LIMITS}`
            : `It goes back into ${value.quote}, and the vault keeps the rest. ${CLOSE_LIMITS}`}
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

/** "100%" for a full close; the partial share as typed when valid, else "the chosen share". */
function closeShare(v: PublishInput): string {
  if (v.closeAll) return "100%";
  const bps = sizeBpsOf(v.closePct);
  return bps === null ? "the chosen share" : `${v.closePct.trim()}%`;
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
            <ToggleGroupItem key={p} value={p} className="tabular-nums">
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
