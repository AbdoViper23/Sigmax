import type { Policy, VaultState } from "@sigmax/stellar-client";
import { PencilIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { Address } from "@/components/sigmax/Address";
import { Usd } from "@/components/sigmax/Amount";
import { Button } from "@/components/ui/button";
import { COPY_TERMS, LIMIT_LABELS } from "@/lib/copy";
import { chain, symbolFor } from "@/lib/deployment";
import { formatBps, plural } from "@/lib/format";
import { buildPolicy, formFromPolicy, policyErrors, type PolicyForm } from "@/lib/policy";
import { entriesLast24h } from "@/lib/portfolio";
import { qk } from "@/lib/queries";
import type { VaultView } from "@/lib/vault";

import { LimitsForm } from "./LimitsForm";
import { Figure, Section } from "@/components/sigmax/Section";
import { OwnerOnlyNote } from "./OwnerOnlyNote";
import { TxStatus } from "@/components/sigmax/TxSteps";
import type { TxController } from "@/lib/tx";

/** A stable text for a stored policy, so the edit form resets only when the policy itself changes. */
const policyKey = (s: VaultState) => JSON.stringify(s.policy, (_, v: unknown) => (typeof v === "bigint" ? v.toString() : v));

/**
 * The limits every copied trade must fit, as the vault stores them, and the owner's editor for
 * them (`set_policy`). Saving replaces the whole policy at once; the assets, pool and age limits
 * carry over unchanged.
 */
export function LimitsCard({
  view,
  manage,
  isOwner,
  ownerReason,
  tx,
}: {
  view: VaultView;
  /** The owner's layout: the editor is offered (off with a reason while `isOwner` is false). Visitors get the summary alone. */
  manage: boolean;
  isOwner: boolean;
  ownerReason: string | null;
  tx: TxController;
}) {
  const state = view.state;
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState<PolicyForm | null>(state ? formFromPolicy(state.policy) : null);
  const [tried, setTried] = useState(false);
  const key = state ? policyKey(state) : "";

  // Reset only when the stored policy changes, not on every balance refetch.
  useEffect(() => {
    setForm(state ? formFromPolicy(state.policy) : null);
    setTried(false);
  }, [key]);

  if (!state || !form) {
    return (
      <Section id="limits" title="Limits">
        <p className="text-sm text-muted-foreground">
          This app could not read the vault&apos;s limits{view.readError ? ` (${view.readError})` : ""}. It may be a vault of an older contract version.
          The owner can still withdraw and pause.
        </p>
      </Section>
    );
  }

  const policy = state.policy;
  const errors = policyErrors(form, policy.assets, policy);
  // Before the first save attempt, flag only fields that differ from what is stored.
  const stored = formFromPolicy(policy);
  const shown = Object.fromEntries(Object.entries(errors).filter(([k]) => tried || form[k as keyof PolicyForm] !== stored[k as keyof PolicyForm]));
  const changed = (Object.keys(form) as (keyof PolicyForm)[]).some((k) => form[k].trim() !== stored[k].trim());

  const save = (e: React.FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (!isOwner || tx.busy || Object.keys(errors).length > 0) {
      const first = Object.keys(errors)[0];
      if (first) document.querySelector<HTMLElement>(`#limits [name="${first}"]`)?.focus();
      return;
    }
    const next = buildPolicy(form, policy);
    void tx.start({
      action: "limits",
      label: "Save the limits",
      doneText: "Limits saved. The next copied trade uses them.",
      send: (signer, source) => chain.setPolicy(source, signer, view.vault, next),
      invalidate: [qk.vault(view.vault)],
      onConfirmed: () => setEditing(false),
    });
  };

  const cancel = () => {
    setForm(formFromPolicy(policy));
    setTried(false);
    setEditing(false);
  };

  return (
    <Section
      id="limits"
      title="Limits"
      description={`Every copied buy must fit these, or the vault refuses it. ${COPY_TERMS.sellBack}.`}
      action={
        manage &&
        !editing && (
          <Button variant="outline" size="sm" onClick={() => setEditing(true)} disabled={!isOwner || tx.busy} data-testid="edit-limits">
            <PencilIcon data-icon="inline-start" aria-hidden="true" />
            Edit limits
          </Button>
        )
      }
    >
      {editing ? (
        <form onSubmit={save} noValidate className="flex flex-col gap-6" data-testid="limits-form">
          <LimitsForm form={form} onChange={setForm} errors={shown} assets={policy.assets} base={policy} disabled={tx.busy} />
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" disabled={tx.busy || !changed} data-testid="save-limits">
              Save limits
            </Button>
            <Button type="button" variant="ghost" onClick={cancel} disabled={tx.busy}>
              Cancel
            </Button>
            <p className="text-xs text-muted-foreground md:ml-auto">Saving replaces the whole policy at once. The vault&apos;s assets and pool stay as they are.</p>
          </div>
        </form>
      ) : (
        <>
          <LimitsSummary state={state} policy={policy} />
          {manage && !isOwner && ownerReason && <OwnerOnlyNote>{ownerReason}</OwnerOnlyNote>}
        </>
      )}
      {manage && <TxStatus tx={tx} actions={["limits"]} />}
    </Section>
  );
}

function LimitsSummary({ state, policy }: { state: VaultState; policy: Policy }) {
  const used = entriesLast24h(state.recent);
  const minutes = (s: bigint) => Math.round(Number(s) / 60);
  return (
    <dl className="grid gap-x-6 gap-y-5 sm:grid-cols-2" data-testid="limits-summary">
      <Figure label="Leader">
        <Address value={policy.leader} avatar leaderLink />
      </Figure>
      <Figure label="Funding asset">{symbolFor(policy.fundingAsset)}</Figure>
      <Figure label={LIMIT_LABELS.maxTradePct}>{formatBps(policy.maxTradeBps)}</Figure>
      <Figure label={LIMIT_LABELS.maxTradeUsd}>
        <span data-testid="limit-max-trade">
          <Usd value={policy.maxTradeUsd} />
        </span>
      </Figure>
      <Figure label={LIMIT_LABELS.maxDailyTrades}>{plural(policy.maxDailyTrades, "buy")}</Figure>
      <Figure label={LIMIT_LABELS.maxDailyUsd}>
        <Usd value={policy.maxDailyUsd} />
      </Figure>
      <Figure label="Used in the last 24 hours">
        <span className="tabular-nums">
          {used.count} of {plural(policy.maxDailyTrades, "buy")}, <Usd value={used.usd} /> of <Usd value={policy.maxDailyUsd} />
        </span>
      </Figure>
      <Figure label={LIMIT_LABELS.bandPct}>{COPY_TERMS.band(formatBps(policy.maxSlippageBps))}</Figure>
      <Figure label="Freshness" className="sm:col-span-2">
        <span className="font-normal text-muted-foreground">
          Signals older than {minutes(policy.maxSignalAgeSecs)} minutes and prices older than {minutes(policy.maxOracleAgeSecs)} minutes are refused.
        </span>
      </Figure>
    </dl>
  );
}
