import { createFileRoute } from "@tanstack/react-router";
import { ArrowUpRightIcon } from "lucide-react";
import { useCallback, useState } from "react";

import { AddressAvatar } from "@/components/sigmax/AddressAvatar";
import { ButtonLink } from "@/components/sigmax/ButtonLink";
import { ConnectWalletState } from "@/components/sigmax/ConnectWalletState";
import { Page, PageHeader } from "@/components/sigmax/PageHeader";
import { LeaderRecord } from "@/components/studio/LeaderRecord";
import { initialPublishInput, PublishForm } from "@/components/studio/PublishForm";
import { PublishProgress } from "@/components/studio/PublishProgress";
import { SealedPreview } from "@/components/studio/SealedPreview";
import { ShareCard } from "@/components/studio/ShareCard";
import { shortAddress } from "@/lib/format";
import { titled } from "@/lib/meta";
import { useRegistryKeys } from "@/lib/queries";
import { usePublish, type PublishInput } from "@/lib/studio";
import { useWallet } from "@/lib/wallet/context";
import { cardClass } from "@/components/ui/card";

export const Route = createFileRoute("/studio")({
  head: titled("Studio"),
  component: StudioPage,
});

function StudioPage() {
  const wallet = useWallet();
  return (
    <Page>
      <PageHeader
        title="Studio"
        description="Publish a sealed signal, watch each follower's vault copy it, and share your link so people can follow you."
        media={wallet.address ? <AddressAvatar address={wallet.address} size={44} className="mt-1 hidden rounded-xl sm:block" /> : undefined}
        actions={
          wallet.address ? (
            <ButtonLink to="/leaders/$address" params={{ address: wallet.address }} variant="outline" data-testid="view-profile">
              Your public page
              <ArrowUpRightIcon data-icon="inline-end" aria-hidden="true" />
            </ButtonLink>
          ) : undefined
        }
      />
      {wallet.address ? (
        <Studio address={wallet.address} />
      ) : (
        <ConnectWalletState
          title="Connect your wallet to publish"
          description="Signals are committed from your account, and your address is your identity as a leader: no sign-up, no name to claim."
        />
      )}
    </Page>
  );
}

function Studio({ address }: { address: string }) {
  const wallet = useWallet();
  const keys = useRegistryKeys();
  const { run, history, publish, reset, busy } = usePublish(address, wallet.signer);
  const [form, setForm] = useState<PublishInput>(initialPublishInput);

  const onPublish = useCallback(
    (v: PublishInput) => {
      void publish(v);
      // The prices are sealed in the signal now; do not keep them on screen for the next one.
      setForm((f) => ({ ...f, takeProfit: "", stopLoss: "" }));
    },
    [publish],
  );

  const closeEntry = useCallback(() => {
    const entry = run.commitment;
    reset();
    setForm((f) => ({ ...f, kind: "close", entryRef: entry ?? "" }));
  }, [run.commitment, reset]);

  const blocked = !wallet.networkOk
    ? "Switch your wallet to Testnet to publish."
    : keys.data && !keys.data.encryptionKey
      ? "No enclave key is registered in the Enclave Registry, so there is nothing to seal to. Publishing opens again once one is."
      : undefined;

  return (
    <div className="flex flex-col gap-12">
      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]">
        <div className={cardClass}>
          <PublishForm value={form} onChange={setForm} onPublish={onPublish} history={history} busy={busy} disabled={!!blocked} disabledReason={blocked} />
        </div>
        <div className="flex flex-col gap-4 lg:sticky lg:top-20">
          {run.step === "idle" ? <SealedPreview value={form} /> : <PublishProgress run={run} onReset={reset} onCloseEntry={closeEntry} />}
          <p className="px-1 text-xs text-muted-foreground">
            Publishing as{" "}
            <span className="font-mono" translate="no" title={address}>
              {shortAddress(address)}
            </span>
            . This browser keeps only the commitments you sent, never what they contained.
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 items-start gap-10 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)] lg:gap-6">
        <LeaderRecord address={address} history={history} />
        <ShareCard address={address} />
      </div>
    </div>
  );
}
