import { ChevronDownIcon, ShieldAlertIcon } from "lucide-react";
import { useId, useState } from "react";

import { Address } from "@/components/sigmax/Address";
import { Figure, Section } from "@/components/sigmax/Section";
import { StatusBadge } from "@/components/sigmax/StatusBadge";
import { TxStatus } from "@/components/sigmax/TxSteps";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { chain } from "@/lib/deployment";
import { shortAddress } from "@/lib/format";
import { newOwnerError } from "@/lib/portfolio";
import { qk } from "@/lib/queries";
import type { TxController } from "@/lib/tx";
import { cn } from "@/lib/utils";
import type { VaultView } from "@/lib/vault";

import { OwnerOnlyNote } from "./OwnerOnlyNote";

/** Said wherever the owner can hand the vault over: the scam this guards against. */
export const NEVER_ASKS = "Sigmax will never ask you to change owner";

/**
 * Who owns the vault, and the two-step handover: the owner proposes an account, that account
 * accepts from its own wallet (see `AcceptOwnership`). The proposal form stays folded behind
 * "Transfer this vault", and a proposal is signed only after a confirmation dialog that repeats
 * the full address and warns that Sigmax never asks for this. Owner layout only.
 */
export function OwnershipCard({
  view,
  me,
  isOwner,
  ownerReason,
  pending,
  tx,
}: {
  view: VaultView;
  me: string | null;
  isOwner: boolean;
  ownerReason: string | null;
  /** The proposed owner; null when none; undefined when the vault cannot say (an older version). */
  pending: string | null | undefined;
  tx: TxController;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [tried, setTried] = useState(false);
  const [confirming, setConfirming] = useState<string | null>(null);
  const error = newOwnerError(text, view.owner, pending ?? null);
  const empty = text.trim() === "";
  const shownError = error ?? (tried && empty ? "Enter the new owner's account address." : null);

  /** Checks the address, then asks for confirmation; nothing is signed yet. */
  const review = (e: React.FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (!isOwner || tx.busy || error || empty) return;
    setConfirming(text.trim());
  };

  const propose = () => {
    const next = confirming;
    setConfirming(null);
    if (!next || !isOwner || tx.busy) return;
    void tx.start({
      action: "propose",
      label: `Propose ${shortAddress(next)} as the new owner`,
      doneText: `${shortAddress(next)} is now the proposed owner. Nothing changes until they accept from their own wallet.`,
      send: (signer, source) => chain.proposeOwner(source, signer, view.vault, next),
      invalidate: [qk.pendingOwner(view.vault)],
      onConfirmed: () => {
        setText("");
        setTried(false);
        setOpen(false);
      },
    });
  };

  const cancel = () =>
    void tx.start({
      action: "cancel",
      label: "Cancel the handover",
      doneText: "Handover cancelled. You stay the only owner.",
      send: (signer, source) => chain.cancelOwner(source, signer, view.vault),
      invalidate: [qk.pendingOwner(view.vault)],
    });

  const fid = `${id}-new-owner`;
  return (
    <Section
      id="ownership"
      title="Ownership"
      description="The owner is the only account that can withdraw, pause or change the limits."
      // Beside the title from sm up; on phones under it, so the description keeps the card's width.
      action={
        pending ? (
          <StatusBadge tone="info" className="max-sm:hidden">
            Handover pending
          </StatusBadge>
        ) : undefined
      }
    >
      {pending && (
        <StatusBadge tone="info" className="-mt-2 self-start sm:hidden">
          Handover pending
        </StatusBadge>
      )}
      <dl className="grid gap-4 sm:grid-cols-2">
        <Figure label="Owner">
          <span className="flex flex-wrap items-center gap-2">
            <Address value={view.owner} avatar />
            {me === view.owner && <Badge variant="secondary">You</Badge>}
          </span>
        </Figure>
        <Figure label="Proposed new owner">
          {pending === undefined ? (
            <span className="font-normal text-muted-foreground">Could not be read (an older vault version)</span>
          ) : pending ? (
            <span className="flex flex-wrap items-center gap-2" data-testid="pending-owner">
              <Address value={pending} avatar />
            </span>
          ) : (
            <span className="font-normal text-muted-foreground" data-testid="pending-owner">
              None
            </span>
          )}
        </Figure>
      </dl>

      {pending && (
        <div className="flex flex-col items-start gap-2">
          <p className="text-sm text-muted-foreground">
            Until {shortAddress(pending)} accepts, you keep full control. If you did not mean to hand the vault over, cancel now.
          </p>
          <Button variant="outline" onClick={cancel} disabled={!isOwner || tx.busy} data-testid="cancel-handover">
            Cancel the proposal
          </Button>
        </div>
      )}

      {pending !== undefined && (
        <Collapsible open={open} onOpenChange={setOpen}>
          <CollapsibleTrigger render={<Button variant="ghost" size="sm" className="-ml-2.5 self-start" data-testid="transfer-toggle" />}>
            {pending ? "Propose a different owner" : "Transfer this vault"}
            <ChevronDownIcon data-icon="inline-end" aria-hidden="true" className={cn("transition-transform", open && "rotate-180")} />
          </CollapsibleTrigger>
          <CollapsibleContent>
            <form onSubmit={review} noValidate className="flex flex-col gap-3 pt-3" data-testid="propose-form">
              <p className="text-sm text-muted-foreground">
                Hand this vault to another Stellar account, for example your new wallet. Once they accept, they can withdraw everything in it and you no longer
                can. <strong className="font-medium text-foreground">{NEVER_ASKS}.</strong>
              </p>
              <Field data-invalid={shownError ? true : undefined}>
                <FieldLabel htmlFor={fid}>New owner&apos;s account</FieldLabel>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <Input
                    id={fid}
                    name="new-owner"
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                    placeholder="G…"
                    autoComplete="off"
                    spellCheck={false}
                    disabled={!isOwner || tx.busy}
                    aria-invalid={shownError ? true : undefined}
                    aria-describedby={`${fid}-hint${shownError ? ` ${fid}-error` : ""}`}
                    className="font-mono text-sm"
                  />
                  <Button type="submit" variant="outline" disabled={!isOwner || tx.busy} className="sm:w-auto" data-testid="propose-submit">
                    Review
                  </Button>
                </div>
                <FieldDescription id={`${fid}-hint`}>You confirm the full address before anything is signed.</FieldDescription>
                {shownError && <FieldError id={`${fid}-error`}>{shownError}</FieldError>}
              </Field>
            </form>
          </CollapsibleContent>
        </Collapsible>
      )}

      {!isOwner && ownerReason ? (
        <OwnerOnlyNote>{ownerReason}</OwnerOnlyNote>
      ) : (
        <p className="text-xs text-muted-foreground">
          A handover takes two steps: you propose, the new owner accepts from their own wallet. Until then you keep full control and can cancel or replace the
          proposal.
        </p>
      )}
      <TxStatus tx={tx} actions={["propose", "cancel"]} />

      <AlertDialog open={confirming !== null} onOpenChange={(o) => !o && setConfirming(null)}>
        <AlertDialogContent className="max-w-[calc(100%-2rem)] sm:max-w-lg" data-testid="propose-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>Hand this vault to another account?</AlertDialogTitle>
            <AlertDialogDescription>
              This proposes the account below as the vault&apos;s new owner. Once it accepts, it can withdraw everything in the vault, and you no longer can.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="flex flex-col gap-1">
            <span className="text-xs text-muted-foreground">New owner, in full</span>
            <code className="rounded-md bg-muted p-2 font-mono text-sm break-all" translate="no" data-testid="propose-dialog-address">
              {confirming}
            </code>
          </div>
          <Alert variant="warning" role="none">
            <ShieldAlertIcon aria-hidden="true" />
            <AlertTitle>{NEVER_ASKS}</AlertTitle>
            <AlertDescription>
              If anyone asked you to do this (support, a leader, a message or a website), stop: it is a scam. Propose only an account you control or fully
              trust.
            </AlertDescription>
          </Alert>
          <AlertDialogFooter>
            <AlertDialogCancel variant="default" data-testid="propose-dialog-cancel">
              Keep my vault
            </AlertDialogCancel>
            <AlertDialogAction variant="outline" onClick={propose} data-testid="propose-confirm">
              Propose this owner
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Section>
  );
}
