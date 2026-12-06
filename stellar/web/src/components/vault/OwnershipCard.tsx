import { useId, useState } from "react";

import { Address } from "@/components/sigmax/Address";
import { StatusBadge } from "@/components/sigmax/StatusBadge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { chain } from "@/lib/deployment";
import { shortAddress } from "@/lib/format";
import { newOwnerError } from "@/lib/portfolio";
import { qk } from "@/lib/queries";
import type { VaultView } from "@/lib/vault";

import { Figure, Section } from "@/components/sigmax/Section";
import { OwnerOnlyNote } from "./OwnerOnlyNote";
import { TxStatus } from "@/components/sigmax/TxSteps";
import type { TxController } from "@/lib/tx";

/**
 * Who owns the vault, and the two-step handover: the owner proposes an account, that account
 * accepts from its own wallet (see `AcceptOwnership`). Until then the owner keeps every right and
 * can cancel or replace the proposal.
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
  const [text, setText] = useState("");
  const [tried, setTried] = useState(false);
  const error = newOwnerError(text, view.owner, pending ?? null);
  const empty = text.trim() === "";
  const shownError = error ?? (tried && empty ? "Enter the new owner's account address." : null);

  const propose = (e: React.FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (!isOwner || tx.busy || error || empty) return;
    const next = text.trim();
    void tx.start({
      action: "propose",
      label: `Propose ${shortAddress(next)} as the new owner`,
      doneText: `${shortAddress(next)} is now the proposed owner. Nothing changes until they accept from their own wallet.`,
      send: (signer, source) => chain.proposeOwner(source, signer, view.vault, next),
      invalidate: [qk.pendingOwner(view.vault)],
      onConfirmed: () => {
        setText("");
        setTried(false);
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
      action={pending ? <StatusBadge tone="info">Handover pending</StatusBadge> : undefined}
    >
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
              {me === pending && <Badge variant="secondary">You</Badge>}
            </span>
          ) : (
            <span className="font-normal text-muted-foreground" data-testid="pending-owner">
              None
            </span>
          )}
        </Figure>
      </dl>

      {pending !== undefined && (
        <form onSubmit={propose} noValidate className="flex flex-col gap-3" data-testid="propose-form">
          <Field data-invalid={shownError ? true : undefined}>
            <FieldLabel htmlFor={fid}>{pending ? "Propose a different owner" : "Propose a new owner"}</FieldLabel>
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
                Propose
              </Button>
            </div>
            <FieldDescription id={`${fid}-hint`}>The new owner&apos;s Stellar account. They take over only when they accept from their own wallet.</FieldDescription>
            {shownError && <FieldError id={`${fid}-error`}>{shownError}</FieldError>}
          </Field>
        </form>
      )}

      {pending && (
        <div>
          <Button variant="outline" onClick={cancel} disabled={!isOwner || tx.busy} data-testid="cancel-handover">
            Cancel the proposal
          </Button>
        </div>
      )}

      {!isOwner && ownerReason ? (
        <OwnerOnlyNote>{ownerReason}</OwnerOnlyNote>
      ) : (
        <p className="text-xs text-muted-foreground">
          A handover takes two steps: you propose, the new owner accepts. Until then you keep full control and can cancel or replace the proposal.
        </p>
      )}
      <TxStatus tx={tx} actions={["propose", "cancel"]} />
    </Section>
  );
}
