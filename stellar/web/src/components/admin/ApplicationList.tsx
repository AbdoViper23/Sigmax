import { useQuery, useQueryClient } from "@tanstack/react-query";
import { LockIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { Address } from "@/components/sigmax/Address";
import { ExternalLink } from "@/components/sigmax/ExternalLink";
import { Section } from "@/components/sigmax/Section";
import { ErrorState, LoadingState } from "@/components/sigmax/states";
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
import { cardClass } from "@/components/ui/card";
import { NoMessageSigning, useCanSignMessages } from "@/components/wallet/MessageSigning";
import { contactHref } from "@/lib/apply";
import { demoBlocked } from "@/lib/demo/blocked";
import { DEMO } from "@/lib/demo/flag";
import { errorMessage, formatDateTime, shortAddress } from "@/lib/format";
import { qk } from "@/lib/queries";
import { relay, RelayError, type Application, type LeaderDecision } from "@/lib/relay";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";
import { WalletError } from "@/lib/wallet/adapter";

const DONE: Record<LeaderDecision, string> = { approve: "Approved", reject: "Rejected", remove: "Removed" };

/** A failed decision in words for the admin. */
function decisionProblem(e: unknown): string {
  if (e instanceof WalletError && e.code === "rejected") return "You declined in your wallet, so nothing changed.";
  if (e instanceof RelayError && e.status === 0) return "The Sigmax relay did not answer. Nothing changed; try again.";
  const m = errorMessage(e);
  return m.charAt(0).toUpperCase() + m.slice(1);
}

/**
 * The admin's desk: unlock with the admin session (one message signature), then the pending
 * applications (Approve, Reject), the approved leaders (Remove, after a confirmation) and the
 * rejected ones (folded). Every applicant field is rendered as text; the contact is a link only
 * when it is an https link on x.com, twitter.com or t.me (`contactHref`).
 */
export function ApplicationList({ address }: { address: string }) {
  const qc = useQueryClient();
  const session = useSession(address);
  const canSign = useCanSignMessages();
  const unlocked = session.status === "unlocked";
  const list = useQuery({
    queryKey: qk.adminApplications(address),
    queryFn: () => session.run((token) => relay.adminApplications({ token })),
    enabled: unlocked,
    staleTime: 0,
  });
  // Applicants' details stay only while the admin's session is open in this tab.
  useEffect(() => {
    if (!unlocked) qc.removeQueries({ queryKey: qk.adminApplications(address) });
  }, [unlocked, qc, address]);

  /** The decision being sent, as `${action}:${address}`. */
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null);
  const noticeRef = useRef<HTMLParagraphElement>(null);
  const [removing, setRemoving] = useState<{ address: string; opener: HTMLElement | null } | null>(null);
  const confirmed = useRef(false);

  const decide = async (target: string, action: LeaderDecision) => {
    if (DEMO) return demoBlocked();
    setBusy(`${action}:${target}`);
    setNotice(null);
    try {
      await session.run((token) => relay.decideLeader(target, action, { token }), { prompt: true });
      setNotice({ text: `${DONE[action]} ${shortAddress(target)}.`, error: false });
      void qc.invalidateQueries({ queryKey: qk.adminApplications(address) });
      void qc.invalidateQueries({ queryKey: qk.roles(target) });
      void qc.invalidateQueries({ queryKey: qk.leaders() });
      void qc.invalidateQueries({ queryKey: qk.leader(target) });
    } catch (e) {
      setNotice({ text: decisionProblem(e), error: true });
    } finally {
      setBusy(null);
      // The button that was pressed may be gone with its row: the result takes the focus.
      requestAnimationFrame(() => noticeRef.current?.focus());
    }
  };

  if (!canSign) return <NoMessageSigning what="the applications" className="max-w-xl" />;

  if (!unlocked) {
    const waiting = session.status === "unlocking";
    return (
      <div className={cn(cardClass, "flex max-w-xl flex-col items-start gap-3")} data-testid="admin-locked">
        <p className="text-sm text-muted-foreground">One signature that moves no funds shows the applications.</p>
        <Button onClick={() => void session.start()} disabled={waiting} data-testid="admin-unlock">
          <LockIcon data-icon="inline-start" aria-hidden="true" />
          {waiting ? "Waiting for your wallet…" : "Show applications"}
        </Button>
        {session.error && (
          <p role="alert" className="text-sm text-danger">
            {session.error}
          </p>
        )}
      </div>
    );
  }

  if (list.isPending) return <LoadingState label="Reading the applications…" />;
  if (list.isError) return <ErrorState title="The applications could not be read" error={list.error} onRetry={() => void list.refetch()} />;

  const { pending, decided, approved } = list.data;
  const rejected = decided.filter((a) => a.status === "rejected");
  const names = new Map(decided.map((a) => [a.address, a.name]));

  return (
    <div className="flex flex-col gap-6">
      <p ref={noticeRef} tabIndex={-1} role="status" className={cn("text-sm outline-none empty:hidden", notice?.error && "text-danger")} data-testid="admin-status">
        {notice?.text}
      </p>

      <Section title="Pending" action={<Count n={pending.length} />} data-testid="admin-pending">
        {pending.length === 0 ? (
          <p className="text-sm text-muted-foreground">No applications waiting.</p>
        ) : (
          <ul className="flex flex-col">
            {pending.map((a) => (
              <ApplicationRow key={a.address} application={a}>
                <Button size="sm" onClick={() => void decide(a.address, "approve")} disabled={busy !== null} data-testid={`approve-${a.address}`}>
                  {busy === `approve:${a.address}` ? "Approving…" : "Approve"}
                </Button>
                <Button size="sm" variant="outline" onClick={() => void decide(a.address, "reject")} disabled={busy !== null} data-testid={`reject-${a.address}`}>
                  {busy === `reject:${a.address}` ? "Rejecting…" : "Reject"}
                </Button>
              </ApplicationRow>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Approved" action={<Count n={approved.length} />} data-testid="admin-approved">
        {approved.length === 0 ? (
          <p className="text-sm text-muted-foreground">No approved leaders.</p>
        ) : (
          <ul className="flex flex-col">
            {approved.map((leader) => (
              <li key={leader} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t py-3 first:border-t-0 first:pt-0 last:pb-0">
                <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                  {names.has(leader) && <span className="min-w-0 font-medium break-words">{names.get(leader)}</span>}
                  <Address value={leader} leaderLink />
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={(e) => setRemoving({ address: leader, opener: e.currentTarget })}
                  disabled={busy !== null}
                  data-testid={`remove-${leader}`}
                >
                  {busy === `remove:${leader}` ? "Removing…" : "Remove"}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Rejected" collapsible={{ defaultOpen: false, summary: <Count n={rejected.length} /> }} data-testid="admin-rejected">
        {rejected.length === 0 ? (
          <p className="text-sm text-muted-foreground">None.</p>
        ) : (
          <ul className="flex flex-col">
            {rejected.map((a) => (
              <ApplicationRow key={a.address} application={a} />
            ))}
          </ul>
        )}
      </Section>

      <AlertDialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
      >
        <AlertDialogContent
          className="max-w-[calc(100%-2rem)] sm:max-w-md"
          data-testid="remove-dialog"
          finalFocus={() => {
            const target = confirmed.current ? noticeRef.current : removing?.opener;
            confirmed.current = false;
            return target && target.isConnected ? target : true;
          }}
        >
          {removing && (
            <>
              <AlertDialogHeader className="place-items-start text-left">
                <AlertDialogTitle>Remove {shortAddress(removing.address)} from the list?</AlertDialogTitle>
                <AlertDialogDescription className="text-left text-pretty">
                  Sigmax stops listing them and copying their signals, including their closes. Their followers keep their funds and exit trades themselves.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Keep</AlertDialogCancel>
                <AlertDialogAction
                  onClick={() => {
                    confirmed.current = true;
                    const target = removing.address;
                    setRemoving(null);
                    void decide(target, "remove");
                  }}
                  data-testid="remove-confirm"
                >
                  Remove
                </AlertDialogAction>
              </AlertDialogFooter>
            </>
          )}
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function Count({ n }: { n: number }) {
  return (
    <Badge variant="secondary" className="tabular-nums">
      {n}
    </Badge>
  );
}

/** One application: who, how to reach them, their line, when; then the actions, if any. Text only. */
function ApplicationRow({ application: a, children }: { application: Application; children?: ReactNode }) {
  const href = contactHref(a.contact);
  const when = a.status === "pending" || !a.decidedAt ? a.createdAt : a.decidedAt;
  return (
    <li className="flex flex-col gap-2 border-t py-4 first:border-t-0 first:pt-0 last:pb-0" data-testid={`application-${a.address}`}>
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <span className="min-w-0 font-medium break-words">{a.name}</span>
        <Address value={a.address} leaderLink />
      </div>
      <p className="min-w-0 text-sm break-words">{a.style}</p>
      <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
        {href ? (
          <ExternalLink href={href} className="min-w-0 break-all">
            {href.replace(/^https:\/\//, "")}
          </ExternalLink>
        ) : (
          <span className="min-w-0 break-all">{a.contact}</span>
        )}
        <time dateTime={when}>
          {a.status === "rejected" ? "Rejected " : "Sent "}
          {formatDateTime(when)}
        </time>
      </div>
      {children && <div className="flex flex-wrap gap-2 pt-1">{children}</div>}
    </li>
  );
}
