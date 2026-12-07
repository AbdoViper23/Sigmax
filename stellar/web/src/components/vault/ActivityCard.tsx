import { CircleAlertIcon, CircleSlashIcon } from "lucide-react";
import { useState } from "react";

import { Hint } from "@/components/sigmax/Hint";
import { Section } from "@/components/sigmax/Section";
import { Button } from "@/components/ui/button";
import { formatDateTime, formatRelative, plural } from "@/lib/format";
import { missedOutcomes, outcomeSentence, useVaultOutcomes, type OwnerSession, type VaultOutcome } from "@/lib/portfolio";

/**
 * The signals this vault did not copy, each with the reason the relay recorded
 * (`GET /vaults/:vault/outcomes`, kept for the signals Sigmax's relay ran itself). The trades it
 * did copy are listed in their positions (Open trades and History), so they are not repeated here.
 * Renders nothing when every signal was copied, or when the relay keeps no outcomes. The owner's
 * alone (round 3, decision 1): read only while the owner's `session` is unlocked.
 */
export function ActivityCard({ vault, session }: { vault: string; session: OwnerSession }) {
  const outcomes = useVaultOutcomes(vault, session);
  if (session.status !== "unlocked") return null;
  const missed = missedOutcomes(outcomes.data);
  if (missed.length === 0) return null;
  const skipped = missed.filter((o) => o.status === "skipped").length;
  const failed = missed.length - skipped;
  const counts = [skipped && `${skipped} skipped`, failed && `${failed} failed`].filter(Boolean).join(", ");
  return (
    <Section
      id="not-copied"
      title="Signals not copied"
      collapsible={{ defaultOpen: false, summary: counts }}
      description={
        <span className="inline-flex items-center gap-1">
          Only you see this.
          <Hint label="signals not copied">Recorded for the signals Sigmax&apos;s relay ran. A skip caused by this vault&apos;s own limits is the vault doing its job.</Hint>
        </span>
      }
    >
      <MissedList outcomes={missed} />
    </Section>
  );
}

const MISSED_SHOWN = 5;

/** Signals this vault skipped or failed, newest first, each with the reason the relay recorded. */
function MissedList({ outcomes }: { outcomes: VaultOutcome[] }) {
  const [all, setAll] = useState(false);
  const shown = all ? outcomes : outcomes.slice(0, MISSED_SHOWN);
  return (
    <div className="flex flex-col gap-3" data-testid="activity-missed">
      <ul className="flex flex-col divide-y rounded-lg border">
        {shown.map((o) => (
          <li key={o.signal} className="flex items-start gap-3 px-3 py-2.5 text-sm" data-testid="missed-outcome" data-status={o.status} data-reason={o.reason ?? undefined}>
            {o.status === "failed" ? (
              <CircleAlertIcon className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden="true" />
            ) : (
              <CircleSlashIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            )}
            <span className="min-w-0 flex-1">{outcomeSentence(o)}</span>
            <time dateTime={o.at} title={formatDateTime(o.at)} className="shrink-0 text-xs whitespace-nowrap text-muted-foreground">
              {formatRelative(o.at)}
            </time>
          </li>
        ))}
      </ul>
      {outcomes.length > MISSED_SHOWN && (
        <Button variant="ghost" size="sm" className="-ml-2.5 self-start" onClick={() => setAll((a) => !a)} aria-expanded={all}>
          {all ? "Show fewer" : `Show ${plural(outcomes.length - MISSED_SHOWN, "more signal", "more signals")}`}
        </Button>
      )}
    </div>
  );
}
