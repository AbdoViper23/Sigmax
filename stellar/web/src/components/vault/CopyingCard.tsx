import { ChevronDownIcon, PauseIcon, PlayIcon, RefreshCwIcon, TriangleAlertIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { Hint } from "@/components/sigmax/Hint";
import { Figure, Section } from "@/components/sigmax/Section";
import { TxStatus } from "@/components/sigmax/TxSteps";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { COPY_TERMS } from "@/lib/copy";
import { chain, symbolFor } from "@/lib/deployment";
import { formatRelative, toDate } from "@/lib/format";
import { DAY_SECS, delegationState, RENEW_DAYS } from "@/lib/policy";
import { formatDateTimeZone, renewal, statusHint, statusMore, viewAssets, type VaultStatusKind } from "@/lib/portfolio";
import { qk } from "@/lib/queries";
import type { TxController } from "@/lib/tx";
import type { VaultView } from "@/lib/vault";

import { OwnerOnlyNote } from "./OwnerOnlyNote";

/**
 * Whether the vault copies its leader, and the two switches the owner has: pause or resume, and
 * renew the copying period to 30 days from now. The action the status calls for is the primary one.
 * The end of the copying period is an absolute date in the reader's time zone; a renewal shows the
 * old and the new end side by side. Owner layout only (the read-only summary covers visitors).
 */
export function CopyingCard({
  view,
  status,
  isOwner,
  ownerReason,
  tx,
}: {
  view: VaultView;
  status: VaultStatusKind;
  isOwner: boolean;
  ownerReason: string | null;
  tx: TxController;
}) {
  const policy = view.state?.policy;
  const d = policy ? delegationState(policy.expiresAt) : null;
  const renewNeeded = status === "expired" || status === "ending";
  const runsLong = !!d && d.secsLeft >= RENEW_DAYS * DAY_SECS;
  const off = !isOwner || tx.busy;
  const [renewed, setRenewed] = useState<{ from: bigint; to: bigint } | null>(null);

  const togglePause = () =>
    void tx.start({
      action: view.paused ? "resume" : "pause",
      label: view.paused ? "Resume copying" : "Pause copying",
      doneText: view.paused ? "Copying resumed." : "Copying paused. No trade is copied until you resume.",
      send: (signer, source) => chain.invoke(source, signer, view.vault, view.paused ? "unpause" : "pause"),
      invalidate: [qk.vault(view.vault)],
    });

  const renew = () => {
    if (!policy) return;
    // One value for the transaction and for what the page says about it.
    const r = renewal(policy.expiresAt, RENEW_DAYS);
    const newEnd = formatDateTimeZone(toDate(r.to));
    setRenewed(r);
    void tx.start({
      action: "renew",
      label: `Renew until ${newEnd}`,
      doneText: `Copying period renewed: it now ends ${newEnd}.`,
      send: (signer, source) => chain.setPolicy(source, signer, view.vault, { ...policy, expiresAt: r.to }),
      invalidate: [qk.vault(view.vault)],
    });
  };
  const showReceipt = renewed && tx.run?.action === "renew" && tx.run.phase === "confirmed";

  return (
    <Section id="copying" title="Copying" hint={copyingHint(status, true)}>
      <p className="text-sm text-muted-foreground">{statusHint[status]}</p>
      <dl>
        {policy && d ? (
          <Figure label={d.expired ? COPY_TERMS.ended : COPY_TERMS.ends}>
            <EndDate at={policy.expiresAt} testId="copying-ends" />
          </Figure>
        ) : (
          <Figure label={COPY_TERMS.period}>Could not be read</Figure>
        )}
      </dl>
      <div className="flex flex-col gap-2">
        <Button variant={view.paused ? "default" : "outline"} onClick={togglePause} disabled={off} data-testid="pause-toggle">
          {view.paused ? <PlayIcon data-icon="inline-start" aria-hidden="true" /> : <PauseIcon data-icon="inline-start" aria-hidden="true" />}
          {view.paused ? "Resume copying" : "Pause copying"}
        </Button>
        {policy && (
          <Button variant={renewNeeded && !view.paused ? "default" : "outline"} onClick={renew} disabled={off || runsLong} data-testid="renew">
            <RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
            Renew for {RENEW_DAYS} days
          </Button>
        )}
      </div>
      {!isOwner && ownerReason ? (
        <OwnerOnlyNote>{ownerReason}</OwnerOnlyNote>
      ) : runsLong && policy ? (
        <p className="text-xs text-muted-foreground">
          Renew moves the end to {RENEW_DAYS} days from now; the copying period already runs at least that long. Set a longer period under Limits.
        </p>
      ) : (
        <p className="text-xs text-muted-foreground">Pausing stops new copies at once. It never locks your funds: withdraw at any time.</p>
      )}
      <TxStatus tx={tx} actions={["pause", "resume", "renew"]} />
      {showReceipt && (
        <dl className="grid grid-cols-2 gap-3 rounded-lg border bg-muted/40 p-3" data-testid="renew-receipt">
          <Figure label="Old end">
            <EndDate at={renewed.from} relative={false} />
          </Figure>
          <Figure label="New end">
            <EndDate at={renewed.to} relative={false} testId="renew-new-end" />
          </Figure>
        </dl>
      )}
      <GettingBack view={view} status={status} />
    </Section>
  );
}

/**
 * What to do about the status, as a hint beside the Copying heading, when there is something to do.
 * `manage`: the owner's layout; visitors are not told to renew (only the owner can).
 */
export function copyingHint(status: VaultStatusKind, manage: boolean): ReactNode {
  const more = statusMore[status];
  if (!more || (!manage && (status === "expired" || status === "ending"))) return null;
  return <Hint label="copying">{more}</Hint>;
}

/** An end date: absolute with its time zone, then how far away it is. */
export function EndDate({ at, relative = true, testId }: { at: bigint; relative?: boolean; testId?: string }) {
  const date = toDate(at);
  return (
    <span className="flex flex-col">
      <time dateTime={date.toISOString()} data-testid={testId}>
        {formatDateTimeZone(date)}
      </time>
      {relative && <span className="text-xs font-normal text-muted-foreground">{formatRelative(date)}</span>}
    </span>
  );
}

/**
 * How the vault's money gets back into the funding asset. The contract copies a close (a sell into
 * the funding asset) whatever the buy limits say, but, like any trade, not while the vault is paused
 * or its copying period has ended. The owner can always withdraw any asset.
 */
function GettingBack({ view, status }: { view: VaultView; status: VaultStatusKind }) {
  const policy = view.state?.policy;
  if (!policy) return null;
  const funding = symbolFor(policy.fundingAsset);
  const others = viewAssets(view).filter((a) => a.token !== policy.fundingAsset);
  const holding = others.filter((a) => (view.balances[a.token] ?? 0n) > 0n).map((a) => a.symbol);
  const otherNames = (holding.length ? holding : others.map((a) => a.symbol)).join(" or ") || "the other asset";
  const stopped = view.paused || status === "expired";

  if (stopped && holding.length > 0) {
    return (
      <Alert variant="warning" role="none" data-testid="getting-back">
        <TriangleAlertIcon aria-hidden="true" />
        <AlertTitle>Getting back to {funding}</AlertTitle>
        <AlertDescription>
          <p>
            The vault holds {otherNames}. While copying is {view.paused ? "paused" : "over"}, the leader&apos;s close is not copied either, so nothing sells it
            back. {view.paused ? "Resume copying" : "Renew"} before the leader closes, or withdraw the {otherNames} and sell it in your wallet.
          </p>
        </AlertDescription>
      </Alert>
    );
  }
  // Folded, but mounted (found by in-page search): the explanation is there when asked for.
  return (
    <Collapsible className="border-t pt-3" data-testid="getting-back">
      <CollapsibleTrigger className="group flex w-full items-center justify-between gap-3 rounded-md text-left text-sm font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring">
        Getting back to {funding}
        <ChevronDownIcon className="size-4 text-muted-foreground transition-transform group-data-[panel-open]:rotate-180 motion-reduce:transition-none" aria-hidden="true" />
      </CollapsibleTrigger>
      <CollapsibleContent hiddenUntilFound>
        <p className="pt-2 text-xs text-muted-foreground">
          When the leader closes, your vault sells its {otherNames} back into {funding}. {COPY_TERMS.sellBack}, even when your buy limits are used up. A close is
          not copied while copying is paused or over; you can always use Exit now under Open trades: withdraw the {otherNames} and sell it from your wallet.
        </p>
      </CollapsibleContent>
    </Collapsible>
  );
}
