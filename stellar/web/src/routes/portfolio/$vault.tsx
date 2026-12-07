import { createFileRoute, Link } from "@tanstack/react-router";
import { CircleAlertIcon, EyeIcon, KeyRoundIcon, ShieldCheckIcon, TriangleAlertIcon } from "lucide-react";

import { Address } from "@/components/sigmax/Address";
import { AddressAvatar } from "@/components/sigmax/AddressAvatar";
import { ButtonLink } from "@/components/sigmax/ButtonLink";
import { Page, PageHeader } from "@/components/sigmax/PageHeader";
import { Section } from "@/components/sigmax/Section";
import { EmptyState, ErrorState, LoadingState } from "@/components/sigmax/states";
import { StatusBadge } from "@/components/sigmax/StatusBadge";
import { TxStatus } from "@/components/sigmax/TxSteps";
import { WalletButton } from "@/components/sigmax/WalletButton";
import { WalletProblem } from "@/components/sigmax/WalletNotice";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ActivityCard } from "@/components/vault/ActivityCard";
import { BalancesCard } from "@/components/vault/BalancesCard";
import { CopyingCard } from "@/components/vault/CopyingCard";
import { FundsCard } from "@/components/vault/FundsCard";
import { FundsSheet } from "@/components/vault/FundsSheet";
import { HistoryCard } from "@/components/vault/HistoryCard";
import { LimitsCard } from "@/components/vault/LimitsCard";
import { OpenTradesCard } from "@/components/vault/OpenTradesCard";
import { OwnershipCard } from "@/components/vault/OwnershipCard";
import { ReadOnlySummary } from "@/components/vault/ReadOnlySummary";
import { isContractAddress } from "@/lib/address";
import { chain } from "@/lib/deployment";
import { formatRelative, shortAddress, toDate } from "@/lib/format";
import { useMediaQuery, WIDE } from "@/lib/media";
import { titled } from "@/lib/meta";
import { delegationState } from "@/lib/policy";
import { formatDateTimeZone, managesVault, pk, statusLabel, statusTone, vaultStatus, vaultViewer, type Viewer } from "@/lib/portfolio";
import { qk, usePendingOwner, useVault, useVaultCheck } from "@/lib/queries";
import { useSession } from "@/lib/session";
import { useTx, type TxController } from "@/lib/tx";
import type { VaultView } from "@/lib/vault";
import { useWallet } from "@/lib/wallet/context";

export const Route = createFileRoute("/portfolio/$vault")({
  head: ({ params }) => titled(`Vault ${shortAddress(params.vault)}`)(),
  component: VaultPage,
});

function VaultPage() {
  const { vault } = Route.useParams();
  if (!isContractAddress(vault)) {
    return (
      <Page narrow>
        <EmptyState
          headingLevel={1}
          title="This is not a vault address"
          description="Vault links end in a contract address that starts with C and has 56 characters. Open the vault from your portfolio instead."
          action={
            <ButtonLink to="/portfolio" variant="outline">
              Open your portfolio
            </ButtonLink>
          }
        />
      </Page>
    );
  }
  // Keyed: a different vault starts from nothing, so no action can target one vault with another's state.
  return <VaultDetail key={vault} vault={vault} />;
}

function VaultDetail({ vault }: { vault: string }) {
  const q = useVault(vault);
  return (
    <Page>
      <PageHeader media={<AddressAvatar address={vault} size={56} className="mt-1" />} title={<span translate="no">Vault {shortAddress(vault)}</span>}>
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2">
          <Address value={vault} chars={8} className="text-sm text-muted-foreground" />
          {q.data && <HeaderBadges view={q.data} />}
        </div>
        {q.data?.state && (
          <p className="mt-2 flex flex-wrap items-center gap-x-1.5 text-sm text-muted-foreground">
            Follows <Address value={q.data.state.policy.leader} avatar leaderLink className="text-foreground" />
          </p>
        )}
      </PageHeader>
      {q.isPending ? (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]" aria-busy="true">
          <Section title="Balances">
            <Skeleton className="h-10 w-40" />
            <Skeleton className="h-24 w-full" />
          </Section>
          <Section title="Copying">
            <Skeleton className="h-5 w-32" />
            <Skeleton className="h-16 w-full" />
          </Section>
          <LoadingState label="Reading the vault from the chain…" className="sr-only" />
        </div>
      ) : q.isError ? (
        <ErrorState title="This vault could not be read" error={q.error} onRetry={() => void q.refetch()} />
      ) : (
        <VaultBody view={q.data} />
      )}
    </Page>
  );
}

/** Status and verification, beside the address. "Verified" links to how anyone can check it. */
function HeaderBadges({ view }: { view: VaultView }) {
  const check = useVaultCheck(view);
  const status = vaultStatus(view, check.data);
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="vault-badges">
      <StatusBadge tone={statusTone[status]}>{statusLabel[status]}</StatusBadge>
      {check.data?.ok && (
        <Link
          to="/network"
          hash="contracts"
          className="rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
          title="This vault runs Sigmax's published vault code and is bound to its registries and the Reflector oracle. See how to check it."
          data-testid="verified-badge"
        >
          <StatusBadge tone="success">
            <ShieldCheckIcon aria-hidden="true" />
            Verified
            <span className="sr-only">: runs Sigmax&apos;s published vault code. How to check it</span>
          </StatusBadge>
        </Link>
      )}
    </div>
  );
}

function VaultBody({ view }: { view: VaultView }) {
  const wallet = useWallet();
  const me = wallet.address;
  const check = useVaultCheck(view);
  const pendingQ = usePendingOwner(view.vault);
  const pending = pendingQ.isError ? undefined : pendingQ.data;
  const tx = useTx();
  // The owner's private view of this vault (open trades, signals not copied): locked for everyone else.
  const session = useSession(view.owner);

  const status = vaultStatus(view, check.data);
  const viewer = vaultViewer(view.owner, me, wallet.networkOk, pending);
  const manage = managesVault(viewer);
  const isOwner = viewer === "owner";
  const ownerReason = viewer === "owner-wrong-network" ? "Switch your wallet to this network to manage the vault." : null;
  const verified = check.isPending ? undefined : check.data?.ok === true;
  const wide = useMediaQuery(WIDE);
  const funds = { view, me, isOwner, verified, ownerReason, tx };

  return (
    <div className="flex flex-col gap-6">
      <Notices view={view} viewer={viewer} me={me} pending={pending} verified={verified} checkReason={check.data && !check.data.ok ? check.data.reason : undefined} tx={tx} />
      {/* Below 1024 px the Funds card opens from Deposit and Withdraw (the phone dock); from 1024 px it
          heads the rail. One Funds card either way. */}
      {manage && !wide && <FundsSheet {...funds} />}
      {/* DOM order is the phone order: Balances, Open trades, History, the controls, then the folded
          Signals not copied and Ownership. From 1024 px the aside is the right-hand column. */}
      <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,1fr)_22rem] lg:grid-rows-[auto_auto_auto_auto_auto_1fr]">
        <div className="lg:col-start-1 lg:row-start-1">
          <BalancesCard view={view} owner={manage} />
        </div>
        <div className="lg:col-start-1">
          <OpenTradesCard view={view} me={me} isOwner={isOwner} ownerReason={ownerReason} session={session} />
        </div>
        <div className="lg:col-start-1">
          <HistoryCard vault={view.vault} />
        </div>
        <aside className="flex flex-col gap-6 lg:col-start-2 lg:row-span-6 lg:row-start-1 lg:self-start" aria-label={manage ? "Vault controls" : "Vault summary"}>
          {manage ? (
            <>
              {wide && <FundsCard {...funds} />}
              <CopyingCard view={view} status={status} isOwner={isOwner} ownerReason={ownerReason} tx={tx} />
            </>
          ) : (
            <ReadOnlySummary view={view} status={status} pending={pending} />
          )}
          <LimitsCard view={view} manage={manage} isOwner={isOwner} ownerReason={ownerReason} tx={tx} />
        </aside>
        <div className="empty:hidden lg:col-start-1">
          <ActivityCard vault={view.vault} session={session} />
        </div>
        {manage && (
          <div className="lg:col-start-1">
            {/* Mounted once the pending-owner read settles, so a pending handover opens it. */}
            <OwnershipCard key={pendingQ.isPending ? "reading" : "read"} view={view} me={me} isOwner={isOwner} ownerReason={ownerReason} pending={pending} tx={tx} />
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * What needs the visitor's attention before anything else, most serious first. A visitor gets one
 * callout (guest, another account, or the proposed owner's Accept); the copying-period alerts are
 * for the owner, who can act on them.
 */
function Notices({
  view,
  viewer,
  me,
  pending,
  verified,
  checkReason,
  tx,
}: {
  view: VaultView;
  viewer: Viewer;
  me: string | null;
  pending: string | null | undefined;
  verified: boolean | undefined;
  checkReason: string | undefined;
  tx: TxController;
}) {
  const policy = view.state?.policy;
  const d = policy ? delegationState(policy.expiresAt) : null;
  const manage = managesVault(viewer);

  return (
    <>
      {viewer === "pending-owner" && me && pending && <AcceptOwnership view={view} me={me} tx={tx} />}
      {view.state && verified === false && (
        <Alert variant="destructive" data-testid="verify-failed">
          <CircleAlertIcon aria-hidden="true" />
          <AlertTitle>Do not deposit into this vault</AlertTitle>
          <AlertDescription>
            It failed verification: {checkReason}. Deposits are off. The owner can still withdraw and pause.
          </AlertDescription>
        </Alert>
      )}
      {!view.state && manage && (
        <Alert variant="warning" role="none">
          <TriangleAlertIcon aria-hidden="true" />
          <AlertTitle>Limited view</AlertTitle>
          <AlertDescription>
            This app could not read the vault&apos;s policy. It may be a vault of an older contract version. Its balances below are read directly; you can
            still withdraw and pause.
          </AlertDescription>
        </Alert>
      )}
      {manage && d?.expired && (
        <Alert variant="destructive" role="none" data-testid="delegation-expired">
          <CircleAlertIcon aria-hidden="true" />
          <AlertTitle>The copying period has ended</AlertTitle>
          <AlertDescription>The enclave can no longer trade this vault. Renew it under Copying, or set a new length under Limits, to start copying again.</AlertDescription>
        </Alert>
      )}
      {manage && d?.endsSoon && (
        <Alert variant="warning" role="none" data-testid="delegation-ending">
          <TriangleAlertIcon aria-hidden="true" />
          <AlertTitle>The copying period ends {formatRelative(toDate(policy!.expiresAt))}</AlertTitle>
          <AlertDescription>Copying stops on {formatDateTimeZone(toDate(policy!.expiresAt))}. Renew it under Copying to keep copying.</AlertDescription>
        </Alert>
      )}
      {viewer === "guest" ? (
        <Alert variant="info" role="none" data-testid="guest-callout">
          <EyeIcon aria-hidden="true" />
          <AlertTitle>You are viewing this vault as a guest</AlertTitle>
          <AlertDescription className="flex flex-col items-start gap-2">
            <p>
              Its balances, limits and finished trades are public. Only the owner can deposit, withdraw, pause or change the limits: connect the owner&apos;s wallet to
              manage it.
            </p>
            <WalletButton />
            <WalletProblem className="bg-card" />
          </AlertDescription>
        </Alert>
      ) : viewer === "other" ? (
        <Alert variant="info" role="none" data-testid="not-owner">
          <EyeIcon aria-hidden="true" />
          <AlertTitle>This vault belongs to another account</AlertTitle>
          <AlertDescription>
            Only its owner, {shortAddress(view.owner)}, can deposit, withdraw, pause or change the limits. You can see what it holds, its limits and its finished
            trades.
          </AlertDescription>
        </Alert>
      ) : null}
    </>
  );
}

/** The connected wallet is the proposed owner: one step to take the vault over. */
function AcceptOwnership({ view, me, tx }: { view: VaultView; me: string; tx: TxController }) {
  const accept = () =>
    void tx.start({
      action: "accept",
      label: "Accept ownership",
      doneText: "You own this vault now. It is listed in your portfolio.",
      send: (signer, source) => chain.acceptOwner(source, signer, view.vault),
      invalidate: [qk.vault(view.vault), qk.ownedVaults(me), qk.ownedVaults(view.owner), pk.scan(me), qk.pendingOwner(view.vault)],
    });
  return (
    <Alert variant="info" role="none" data-testid="accept-ownership">
      <KeyRoundIcon aria-hidden="true" />
      <AlertTitle>You are the proposed new owner of this vault</AlertTitle>
      <AlertDescription className="flex flex-col items-start gap-3">
        <p>
          {shortAddress(view.owner)} proposed to hand it over to you. Accepting makes your wallet its owner: you can then withdraw, pause and change the limits,
          and they no longer can.
        </p>
        <Button onClick={accept} disabled={tx.busy}>
          Accept ownership
        </Button>
        <TxStatus tx={tx} actions={["accept"]} className="w-full" />
      </AlertDescription>
    </Alert>
  );
}
