import { createFileRoute } from "@tanstack/react-router";
import { CircleAlertIcon, EyeIcon, KeyRoundIcon, SearchXIcon, ShieldCheckIcon, TriangleAlertIcon } from "lucide-react";

import { Address } from "@/components/sigmax/Address";
import { AddressAvatar } from "@/components/sigmax/AddressAvatar";
import { ButtonLink } from "@/components/sigmax/ButtonLink";
import { Page, PageHeader } from "@/components/sigmax/PageHeader";
import { EmptyState, ErrorState, LoadingState } from "@/components/sigmax/states";
import { StatusBadge } from "@/components/sigmax/StatusBadge";
import { WalletButton } from "@/components/sigmax/WalletButton";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ActivityCard } from "@/components/vault/ActivityCard";
import { BalancesCard } from "@/components/vault/BalancesCard";
import { CopyingCard } from "@/components/vault/CopyingCard";
import { FundsCard } from "@/components/vault/FundsCard";
import { LimitsCard } from "@/components/vault/LimitsCard";
import { OwnershipCard } from "@/components/vault/OwnershipCard";
import { TxStatus } from "@/components/sigmax/TxSteps";
import { isContractAddress } from "@/lib/address";
import { chain } from "@/lib/deployment";
import { formatRelative, shortAddress, toDate } from "@/lib/format";
import { titled } from "@/lib/meta";
import { delegationState } from "@/lib/policy";
import { pk, statusLabel, statusTone, vaultStatus } from "@/lib/portfolio";
import { useTx, type TxController } from "@/lib/tx";
import { qk, usePendingOwner, useVault, useVaultCheck } from "@/lib/queries";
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
          icon={SearchXIcon}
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
      <PageHeader
        media={<AddressAvatar address={vault} size={56} className="mt-1" />}
        title={<span translate="no">Vault {shortAddress(vault)}</span>}
        actions={q.data ? <HeaderBadges view={q.data} /> : undefined}
      >
        <Address value={vault} chars={8} className="mt-2 text-sm text-muted-foreground" />
        {q.data?.state && (
          <p className="mt-2 flex flex-wrap items-center gap-x-1.5 text-sm text-muted-foreground">
            Follows <Address value={q.data.state.policy.leader} avatar leaderLink className="text-foreground" />
          </p>
        )}
      </PageHeader>
      {q.isPending ? (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
          <Skeleton className="h-64 rounded-xl" />
          <Skeleton className="h-64 rounded-xl" />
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

/** Status and verification, beside the title. */
function HeaderBadges({ view }: { view: VaultView }) {
  const check = useVaultCheck(view);
  const status = vaultStatus(view, check.data);
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="vault-badges">
      <StatusBadge tone={statusTone[status]}>{statusLabel[status]}</StatusBadge>
      {check.data?.ok && (
        <StatusBadge tone="success">
          <ShieldCheckIcon aria-hidden="true" />
          Verified
        </StatusBadge>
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

  const status = vaultStatus(view, check.data);
  const isOwner = !!me && me === view.owner && wallet.networkOk;
  const ownerReason = !me
    ? "Connect the owner's wallet to manage this vault."
    : !wallet.networkOk
      ? "Switch your wallet to this network to manage the vault."
      : me !== view.owner
        ? `Only the owner, ${shortAddress(view.owner)}, can do this.`
        : null;
  const verified = check.isPending ? undefined : check.data?.ok === true;

  return (
    <div className="flex flex-col gap-6">
      <Notices view={view} me={me} pending={pending} verified={verified} checkReason={check.data && !check.data.ok ? check.data.reason : undefined} tx={tx} />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem] lg:grid-rows-[auto_auto_auto_1fr]">
        <div className="lg:col-start-1 lg:row-start-1">
          <BalancesCard view={view} />
        </div>
        <aside className="flex flex-col gap-6 lg:col-start-2 lg:row-span-4 lg:row-start-1 lg:self-start" aria-label="Vault controls">
          <FundsCard view={view} me={me} isOwner={isOwner} verified={verified} ownerReason={ownerReason} tx={tx} />
          <CopyingCard view={view} status={status} isOwner={isOwner} ownerReason={ownerReason} tx={tx} />
        </aside>
        <div className="lg:col-start-1">
          <ActivityCard vault={view.vault} />
        </div>
        <div className="lg:col-start-1">
          <LimitsCard view={view} isOwner={isOwner} ownerReason={ownerReason} tx={tx} />
        </div>
        <div className="lg:col-start-1">
          <OwnershipCard view={view} me={me} isOwner={isOwner} ownerReason={ownerReason} pending={pending} tx={tx} />
        </div>
      </div>
    </div>
  );
}

/** What needs the visitor's attention before anything else, most serious first. */
function Notices({
  view,
  me,
  pending,
  verified,
  checkReason,
  tx,
}: {
  view: VaultView;
  me: string | null;
  pending: string | null | undefined;
  verified: boolean | undefined;
  checkReason: string | undefined;
  tx: TxController;
}) {
  const policy = view.state?.policy;
  const d = policy ? delegationState(policy.expiresAt) : null;
  const isPendingOwner = !!me && !!pending && pending === me;

  return (
    <>
      {isPendingOwner && <AcceptOwnership view={view} me={me} tx={tx} />}
      {view.state && verified === false && (
        <Alert variant="destructive" data-testid="verify-failed">
          <CircleAlertIcon aria-hidden="true" />
          <AlertTitle>Do not deposit into this vault</AlertTitle>
          <AlertDescription>
            It failed verification: {checkReason}. Deposits are off. The owner can still withdraw and pause.
          </AlertDescription>
        </Alert>
      )}
      {!view.state && (
        <Alert variant="warning" role="none">
          <TriangleAlertIcon aria-hidden="true" />
          <AlertTitle>Limited view</AlertTitle>
          <AlertDescription>
            This app could not read the vault&apos;s policy. It may be a vault of an older contract version. Its balances below are read directly; the owner
            can still withdraw and pause.
          </AlertDescription>
        </Alert>
      )}
      {d?.expired && (
        <Alert variant="destructive" role="none" data-testid="delegation-expired">
          <CircleAlertIcon aria-hidden="true" />
          <AlertTitle>The copying period has ended</AlertTitle>
          <AlertDescription>The enclave can no longer trade this vault. Renew it under Copying, or set a new length under Limits, to start copying again.</AlertDescription>
        </Alert>
      )}
      {d?.endsSoon && (
        <Alert variant="warning" role="none" data-testid="delegation-ending">
          <TriangleAlertIcon aria-hidden="true" />
          <AlertTitle>The copying period ends {formatRelative(toDate(policy!.expiresAt))}</AlertTitle>
          <AlertDescription>Copying stops then. Renew it under Copying to keep copying.</AlertDescription>
        </Alert>
      )}
      {verified === true && (
        <p className="flex items-center gap-1.5 text-sm text-muted-foreground" data-testid="verified-note">
          <ShieldCheckIcon aria-hidden="true" className="size-4 text-success" />
          Verified: this vault runs Sigmax&apos;s published vault code and is bound to its registries and the Reflector oracle.
        </p>
      )}
      {!me ? (
        <Alert variant="info" role="none">
          <EyeIcon aria-hidden="true" />
          <AlertTitle>You are viewing this vault as a guest</AlertTitle>
          <AlertDescription className="flex flex-col items-start gap-2">
            <p>Everything here is public on-chain. Connect the owner&apos;s wallet to deposit, withdraw, pause or change the limits.</p>
            <WalletButton />
          </AlertDescription>
        </Alert>
      ) : me !== view.owner && !isPendingOwner ? (
        <Alert variant="info" role="none" data-testid="not-owner">
          <EyeIcon aria-hidden="true" />
          <AlertTitle>This vault belongs to another account</AlertTitle>
          <AlertDescription>
            Only its owner, {shortAddress(view.owner)}, can deposit, withdraw, pause or change the limits. You can see everything it holds and every trade it copied.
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
      invalidate: [qk.vault(view.vault), qk.ownedVaults(me), qk.ownedVaults(view.owner), pk.scan(me)],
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
