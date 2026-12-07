import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type FormEvent, type Ref } from "react";

import { RoleCheckFailed } from "@/components/sigmax/RoleCheckFailed";
import { ErrorState, LoadingState } from "@/components/sigmax/states";
import { Button } from "@/components/ui/button";
import { cardClass } from "@/components/ui/card";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NoMessageSigning, useCanSignMessages } from "@/components/wallet/MessageSigning";
import { applicationErrors, CONTACT_MAX, NAME_MAX, reapplyFrom, STYLE_MAX, trimmedApplication } from "@/lib/apply";
import { demoBlocked } from "@/lib/demo/blocked";
import { DEMO } from "@/lib/demo/flag";
import { errorMessage, formatDateTime } from "@/lib/format";
import { qk } from "@/lib/queries";
import { relay, RelayError, type Application, type ApplicationRequest } from "@/lib/relay";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";
import { WalletError } from "@/lib/wallet/adapter";

const EMPTY: ApplicationRequest = { name: "", contact: "", style: "" };
const FIELDS = ["name", "contact", "style"] as const;

/** A failed send in words for the applicant: the relay's own reason for a 400, 409 or 429. */
function applyProblem(e: unknown): string {
  if (e instanceof WalletError && e.code === "rejected") return "You declined in your wallet, so nothing was sent.";
  if (e instanceof RelayError) {
    if (e.status === 0) return "The Sigmax relay did not answer. Check your connection, then try again.";
    const m = e.message.charAt(0).toUpperCase() + e.message.slice(1);
    return /[.!?]$/.test(m) ? m : `${m}.`;
  }
  return errorMessage(e);
}

/**
 * Studio for a connected wallet that is not an approved leader: apply to lead. The form is signed
 * in with the wallet (`useSession(address)`, one message signature, no funds), so the relay knows
 * the address is the applicant's. The application itself needs that session to be read back, so
 * the page never asks the wallet on load: "Check my application" does, or sending does.
 */
export function ApplyToLead({ address, rolesFailed = false }: { address: string; rolesFailed?: boolean }) {
  const id = useId();
  const qc = useQueryClient();
  const session = useSession(address);
  const canSign = useCanSignMessages();
  const unlocked = session.status === "unlocked";
  const application = useQuery({
    queryKey: qk.application(address),
    queryFn: () => session.run((token) => relay.application(address, { token })),
    enabled: unlocked,
    staleTime: 30_000,
    // While Sigmax decides: read it again every minute, so the studio opens once approved.
    refetchInterval: (q) => (q.state.data?.status === "pending" ? 60_000 : false),
  });

  const [form, setForm] = useState<ApplicationRequest>(EMPTY);
  const [tried, setTried] = useState(false);
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [focusStatus, setFocusStatus] = useState(false);
  const statusRef = useRef<HTMLDivElement>(null);
  const errorRef = useRef<HTMLParagraphElement>(null);

  const current = unlocked ? (application.data ?? null) : null;
  const again = current ? reapplyFrom(current) : null;
  // Rejected over 7 days ago: the form again.
  const showStatus = current !== null && !(current.status === "rejected" && again !== null && again.getTime() <= Date.now());

  // Approved since the roles were read: read them again, and the page becomes the studio.
  const approved = current?.status === "approved";
  useEffect(() => {
    if (approved) void qc.invalidateQueries({ queryKey: qk.roles(address) });
  }, [approved, qc, address]);

  // After a send, the status takes the focus (once it is on the page).
  useEffect(() => {
    if (focusStatus && statusRef.current) {
      statusRef.current.focus();
      setFocusStatus(false);
    }
  }, [focusStatus, showStatus]);

  // A failed send: its reason takes the focus (again once the form is back after a read).
  const formBack = !(unlocked && application.isPending);
  useEffect(() => {
    if (problem && formBack) errorRef.current?.focus();
  }, [problem, formBack]);

  const errors = tried ? applicationErrors(form) : {};
  const fid = (f: string) => `${id}-${f}`;

  const send = async (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    setProblem(null);
    const invalid = applicationErrors(form);
    const first = FIELDS.find((f) => invalid[f]);
    if (first) {
      document.getElementById(fid(first))?.focus();
      return;
    }
    if (DEMO) return demoBlocked();
    setSending(true);
    try {
      const sent = await session.run((token) => relay.apply(trimmedApplication(form), { token }), { prompt: true });
      // Signing in enabled the read of the application, which may answer from before this send.
      await qc.cancelQueries({ queryKey: qk.application(address) });
      qc.setQueryData(qk.application(address), sent);
      setFocusStatus(true);
    } catch (err) {
      if (err instanceof RelayError && err.status === 409) {
        // Already waiting, approved or too soon after a rejection: show where it stands instead.
        const known = await session.run((token) => relay.application(address, { token })).catch(() => null);
        void qc.invalidateQueries({ queryKey: qk.roles(address) });
        if (known) {
          await qc.cancelQueries({ queryKey: qk.application(address) });
          qc.setQueryData(qk.application(address), known);
          setFocusStatus(true);
        } else setProblem(applyProblem(err));
      } else setProblem(applyProblem(err));
    } finally {
      setSending(false);
    }
  };

  const busy = sending || session.status === "unlocking";
  return (
    <section aria-labelledby={`${id}-title`} className={cn(cardClass, "flex max-w-xl flex-col gap-5")} data-testid="apply-to-lead">
      <div className="flex flex-col gap-1">
        <h2 id={`${id}-title`} className="text-xl font-semibold tracking-tight">
          Apply to lead
        </h2>
        <p className="text-sm text-muted-foreground">Sigmax lists leaders it has approved. Tell us who you are.</p>
      </div>

      {!canSign ? (
        <NoMessageSigning what="the application" />
      ) : approved && rolesFailed ? (
        // Approved, but the roles could not be read again: say so rather than "opening" forever.
        <RoleCheckFailed address={address} />
      ) : unlocked && application.isPending && !sending ? (
        // Not while sending: signing in starts this read, and the form stays until the answer.
        <LoadingState label="Reading your application…" rows={2} />
      ) : showStatus && current ? (
        <ApplicationStatus ref={statusRef} application={current} again={again} />
      ) : (
        <>
          {unlocked && application.isError && (
            <ErrorState title="Your application could not be read" error={application.error} onRetry={() => void application.refetch()} />
          )}
          <form onSubmit={send} noValidate className="flex flex-col gap-5" data-testid="apply-form">
            <FieldGroup className="gap-5">
              <Field>
                <FieldLabel htmlFor={fid("name")}>Name</FieldLabel>
                <Input
                  id={fid("name")}
                  name="name"
                  value={form.name}
                  onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                  maxLength={NAME_MAX}
                  autoComplete="nickname"
                  aria-invalid={errors.name ? true : undefined}
                  aria-describedby={errors.name ? `${fid("name")}-error` : undefined}
                  data-testid="apply-name"
                />
                {errors.name && <FieldError id={`${fid("name")}-error`}>{errors.name}</FieldError>}
              </Field>
              <Field>
                <FieldLabel htmlFor={fid("contact")}>X or Telegram link</FieldLabel>
                <Input
                  id={fid("contact")}
                  name="contact"
                  type="url"
                  inputMode="url"
                  value={form.contact}
                  onChange={(e) => setForm((f) => ({ ...f, contact: e.target.value }))}
                  maxLength={CONTACT_MAX}
                  placeholder="https://x.com/you"
                  autoComplete="url"
                  spellCheck={false}
                  aria-invalid={errors.contact ? true : undefined}
                  aria-describedby={errors.contact ? `${fid("contact")}-error` : undefined}
                  data-testid="apply-contact"
                />
                {errors.contact && <FieldError id={`${fid("contact")}-error`}>{errors.contact}</FieldError>}
              </Field>
              <Field>
                <FieldLabel htmlFor={fid("style")}>Your trading in one line</FieldLabel>
                <Input
                  id={fid("style")}
                  name="style"
                  value={form.style}
                  onChange={(e) => setForm((f) => ({ ...f, style: e.target.value }))}
                  maxLength={STYLE_MAX}
                  aria-invalid={errors.style ? true : undefined}
                  aria-describedby={errors.style ? `${fid("style")}-error` : undefined}
                  data-testid="apply-style"
                />
                {errors.style && <FieldError id={`${fid("style")}-error`}>{errors.style}</FieldError>}
              </Field>
            </FieldGroup>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <Button type="submit" disabled={busy} data-testid="apply-submit">
                {!busy ? "Sign and send" : session.status === "unlocking" ? "Waiting for your wallet…" : "Sending…"}
              </Button>
              {!unlocked && (
                <Button type="button" variant="link" className="px-0" disabled={busy} onClick={() => void session.start()} data-testid="apply-check">
                  Check my application
                </Button>
              )}
            </div>
            {(problem ?? session.error) && (
              <p ref={errorRef} tabIndex={-1} role="alert" className="text-sm text-danger outline-none" data-testid="apply-error">
                {problem ?? session.error}
              </p>
            )}
          </form>
        </>
      )}
    </section>
  );
}

/** Where the application stands. Takes the focus after a send. */
function ApplicationStatus({ application, again, ref }: { application: Application; again: Date | null; ref: Ref<HTMLDivElement> }) {
  const [title, line] =
    application.status === "pending"
      ? ["Your application is with Sigmax", `Sent ${formatDateTime(application.createdAt)}. Your studio opens here once Sigmax approves it.`]
      : application.status === "approved"
        ? ["You are approved", "Opening your studio…"]
        : // A rejection and a removal read the same on the relay: one wording true for both.
          ["You are not an approved leader", `Sigmax declined your application or removed you from its leaders. ${again ? `You may apply again from ${formatDateTime(again)}.` : "You may apply again later."}`];
  return (
    <div ref={ref} tabIndex={-1} role="status" className="flex flex-col gap-1 rounded-lg border bg-muted/40 p-4 outline-none focus-visible:ring-2 focus-visible:ring-ring" data-testid="apply-status" data-status={application.status}>
      <p className="font-medium">{title}</p>
      <p className="text-sm text-muted-foreground">{line}</p>
    </div>
  );
}
