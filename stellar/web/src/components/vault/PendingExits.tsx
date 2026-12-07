import { ClockIcon, HistoryIcon, XIcon } from "lucide-react";

import { TxLink } from "@/components/sigmax/TxLink";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { formatRelative, formatToken, plural } from "@/lib/format";
import { exitRecordFinal, formatDateTimeZone, SALE_LINK_WINDOW_MS, type ExitRecord, type PendingExit } from "@/lib/portfolio";

import { recordSentence } from "./ExitDialog";

/**
 * Sales from Exit now that this browser kept because the relay has not recorded them yet (round 4,
 * decision 2): after a reload, a closed tab or a relay that was down. On the owner's unlocked visit
 * each is posted again without asking the wallet; locked, one signature records them. Each line
 * then says how it went, in words. Root `[data-testid="pending-records"]`; each entry
 * `[data-testid="pending-record"][data-state]` (`""` until it is posted on this visit).
 */
export function PendingRecords({
  entries,
  records,
  locked,
  unlocking,
  onRecord,
  onUnlock,
  onDismiss,
}: {
  entries: PendingExit[];
  records: Record<string, ExitRecord>;
  locked: boolean;
  unlocking: boolean;
  onRecord: (e: PendingExit, prompt: boolean) => void;
  onUnlock: () => void;
  onDismiss: (e: PendingExit) => void;
}) {
  const open = entries.filter((e) => !records[e.withdrawTx] || !exitRecordFinal(records[e.withdrawTx]!));
  const title = open.length ? `${plural(open.length, "exit")} not recorded in your History yet` : "Your earlier exit is settled";
  return (
    <Alert variant={open.length ? "info" : "success"} data-testid="pending-records" role="none">
      <HistoryIcon aria-hidden="true" />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription className="flex flex-col items-start gap-3">
        {open.length > 0 && <p>Each sale below is done. Recording it lets History list the trade as exited, with its result.</p>}
        <ul className="flex w-full flex-col gap-2">
          {entries.map((e) => {
            const r = records[e.withdrawTx];
            const final = !!r && exitRecordFinal(r);
            return (
              <li key={e.withdrawTx} className="flex flex-col items-start gap-1.5" data-testid="pending-record" data-state={r?.state ?? ""} data-withdraw={e.withdrawTx}>
                <p className="flex flex-wrap items-center gap-x-2 [&_a]:text-foreground [&_a]:underline [&_a]:underline-offset-2">
                  <span className="font-medium text-foreground">
                    {formatToken(e.amount, "detail")} {e.symbol}
                  </span>
                  {e.saleTx && (
                    <span>
                      sold <TxLink hash={e.saleTx} chars={4} />
                    </span>
                  )}
                </p>
                <p role="status" title={r?.message}>
                  {r ? recordSentence(r, e.symbol, e.copied, "banner") : locked ? "Sign once to record it." : "Recording it…"}
                </p>
                <div className="flex flex-wrap gap-2">
                  {(r?.state === "failed" || r?.state === "locked") && (
                    <Button size="sm" variant="outline" onClick={() => onRecord(e, r.state === "locked")} data-testid="pending-record-again">
                      {r.state === "locked" ? "Sign and record it" : "Record it now"}
                    </Button>
                  )}
                  {final && (
                    <Button size="sm" variant="ghost" onClick={() => onDismiss(e)} data-testid="pending-record-dismiss">
                      <XIcon data-icon="inline-start" aria-hidden="true" />
                      Dismiss
                    </Button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
        {locked && open.some((e) => !records[e.withdrawTx]) && (
          <Button size="sm" onClick={onUnlock} disabled={unlocking} data-testid="pending-record-unlock">
            {unlocking && <Spinner data-icon="inline-start" aria-hidden="true" />}
            {unlocking ? "Waiting for your wallet…" : "Sign and record it"}
          </Button>
        )}
      </AlertDescription>
    </Alert>
  );
}

/**
 * An asset an Exit now withdrew but did not sell (the sale failed, the owner kept it, or the tab
 * closed in between): it is in the owner's wallet, so the vault page offers the sale again, of at
 * most what the withdrawal took out. Within an hour of the withdrawal the relay links the sale to
 * the trade ("Exited: sold from your wallet"); later, the sale still works but History keeps the
 * trade as withdrawn. "Keep it" forgets the offer. Root `[data-testid="sell-later"][data-asset]`.
 */
export function SellLater({ entry, fundSym, onSell, onKeep, now = Date.now() }: { entry: PendingExit; fundSym: string; onSell: () => void; onKeep: () => void; now?: number }) {
  const linkUntil = entry.at + SALE_LINK_WINDOW_MS;
  const inWindow = now < linkUntil;
  return (
    <Alert variant="warning" data-testid="sell-later" data-asset={entry.symbol} role="none">
      <ClockIcon aria-hidden="true" />
      <AlertTitle>
        Your {entry.symbol} is in your wallet, not sold yet
      </AlertTitle>
      <AlertDescription className="flex flex-col items-start gap-2">
        <p>
          Exit now withdrew <span className="tabular-nums">{formatToken(entry.amount, "detail")}</span> {entry.symbol} from this vault{" "}
          <time dateTime={new Date(entry.at).toISOString()} title={formatDateTimeZone(new Date(entry.at))}>
            {formatRelative(new Date(entry.at).toISOString())}
          </time>
          , and the sale did not happen. You can sell it for {fundSym} from your wallet now, through the vault&apos;s own pool.
        </p>
        <p className="text-xs">
          {entry.copied
            ? inWindow
              ? `Sell before ${formatDateTimeZone(new Date(linkUntil))} (an hour after the withdrawal) and History lists the trade as exited, with its result. Later, the sale still works, but History keeps the ${entry.symbol} as withdrawn.`
              : `It is more than an hour since the withdrawal, so the sale can no longer be linked to the trade: History keeps the ${entry.symbol} as withdrawn. The sale still works.`
            : `This ${entry.symbol} was not bought by a copied trade, so History does not list the sale either way.`}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={onSell} data-testid="sell-from-wallet">
            Sell {entry.symbol} from your wallet
          </Button>
          <Button size="sm" variant="outline" onClick={onKeep} data-testid="sell-later-keep">
            Keep it
          </Button>
        </div>
      </AlertDescription>
    </Alert>
  );
}
