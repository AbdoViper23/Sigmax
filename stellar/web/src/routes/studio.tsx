import { createFileRoute } from "@tanstack/react-router";
import { ArrowUpRightIcon, EyeIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { AddressAvatar } from "@/components/sigmax/AddressAvatar";
import { ButtonLink } from "@/components/sigmax/ButtonLink";
import { ConnectWalletState } from "@/components/sigmax/ConnectWalletState";
import { ExternalLink } from "@/components/sigmax/ExternalLink";
import { Page, PageHeader } from "@/components/sigmax/PageHeader";
import { LeaderRecord } from "@/components/studio/LeaderRecord";
import { initialPublishInput, PublishForm } from "@/components/studio/PublishForm";
import { NotebookBar, NoteSaveStatus } from "@/components/studio/PrivateNotes";
import { PublishProgress } from "@/components/studio/PublishProgress";
import { SealedPreview } from "@/components/studio/SealedPreview";
import { ShareCard } from "@/components/studio/ShareCard";
import { OpenTrades, TradeHistory } from "@/components/studio/YourTrades";
import { Badge } from "@/components/ui/badge";
import { cardClass } from "@/components/ui/card";
import { IS_TESTNET } from "@/lib/deployment";
import { shortAddress } from "@/lib/format";
import { titled } from "@/lib/meta";
import { useNotebook } from "@/lib/notebook";
import { cn } from "@/lib/utils";
import { useRegistryKeys } from "@/lib/queries";
import { useLeaderSession } from "@/lib/session";
import { pairPosition, usePublish, useStudioRecord, type PublishInput } from "@/lib/studio";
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
        description="Publish a sealed signal, watch each follower's vault copy it, close your open trades, and share your link so people can follow you."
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
          The publish form, beside it exactly who sees what, and the link you share. Once connected, you also see your open trades and each signal&apos;s
          full details, after one signature that moves no funds. Only you see those.
        </p>
        {/* Inert: a picture of the studio, not a second form (nothing in it can be focused or sent). */}
        <div inert className="grid grid-cols-1 items-start gap-6 select-none lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]">
          <div className={cardClass}>
            <PublishForm
              value={initialPublishInput()}
              onChange={noop}
              onPublish={noop}
              busy={false}
              disabled
              disabledReason="Connect your wallet to publish."
              preview
            />
          </div>
          <div className="flex flex-col gap-6">
            <SealedPreview value={initialPublishInput()} />
            <LinkExample />
          </div>
        </div>
      </section>
    </div>
  );
}

const noop = () => undefined;

/**
 * What a leader's link looks like when posted, for the guest preview: the generic card and the
 * page's wording, marked as an example. A connected leader sees their own card, with their counts.
 */
function LinkExample() {
  return (
    <figure className={cn(cardClass, "flex flex-col gap-3")} data-testid="studio-link-example">
      <figcaption className="flex flex-wrap items-center gap-2 font-semibold">
        Your link, posted on X or Telegram
        <Badge variant="outline" className="font-normal text-muted-foreground">
          Example
        </Badge>
      </figcaption>
      <div className="overflow-hidden rounded-xl border bg-background">
        <img src="/og.png" width={1200} height={630} alt="" className="aspect-[1200/630] h-auto w-full border-b bg-muted object-cover" loading="lazy" />
        <div className="flex flex-col gap-0.5 px-3 py-2.5">
          <span className="text-sm font-medium">Leader G…your address on Sigmax</span>
          <span className="text-xs text-muted-foreground">
            Your sealed signals, the vaults following you and their copied trades. Copy from a vault you own, inside limits only you can change.
          </span>
        </div>
      </div>
      <p className="text-sm text-muted-foreground">
        Once you publish, the card carries your real counts from the chain, and your domain once you verify it.
      </p>
    </figure>
  );
}

function Studio({ address }: { address: string }) {
  const wallet = useWallet();
  const keys = useRegistryKeys();
  const session = useLeaderSession(address);
  const notebook = useNotebook(address);
  const { record: recordNote, sync: syncNotes } = notebook;
  const { run, history, publish, reset, busy } = usePublish(address, wallet.signer, { token: session.token, onCommitted: recordNote });
  const { leader, view } = useStudioRecord(address, history, session.token);
  const [form, setForm] = useState<PublishInput>(initialPublishInput);
  /** Set while the current run is a "Close now" from Open trades: its progress shows there, not beside the form. */
  const [closing, setClosing] = useState<{ base: string; quote: string } | null>(null);
  const formRef = useRef<HTMLDivElement>(null);

  const lagging = !!view && (view.signalsUpdating || view.tradesUpdating);
  const position = pairPosition(leader.data, form.base, history, lagging);
  const latestCommitment = leader.data?.recentSignals[0]?.commitment ?? null;

  /** A signal's commitment by its number, from the leader's record (for the private details of a trade). */
  const bySeq = useMemo(() => new Map((leader.data?.recentSignals ?? []).map((s) => [s.seq, s.commitment])), [leader.data]);
  const commitmentOf = useCallback((seq: number | null) => (seq === null ? undefined : bySeq.get(seq)), [bySeq]);

  // Details kept in this browser because the relay did not know the leader yet: retry once it does.
  const indexedSignals = leader.data?.signals ?? 0;
  useEffect(() => {
    if (notebook.localReason === "not-indexed" && indexedSignals > 0) void syncNotes();
  }, [indexedSignals, notebook.localReason, syncNotes]);

  const onPublish = useCallback(
    (v: PublishInput) => {
      setClosing(null);
      // A close's reference: this page's latest entry in the pair, else the leader's latest signal.
      void publish(v, latestCommitment);
      // The prices are sealed in the signal now; do not keep them on screen for the next one.
      setForm((f) => ({ ...f, takeProfit: "", stopLoss: "" }));
    },
    [publish, latestCommitment],
  );

  /** Start a new signal: the run panel goes back to "Who sees what", the form keeps only the pair. */
  const startAnother = useCallback(() => {
    reset();
    setClosing(null);
    setForm((f) => ({ ...initialPublishInput(), base: f.base, quote: f.quote }));
  }, [reset]);

  /** A full close of the last run's pair, ready to publish. */
  const startClose = useCallback(
    (base: string, quote: string) => {
      reset();
      setClosing(null);
      setForm({ ...initialPublishInput(), base, quote, kind: "close", closeAll: true });
    },
    [reset],
  );

  /** "Close now" on an open trade, confirmed: sell all of the asset in every follower vault. */
  const closeNow = useCallback(
    (pair: { base: string; quote: string }) => {
      if (busy) return;
      reset();
      setClosing(pair);
      void publish({ ...initialPublishInput(), base: pair.base, quote: pair.quote, kind: "close", closeAll: true }, latestCommitment);
    },
    [busy, reset, publish, latestCommitment],
  );

  /** "Partial close" on an open trade: the form, as a partial close of that pair, with the share in focus. */
  const partialClose = useCallback(
    (pair: { base: string; quote: string }) => {
      reset();
      setClosing(null);
      setForm({ ...initialPublishInput(), base: pair.base, quote: pair.quote, kind: "close", closeAll: false, closePct: "50" });
      const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      formRef.current?.scrollIntoView({ block: "start", behavior: reduce ? "auto" : "smooth" });
      requestAnimationFrame(() => formRef.current?.querySelector<HTMLInputElement>('[data-testid="close-pct"]')?.focus({ preventScroll: true }));
    },
    [reset],
  );

  const blocked = !wallet.networkOk
    ? "Switch your wallet to Testnet to publish."
    : keys.data && !keys.data.encryptionKey
      ? "No enclave key is registered in the Enclave Registry, so there is nothing to seal to. Publishing opens again once one is."
      : undefined;

  const counts = leader.data ? { signals: leader.data.signals, followers: leader.data.followers, copiedTrades: leader.data.copiedTrades } : null;
  const fromForm = run.step !== "idle" && closing === null;
  const noteStatus = run.commitment && run.commitTx ? <NoteSaveStatus commitment={run.commitment} notebook={notebook} /> : undefined;

  return (
    <div className="flex flex-col gap-12">
      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]">
        <div ref={formRef} className={cn(cardClass, "scroll-mt-20")}>
          <PublishForm
            value={form}
            onChange={setForm}
            onPublish={onPublish}
            position={position}
            busy={busy}
            disabled={!!blocked}
            disabledReason={blocked}
            locked={run.step === "settled" && fromForm}
            onStartAnother={startAnother}
          />
        </div>
        <div className="flex flex-col gap-4 lg:sticky lg:top-20">
          {fromForm ? (
            <PublishProgress run={run} onReset={startAnother} onStartClose={() => startClose(run.base, run.quote)} notes={noteStatus} />
          ) : (
            <SealedPreview value={form} />
          )}
          <p className="px-1 text-xs text-muted-foreground">
            Publishing as{" "}
            <span className="font-mono" translate="no" title={address}>
              {shortAddress(address)}
            </span>
            . This browser keeps the commitments you sent and which vaults copied each. Each signal&apos;s full details (pair, size, prices) go to your
            private notebook, encrypted here with a key only your wallet can make; if you decline that signature, they stay in this browser only.
          </p>
        </div>
      </div>

      <div className="flex flex-col gap-10">
        <OpenTrades
          address={address}
          session={session}
          notes={notebook.notes}
          commitmentOf={commitmentOf}
          busy={busy}
          closing={closing ? { settled: run.step === "settled" } : null}
          closeRun={
            closing && run.step !== "idle" ? (
              <PublishProgress run={run} onReset={startAnother} onStartClose={() => closeNow(closing)} notes={noteStatus} />
            ) : undefined
          }
          onCloseNow={closeNow}
          onPartialClose={partialClose}
        />
        <TradeHistory address={address} />
      </div>

      {/* "Your link" comes first: on phones it sits above the long record; on wide screens it is the right column. */}
      <div className="grid grid-cols-1 items-start gap-10 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)] lg:gap-6">
        <ShareCard
          address={address}
          counts={counts}
          updating={{ signals: !!view?.signalsUpdating, trades: !!view?.tradesUpdating }}
          className="lg:col-start-2 lg:row-start-1"
        />
        <LeaderRecord
          leader={leader}
          view={view}
          notes={notebook.notes}
          notebook={<NotebookBar notebook={notebook} />}
          className="lg:col-start-1 lg:row-start-1"
        />
      </div>
    </div>
  );
}
