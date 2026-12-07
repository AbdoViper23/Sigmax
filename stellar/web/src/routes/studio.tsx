import { createFileRoute } from "@tanstack/react-router";
import { ArrowUpRightIcon, EyeIcon } from "lucide-react";
import { useCallback, useMemo, useState } from "react";

import { AddressAvatar } from "@/components/sigmax/AddressAvatar";
import { ButtonLink } from "@/components/sigmax/ButtonLink";
import { ConnectWalletState } from "@/components/sigmax/ConnectWalletState";
import { ExternalLink } from "@/components/sigmax/ExternalLink";
import { Page, PageHeader } from "@/components/sigmax/PageHeader";
import { LeaderRecord } from "@/components/studio/LeaderRecord";
import { initialPublishInput, PublishForm, type PickableEntry } from "@/components/studio/PublishForm";
import { PublishProgress } from "@/components/studio/PublishProgress";
import { SealedPreview } from "@/components/studio/SealedPreview";
import { ShareCard } from "@/components/studio/ShareCard";
import { Badge } from "@/components/ui/badge";
import { cardClass } from "@/components/ui/card";
import { IS_TESTNET } from "@/lib/deployment";
import { shortAddress } from "@/lib/format";
import { titled } from "@/lib/meta";
import { useRegistryKeys } from "@/lib/queries";
import { entryStatuses, usePublish, useStudioRecord, type PublishInput } from "@/lib/studio";
import { INSTALL_URL } from "@/lib/wallet/freighter";
import { useWallet } from "@/lib/wallet/context";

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
      {/* Keyed by the account: another account starts from its own history, with no run of the last one. */}
      {wallet.address ? <Studio key={wallet.address} address={wallet.address} /> : <GuestStudio />}
    </Page>
  );
}

/** Before connecting: how to start, then a read-only look at the studio itself. */
function GuestStudio() {
  return (
    <div className="flex flex-col gap-8">
      <ConnectWalletState title="Connect your wallet to publish" description="No sign-up: your Stellar address is your leader identity." />
      <div className={cardClass} data-testid="studio-needs">
        <h2 className="text-base font-semibold">What you need</h2>
        <ul className="mt-2 flex list-disc flex-col gap-1 pl-5 text-sm text-muted-foreground">
          <li>
            A Stellar wallet: <ExternalLink href={INSTALL_URL}>Varial (formerly Freighter)</ExternalLink>.
          </li>
          <li>A classic account, with an address starting with G{IS_TESTNET ? ", on Testnet" : ""}.</li>
          {IS_TESTNET && (
            <li>
              Some test XLM for the commit fee:{" "}
              <ExternalLink href="https://lab.stellar.org/account/fund">fund it from Friendbot</ExternalLink>.
            </li>
          )}
        </ul>
      </div>
      <section aria-labelledby="studio-preview-title" className="flex flex-col gap-3" data-testid="studio-preview">
        <div className="flex items-center gap-2">
          <h2 id="studio-preview-title" className="text-xl font-semibold tracking-tight">
            What you get
          </h2>
          <Badge variant="outline" className="gap-1 font-normal text-muted-foreground">
            <EyeIcon aria-hidden="true" />
            Preview
          </Badge>
        </div>
        <p className="max-w-[65ch] text-sm text-muted-foreground">
          The publish form, and beside it exactly who sees what. Connect your wallet to use it.
        </p>
        {/* Inert: a picture of the studio, not a second form (nothing in it can be focused or sent). */}
        <div inert className="grid grid-cols-1 items-start gap-6 select-none lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]">
          <div className={cardClass}>
            <PublishForm
              value={initialPublishInput()}
              onChange={noop}
              onPublish={noop}
              entries={[]}
              sentEntries={0}
              busy={false}
              disabled
              disabledReason="Connect your wallet to publish."
              preview
            />
          </div>
          <SealedPreview value={initialPublishInput()} />
        </div>
      </section>
    </div>
  );
}

const noop = () => undefined;

function Studio({ address }: { address: string }) {
  const wallet = useWallet();
  const keys = useRegistryKeys();
  const { run, history, publish, reset, busy } = usePublish(address, wallet.signer);
  const { leader, view } = useStudioRecord(address, history);
  const [form, setForm] = useState<PublishInput>(initialPublishInput);

  const sentEntries = history.filter((h) => h.kind === "entry");
  const statuses = useMemo(() => entryStatuses(history, leader.data), [history, leader.data]);
  const pickable: PickableEntry[] = sentEntries.flatMap((signal) => {
    const status = statuses.get(signal.commitment);
    return status && status.state !== "closed" ? [{ signal, status }] : [];
  });

  const onPublish = useCallback(
    (v: PublishInput) => {
      void publish(v);
      // The prices are sealed in the signal now; do not keep them on screen for the next one.
      setForm((f) => ({ ...f, takeProfit: "", stopLoss: "" }));
    },
    [publish],
  );

  /** Start a new signal: the run panel goes back to "Who sees what", the form keeps only the pair. */
  const startAnother = useCallback(() => {
    reset();
    setForm((f) => ({ ...initialPublishInput(), base: f.base, quote: f.quote }));
  }, [reset]);

  /** A full close of `entry`, ready to publish. */
  const closeOf = useCallback(
    (entry: string | null) => {
      reset();
      setForm((f) => ({ ...initialPublishInput(), base: f.base, quote: f.quote, kind: "close", closeAll: true, entryRef: entry ?? "" }));
    },
    [reset],
  );

  const blocked = !wallet.networkOk
    ? "Switch your wallet to Testnet to publish."
    : keys.data && !keys.data.encryptionKey
      ? "No enclave key is registered in the Enclave Registry, so there is nothing to seal to. Publishing opens again once one is."
      : undefined;

  const counts = leader.data ? { signals: leader.data.signals, followers: leader.data.followers, copiedTrades: leader.data.copiedTrades } : null;

  return (
    <div className="flex flex-col gap-12">
      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]">
        <div className={cardClass}>
          <PublishForm
            value={form}
            onChange={setForm}
            onPublish={onPublish}
            entries={pickable}
            sentEntries={sentEntries.length}
            busy={busy}
            disabled={!!blocked}
            disabledReason={blocked}
            locked={run.step === "settled"}
            onStartAnother={startAnother}
          />
        </div>
        <div className="flex flex-col gap-4 lg:sticky lg:top-20">
          {run.step === "idle" ? (
            <SealedPreview value={form} />
          ) : (
            <PublishProgress run={run} onReset={startAnother} onCloseEntry={() => closeOf(run.commitment)} onCloseAgain={() => closeOf(run.entryRef)} />
          )}
          <p className="px-1 text-xs text-muted-foreground">
            Publishing as{" "}
            <span className="font-mono" translate="no" title={address}>
              {shortAddress(address)}
            </span>
            . This browser keeps the commitments you sent, whether each was an entry or a close, which entry a close refers to and whether it sold
            all of it, and which vaults copied each. Never the size, the prices or the pair.
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 items-start gap-10 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)] lg:gap-6">
        <LeaderRecord leader={leader} view={view} />
        <ShareCard address={address} counts={counts} updating={{ signals: !!view?.signalsUpdating, trades: !!view?.tradesUpdating }} />
      </div>
    </div>
  );
}
