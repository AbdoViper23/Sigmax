import { TxLink } from "@/components/sigmax/TxLink";
import { formatDateTime, formatPercent, formatRelative } from "@/lib/format";
import { COPY_RATE_FORMULA, copyRate, signalOutcome } from "@/lib/leaders";
import type { LeaderSignal } from "@/lib/relay";
import { cn } from "@/lib/utils";

const TONE = { success: "bg-success", warning: "bg-warning", danger: "bg-danger" } as const;

/**
 * The profile's memorable element: the leader's record as a ledger, newest first. Each signal is a
 * row with when it was committed and a bar of the vaults that copied it (copied, skipped and failed
 * when this relay ran it; copies seen on-chain otherwise), scaled to the busiest signal shown.
 */
export function SignalList({ signals }: { signals: LeaderSignal[] }) {
  const max = Math.max(1, ...signals.map((s) => s.vaults.submitted + (s.vaults.skipped ?? 0) + (s.vaults.failed ?? 0)));
  const rate = copyRate(signals);
  return (
    <section aria-labelledby="signals-title" data-testid="signal-list">
      <div className="flex flex-col gap-1">
        <h2 id="signals-title" className="text-xl font-semibold tracking-tight">
          Recent signals
        </h2>
        <p className="text-sm text-muted-foreground">
          {rate ? (
            <>
              Copies that went through: <span className="font-medium text-foreground tabular-nums">{formatPercent(rate.ratio, 0).replace("+", "")}</span>{" "}
              ({rate.submitted} of {rate.total}), computed as {COPY_RATE_FORMULA} over the {rate.signals} {rate.signals === 1 ? "signal" : "signals"} this relay
              ran itself.
            </>
          ) : (
            <>
              Each bar counts the copied trades seen on-chain for that signal. Skipped and failed copies are counted only for signals this relay ran itself, so
              no rate of copies that went through ({COPY_RATE_FORMULA}) is shown here yet.
            </>
          )}
        </p>
      </div>
      <ol className="mt-5 flex flex-col divide-y rounded-xl border bg-card">
        {signals.map((s) => {
          const o = signalOutcome(s);
          const total = s.vaults.submitted + (s.vaults.skipped ?? 0) + (s.vaults.failed ?? 0);
          return (
            <li key={s.commitment} className="grid gap-x-6 gap-y-2 px-4 py-3.5 sm:grid-cols-[9rem_minmax(0,1fr)_auto] sm:items-center sm:px-5">
              <div>
                <div className="font-medium tabular-nums">Signal {s.seq}</div>
                <time dateTime={s.committedAt} title={formatDateTime(s.committedAt)} className="text-sm text-muted-foreground">
                  {formatRelative(s.committedAt)}
                </time>
              </div>
              <div className="min-w-0">
                <div className="text-sm">{o.headline}</div>
                <div className="mt-1.5 flex h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden="true">
                  {o.parts.length > 0 ? (
                    o.parts.map((p) =>
                      p.count > 0 ? <div key={p.label} className={cn("h-full", TONE[p.tone])} style={{ width: `${(p.count / max) * 100}%` }} /> : null,
                    )
                  ) : total > 0 ? (
                    <div className="h-full rounded-full bg-primary" style={{ width: `${(total / max) * 100}%` }} />
                  ) : null}
                </div>
                {o.parts.length > 0 && (
                  <ul className="mt-1.5 flex flex-wrap gap-x-4 text-xs text-muted-foreground tabular-nums">
                    {o.parts.map((p) => (
                      <li key={p.label} className="flex items-center gap-1.5">
                        <span className={cn("size-1.5 rounded-full", TONE[p.tone])} aria-hidden="true" />
                        {p.count} {p.label}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div className="text-sm text-muted-foreground">
                Commit <TxLink hash={s.tx} />
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
