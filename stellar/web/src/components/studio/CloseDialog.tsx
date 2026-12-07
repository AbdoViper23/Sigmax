import { useRef } from "react";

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
import { CLOSE_LIMITS } from "@/lib/studio";

/** A full close waiting for the leader's confirmation, and the element to give focus back to on cancel. */
export interface CloseRequest {
  base: string;
  quote: string;
  opener: HTMLElement | null;
}

/**
 * The one confirmation before a full close ("Close now" on an open trade, and "Close again" after a
 * close that left a vault holding the asset). Cancel returns focus to the button that opened it;
 * confirm hands focus to the close run's heading (`resultHeadingId`), where its progress appears.
 */
export function CloseDialog({
  request,
  onCancel,
  onConfirm,
  resultHeadingId,
}: {
  request: CloseRequest | null;
  onCancel: () => void;
  onConfirm: (pair: { base: string; quote: string }) => void;
  resultHeadingId: string;
}) {
  const confirmed = useRef(false);
  const opener = useRef<HTMLElement | null>(null);
  if (request) opener.current = request.opener;

  return (
    <AlertDialog
      open={request !== null}
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      <AlertDialogContent
        className="max-w-[calc(100%-2rem)] sm:max-w-lg"
        data-testid="close-dialog"
        finalFocus={() => {
          const target = confirmed.current ? document.getElementById(resultHeadingId) : opener.current;
          confirmed.current = false;
          return target && target.isConnected && !(target as HTMLButtonElement).disabled ? target : true;
        }}
      >
        {request && (
          <>
            <AlertDialogHeader className="place-items-start text-left">
              <AlertDialogTitle>Sell all {request.base} in every follower vault?</AlertDialogTitle>
              <AlertDialogDescription className="flex flex-col gap-2 text-left text-pretty">
                <span>
                  This publishes a close signal: every vault that follows you sells all of the {request.base} it holds, back into {request.quote}, at the
                  current price, as far as the pool&apos;s depth allows. It includes what earlier entries bought, and it cannot be undone.
                </span>
                <span>{CLOSE_LIMITS}</span>
                <span>Your wallet then asks you to sign the commit, as for any signal. The result appears on this page, vault by vault.</span>
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel data-testid="close-dialog-cancel">Keep the trade open</AlertDialogCancel>
              <AlertDialogAction
                onClick={() => {
                  confirmed.current = true;
                  onConfirm({ base: request.base, quote: request.quote });
                }}
                data-testid="close-confirm"
              >
                Sell all {request.base} now
              </AlertDialogAction>
            </AlertDialogFooter>
          </>
        )}
      </AlertDialogContent>
    </AlertDialog>
  );
}
