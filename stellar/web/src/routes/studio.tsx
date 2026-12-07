import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { ArrowUpRightIcon, EyeIcon, SendIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { AddressAvatar } from "@/components/sigmax/AddressAvatar";
import { ButtonLink } from "@/components/sigmax/ButtonLink";
import { ConnectWalletState } from "@/components/sigmax/ConnectWalletState";
import { ExternalLink } from "@/components/sigmax/ExternalLink";
import { Hint } from "@/components/sigmax/Hint";
import { PageAction } from "@/components/sigmax/PageAction";
import { Page, PageHeader } from "@/components/sigmax/PageHeader";
import { RoleCheckFailed } from "@/components/sigmax/RoleCheckFailed";
import { LoadingState } from "@/components/sigmax/states";
import { ApplyToLead } from "@/components/studio/ApplyToLead";
import { CloseDialog, type CloseRequest } from "@/components/studio/CloseDialog";
import { RecentSignals, RecordStats } from "@/components/studio/LeaderRecord";
import { initialPublishInput, PublishForm } from "@/components/studio/PublishForm";
import { NotebookBar, NoteSaveStatus } from "@/components/studio/PrivateNotes";
import { PublishProgress, RUN_HEADING_ID } from "@/components/studio/PublishProgress";
import { SealedPreview } from "@/components/studio/SealedPreview";
import { ShareDialog } from "@/components/studio/ShareDialog";
import { OpenTrades, TradeHistory, TradesNotYet } from "@/components/studio/YourTrades";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cardClass } from "@/components/ui/card";
import { IS_TESTNET } from "@/lib/deployment";
import { shortAddress } from "@/lib/format";
import { titled } from "@/lib/meta";
import { useMediaQuery, WIDE } from "@/lib/media";
import { useNotebook, type SignalNote } from "@/lib/notebook";
import { assetSymbol, POSITIONS_LIMIT, useLeaderPositions } from "@/lib/positions";
import { cn } from "@/lib/utils";
import { useRegistryKeys, useRoles } from "@/lib/queries";
import { useSession } from "@/lib/session";
import {
  finishedCount,
  indexLagging,
  invalidateLeader,
  invalidateRecord,
  newestUnlistedSignal,
  openTradesSignature,
  pairPosition,
  relayFinishedTrades,
  tradeClosing,
  useOpenTrades,
  usePrivateView,
  usePublish,
  useStudioLeader,
  useStudioRecord,
  type PublishInput,
} from "@/lib/studio";
import { useWallet } from "@/lib/wallet/context";
import { walletInfo } from "@/lib/wallet/catalog";

export const Route = createFileRoute("/studio")({
  head: titled("Studio"),
  component: StudioPage,
});

/**
 * By the connected wallet's role (`useRoles`): an approved leader gets the studio; any other
 * wallet applies to lead; a guest sees the preview. While the role is unknown (loading, or the
 * relay did not answer) neither the studio nor the Apply form shows.
 */
function StudioPage() {
  const wallet = useWallet();
  const roles = useRoles(wallet.address);
  const address = wallet.address;
  return (
    <Page>
      {!address ? (
        <>
          <StudioHeader />
          <GuestStudio />
        </>
      ) : roles.leader ? (
        // Keyed by the account: another account starts from its own history, with no run of the last one.
        <Studio key={address} address={address} />
      ) : (
        <>
          <StudioHeader plain />
          {roles.loading ? (
            <LoadingState label="Checking your role…" rows={2} className="max-w-xl" />
          ) : roles.error ? (
            <RoleCheckFailed address={address} />
          ) : (
            <ApplyToLead key={address} address={address} rolesFailed={roles.refreshFailed} />
          )}
        </>
      )}
    </Page>
  );
}

/**
 * The page's header; a connected leader also gets Share (their link, in a dialog) and their public
 * page. `plain`: the title alone (a wallet that is not a leader).
 */
function StudioHeader({ address, share, plain = false }: { address?: string; share?: ReactNode; plain?: boolean }) {
  return (
    <PageHeader
      title="Studio"
      description={
        plain ? undefined : "Publish a sealed signal, watch each follower's vault copy it, close your open trades, and share your link so people can follow you."
      }
      media={address ? <AddressAvatar address={address} size={44} className="mt-1 hidden rounded-xl sm:block" /> : undefined}
      actions={
        address ? (
          <>
            {share}
            <ButtonLink to="/leaders/$address" params={{ address }} variant="outline" data-testid="view-profile">
              Your public page
              <ArrowUpRightIcon data-icon="inline-end" aria-hidden="true" />
            </ButtonLink>
          </>
        ) : undefined
      }
    />
  );
}

/** Before connecting: how to start, then a read-only look at the studio itself. */
function GuestStudio() {
  return (
    <div className="flex flex-col gap-8">
      <ConnectWalletState title="Connect a wallet to apply" description="Leaders Sigmax approved publish here. Your Stellar address is your identity." />
      <div className={cardClass} data-testid="studio-needs">
        <h2 className="text-base font-semibold">What you need</h2>
        <ul className="mt-2 flex list-disc flex-col gap-1 pl-5 text-sm text-muted-foreground">
          <li>
            A Stellar wallet: <ExternalLink href={walletInfo("varial")!.installUrl}>Varial (formerly Freighter)</ExternalLink>, LOBSTR, xBull, Albedo or
            Hana. Your private view (open trades, encrypted signal notes) needs a wallet that signs messages: Varial does; Albedo cannot.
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
          <Hint label="what you get">
            Once connected, you also see your open trades and each signal&apos;s full details, after two wallet signatures that move no funds. Sigmax shows
            those only to you.
          </Hint>
          <Badge variant="outline" className="gap-1 font-normal text-muted-foreground">
            <EyeIcon aria-hidden="true" />
            Preview
          </Badge>
        </div>
        <p className="max-w-[65ch] text-sm text-muted-foreground">The publish form, exactly who sees what, and the link you share.</p>
        {/* Inert: a picture of the studio, not a second form (nothing in it can be focused or sent). */}
        {/* The same two columns as the studio: the ticket (form, then who sees what), and beside it the link. */}
        <div inert className="grid grid-cols-1 items-start gap-6 select-none lg:grid-cols-[22rem_minmax(0,1fr)]" data-testid="studio-preview-columns">
          <div className="flex min-w-0 flex-col gap-4">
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
            {/* Open: a folded disclosure could not be opened here. */}
            <SealedPreview value={initialPublishInput()} defaultOpen />
          </div>
          <LinkExample />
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

/** How long after a run settles the open trades are read again every few seconds, at most, while the index catches up. */
const TRADES_POLL_WINDOW_MS = 3 * 60_000;

/** After the index has counted a close's sells, how long its card may keep "Closing" while the open trades are read again. */
const CLOSING_HOLD_MS = 60_000;

/** No private details: what the studio shows while the private view is locked. */
const NO_NOTES: ReadonlyMap<string, SignalNote> = new Map();

function Studio({ address }: { address: string }) {
  const wallet = useWallet();
  const keys = useRegistryKeys();
  const session = useSession(address);
  const notebook = useNotebook(address);
  const privateView = usePrivateView(session, notebook);
  const { record: recordNote, sync: syncNotes } = notebook;
  // The record first: a run's copies are counted against the index's `copiedTrades` when it starts.
  const copiedTrades = useStudioLeader(address, session.token).data?.copiedTrades;
  const { run, history, indexWait, publish, reset, busy } = usePublish(address, wallet.signer, { token: session.token, onCommitted: recordNote, copiedTrades });
  const { leader, view } = useStudioRecord(address, history, session.token, indexWait);
  const [form, setForm] = useState<PublishInput>(initialPublishInput);
  /** Set while the current run is a "Close now" from Open trades: its progress shows there, not beside the form. */
  const [closing, setClosing] = useState<{ base: string; quote: string } | null>(null);
  /** A full close waiting for confirmation (Close now, Close again). */
  const [closeRequest, setCloseRequest] = useState<CloseRequest | null>(null);
  const formRef = useRef<HTMLDivElement>(null);
  const wide = useMediaQuery(WIDE);

  // Open trades: read again while the index has not counted the last run's swaps (polling), and once more when it has.
  const unlocked = session.status === "unlocked";
  const waiting = indexLagging(indexWait, leader.data?.copiedTrades);
  const polling = waiting && !!indexWait && Date.now() - indexWait.at < TRADES_POLL_WINDOW_MS;
  const openTrades = useOpenTrades(address, session.run, unlocked, polling);
  const queryClient = useQueryClient();
  const wasWaiting = useRef(false);
  /** When the index caught up with the last run: a closed trade keeps "Closing" until the open trades are read after that. */
  const [caughtUpAt, setCaughtUpAt] = useState<number | null>(null);
  useEffect(() => {
    // The index has counted the run's swaps: its trades and finished trades are current now.
    if (wasWaiting.current && !waiting) {
      setCaughtUpAt(Date.now());
      invalidateLeader(queryClient, address);
    } else if (waiting) setCaughtUpAt(null);
    wasWaiting.current = waiting;
  }, [waiting, queryClient, address]);
  const closePending =
    waiting || (caughtUpAt !== null && openTrades.dataUpdatedAt <= caughtUpAt && Date.now() - caughtUpAt < CLOSING_HOLD_MS);
  const closingOf = (symbol: string) => tradeClosing(symbol, run, indexWait, closePending);

  // A read of the open trades that shows a change this page did not make (a follower exited on their
  // own, a trade ended): the record and the finished trades are read again too.
  const openSignature = openTradesSignature(openTrades.data?.positions);
  const lastSignature = useRef<string | null>(null);
  useEffect(() => {
    if (openSignature === null) return;
    if (lastSignature.current !== null && lastSignature.current !== openSignature) invalidateRecord(queryClient, address);
    lastSignature.current = openSignature;
  }, [openSignature, queryClient, address]);

  const finishedQuery = useLeaderPositions(address, "closed");
  const finishedNow = finishedCount(leader.data, finishedQuery.data?.positions, POSITIONS_LIMIT);
  // Only the leader sees the private details, and only while the private view is unlocked: Lock (or a
  // new tab with no session) hides those kept in this browser too.
  const shownNotes = session.status === "unlocked" ? notebook.notes : NO_NOTES;

  const lagging = !!view && (view.signalsUpdating || view.tradesUpdating);
  const openPositions = openTrades.data?.positions ?? [];
  const position = pairPosition(leader.data, form.base, history, lagging, {
    closing: busy && run.kind === "close" && run.base === form.base,
    // A trade a full close from here is ending is not pointed to any more.
    openTrade: unlocked && openPositions.some((p) => assetSymbol(p) === form.base) && !closingOf(form.base)?.full,
  });
  const latestCommitment = leader.data?.recentSignals[0]?.commitment ?? null;

  /** A signal's commitment by its number, from the leader's record (for the private details of a trade). */
  const bySeq = useMemo(() => new Map((leader.data?.recentSignals ?? []).map((s) => [s.seq, s.commitment])), [leader.data]);
  const commitmentOf = useCallback((seq: number | null) => (seq === null ? undefined : bySeq.get(seq)), [bySeq]);
  // An open trade names a signal newer than the record lists (its swap was indexed after the record
  // was last read): read the record again, so that signal's details show on the trade at once.
  const unlistedSignal = newestUnlistedSignal(openTrades.data?.positions, leader.data?.recentSignals);
  const { refetch: refetchRecord } = leader;
  useEffect(() => {
    if (unlistedSignal !== null) void refetchRecord();
  }, [unlistedSignal, refetchRecord]);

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

  /** After a copied entry: a full close of its pair, ready to publish from the form. */
  const startClose = useCallback(
    (base: string, quote: string) => {
      reset();
      setClosing(null);
      setForm({ ...initialPublishInput(), base, quote, kind: "close", closeAll: true });
    },
    [reset],
  );

  /** A confirmed full close (Close now, Close again): sell all of the asset in every follower vault. */
  const closeNow = useCallback(
    (pair: { base: string; quote: string }) => {
      if (busy) return;
      reset();
      setClosing(pair);
      void publish({ ...initialPublishInput(), base: pair.base, quote: pair.quote, kind: "close", closeAll: true }, latestCommitment);
    },
    [busy, reset, publish, latestCommitment],
  );

  const askClose = useCallback((pair: { base: string; quote: string }, opener: HTMLElement | null) => setCloseRequest({ ...pair, opener }), []);

  /** "Partial close" on an open trade: the form, as a partial close of that pair, with the share in focus. */
  const partialClose = useCallback(
    (pair: { base: string; quote: string }) => {
      reset();
      setClosing(null);
      setForm({ ...initialPublishInput(), base: pair.base, quote: pair.quote, kind: "close", closeAll: false, closePct: "50" });
      // A frame later: the form has rendered as a partial close, with its share field.
      requestAnimationFrame(() => focusInForm(formRef.current, '[data-testid="close-pct"]'));
    },
    [reset],
  );

  /** "New signal" (phones, when the trades come first): the form, with its first control in focus (after a publish, "Publish another signal"). */
  const newSignal = useCallback(() => {
    requestAnimationFrame(() => focusInForm(formRef.current, '[data-testid="kind-entry"]:not(:disabled), [data-testid="publish-unlock"]'));
  }, []);

  const blocked = !wallet.networkOk
    ? "Switch your wallet to Testnet to publish."
    : keys.data && !keys.data.encryptionKey
      ? "No enclave key is registered in the Enclave Registry, so there is nothing to seal to. Publishing opens again once one is."
      : undefined;

  const relayFinished = relayFinishedTrades(leader.data);
  const counts = leader.data
    ? {
        signals: leader.data.signals,
        followers: leader.data.followers,
        copiedTrades: leader.data.copiedTrades,
        ...(relayFinished !== null ? { finishedTrades: relayFinished } : {}),
      }
    : null;
  const fromForm = run.step !== "idle" && closing === null;
  const noteStatus = run.commitment && run.commitTx ? <NoteSaveStatus commitment={run.commitment} notebook={notebook} /> : undefined;
  const runPanel = (
    <PublishProgress
      run={run}
      onReset={startAnother}
      onStartClose={() => startClose(run.base, run.quote)}
      onCloseAgain={(opener) => askClose({ base: run.base, quote: run.quote }, opener)}
      notes={noteStatus}
    />
  );
  /** A leader who has sent nothing yet: one line instead of two empty sections and an unlock for nothing. */
  const firstTime = !!leader.data && leader.data.signals === 0 && history.length === 0 && run.step === "idle";
  // On phones, a leader with open trades sees them before the form (decided once, so the page does not jump back).
  const [tradesFirstSeen, setTradesFirstSeen] = useState(false);
  if (!tradesFirstSeen && openPositions.length > 0) setTradesFirstSeen(true);
  const tradesFirst = !wide && tradesFirstSeen;

  const publishingAs = (
    <p className="flex items-center gap-0.5 text-xs text-muted-foreground" data-testid="publishing-as">
      <span>
        Publishing as{" "}
        <span className="font-mono" translate="no" title={address}>
          {shortAddress(address)}
        </span>
      </span>
      <Hint label="what this browser keeps">
        <p>
          This browser keeps the commitments you sent and which vaults copied each. Each signal&apos;s full details (pair, size, prices) go to your
          private notebook, encrypted here with a key only your wallet can make; if you decline that signature, they stay in this browser only.
        </p>
      </Hint>
    </p>
  );

  // The ticket: from 1024 px the left column, held in view while the trades scroll (its own
  // scroll when it is taller than the window); below, one column in the order the leader needs.
  const ticket = (
    <div
      key="ticket"
      className="flex min-w-0 flex-col gap-4 lg:sticky lg:top-20 lg:col-start-1 lg:row-span-4 lg:row-start-1 lg:-mx-1 lg:max-h-[calc(100dvh-6rem)] lg:self-start lg:overflow-y-auto lg:px-1 lg:pb-1 lg:[scrollbar-width:thin]"
      data-testid="publish-area"
    >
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
          aside={publishingAs}
        />
      </div>
      {fromForm ? runPanel : <SealedPreview key={leader.data ? "ready" : "loading"} value={form} defaultOpen={firstTime} />}
    </div>
  );

  const finishedText = finishedNow === null ? null : finishedNow.capped ? `${finishedNow.count.toLocaleString("en-US")}+` : finishedNow.count.toLocaleString("en-US");
  const stats = (
    <RecordStats
      key="stats"
      leader={leader}
      view={view}
      finished={finishedText}
      finishedUpdating={waiting && indexWait?.kind === "close"}
      className="lg:col-start-2"
    />
  );

  const tradesArea: ReactNode = firstTime ? (
    <div key="trades" className="min-w-0 lg:col-start-2">
      <TradesNotYet />
    </div>
  ) : (
    <div key="trades" className="flex min-w-0 flex-col gap-10 lg:col-start-2" data-testid="trades-area">
      <OpenTrades
        address={address}
        session={session}
        view={{ ...privateView, notebookError: notebook.error }}
        query={openTrades}
        wait={polling ? indexWait : null}
        notes={shownNotes}
        commitmentOf={commitmentOf}
        busy={busy}
        closeRun={closing && run.step !== "idle" ? runPanel : undefined}
        closingOf={closingOf}
        onCloseNow={askClose}
        onPartialClose={partialClose}
      />
      <TradeHistory address={address} />
    </div>
  );

  const recent = (
    <RecentSignals
      key="recent"
      leader={leader}
      view={view}
      notes={shownNotes}
      notebook={<NotebookBar notebook={notebook} view={privateView.state} />}
      className="lg:col-start-2"
    />
  );

  return (
    <>
      <StudioHeader address={address} share={<ShareDialog address={address} counts={counts} updating={{ signals: !!view?.signalsUpdating, trades: !!view?.tradesUpdating }} />} />
      <div className="grid grid-cols-1 items-start gap-12 lg:grid-cols-[22rem_minmax(0,1fr)] lg:grid-rows-[auto_auto_auto_1fr] lg:gap-x-8 lg:gap-y-12">
        {tradesFirst && (
          // Phones: in the dock; 768 to 1023 px: here, above the trades.
          <div key="new" className="flex empty:hidden">
            <PageAction>
              <Button onClick={newSignal} data-testid="new-signal">
                <SendIcon data-icon="inline-start" aria-hidden="true" />
                New signal
              </Button>
            </PageAction>
          </div>
        )}
        {tradesFirst ? [tradesArea, ticket, stats, recent] : [ticket, stats, tradesArea, recent]}
      </div>

      <CloseDialog
        request={closeRequest}
        onCancel={() => setCloseRequest(null)}
        onConfirm={(pair) => {
          setCloseRequest(null);
          closeNow(pair);
        }}
        resultHeadingId={RUN_HEADING_ID}
      />
    </>
  );
}

/**
 * Focus the form's control that `selector` names and scroll it to the middle of the screen, clear of
 * the sticky header and of a phone's bottom dock (the form's top alone can leave it under the dock).
 * Without that control, the form's top comes into view.
 */
function focusInForm(form: HTMLElement | null, selector: string) {
  const behavior = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
  const control = form?.querySelector<HTMLElement>(selector);
  if (!control) {
    form?.scrollIntoView({ block: "start", behavior });
    return;
  }
  control.focus({ preventScroll: true });
  control.scrollIntoView({ block: "center", behavior });
}
