import { PauseIcon, PlayIcon, RefreshCwIcon } from "lucide-react";

import { StatusBadge } from "@/components/sigmax/StatusBadge";
import { Button } from "@/components/ui/button";
import { COPY_TERMS } from "@/lib/copy";
import { chain } from "@/lib/deployment";
import { formatDateTime, formatRelative, toDate } from "@/lib/format";
import { DAY_SECS, delegationState, nowSecs, RENEW_DAYS } from "@/lib/policy";
import { statusHint, statusLabel, statusTone, type VaultStatusKind } from "@/lib/portfolio";
import { qk } from "@/lib/queries";
import type { VaultView } from "@/lib/vault";

import { Figure, Section } from "@/components/sigmax/Section";
import { OwnerOnlyNote } from "./OwnerOnlyNote";
import { TxStatus } from "@/components/sigmax/TxSteps";
import type { TxController } from "@/lib/tx";

/**
 * Whether the vault copies its leader, and the two switches the owner has: pause or resume, and
 * renew the copying period to 30 days from now. The action the status calls for is the primary one.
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

  const togglePause = () =>
    void tx.start({
      action: view.paused ? "resume" : "pause",
      label: view.paused ? "Resume copying" : "Pause copying",
      doneText: view.paused ? "Copying resumed." : "Copying paused. No trade is copied until you resume.",
      send: (signer, source) => chain.invoke(source, signer, view.vault, view.paused ? "unpause" : "pause"),
      invalidate: [qk.vault(view.vault)],
    });

  const renew = () =>
    policy &&
    void tx.start({
      action: "renew",
      label: `Renew for ${RENEW_DAYS} days`,
      doneText: `Copying period renewed: it now ends ${RENEW_DAYS} days from now.`,
      send: (signer, source) => chain.setPolicy(source, signer, view.vault, { ...policy, expiresAt: BigInt(nowSecs() + RENEW_DAYS * DAY_SECS) }),
      invalidate: [qk.vault(view.vault)],
    });

  return (
    <Section id="copying" title="Copying" action={<StatusBadge tone={statusTone[status]}>{statusLabel[status]}</StatusBadge>}>
      <p className="text-sm text-muted-foreground">{statusHint[status]}</p>
      <dl className="grid grid-cols-2 gap-4">
        <Figure label="Trading">{view.paused ? "Paused by the owner" : "On"}</Figure>
        {policy && d ? (
          <Figure label={d.expired ? COPY_TERMS.ended : COPY_TERMS.ends}>
            <time dateTime={toDate(policy.expiresAt).toISOString()} title={formatDateTime(toDate(policy.expiresAt))}>
              {formatRelative(toDate(policy.expiresAt))}
            </time>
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
          Renew moves the end to {RENEW_DAYS} days from now; the copying period already runs at least that long. Set a longer length under Limits.
        </p>
      ) : (
        <p className="text-xs text-muted-foreground">Pausing stops new copies at once. It never locks your funds: withdraw at any time.</p>
      )}
      <TxStatus tx={tx} actions={["pause", "resume", "renew"]} />
    </Section>
  );
}
