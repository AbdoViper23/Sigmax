import { Share2Icon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import type { ShareCounts } from "@/lib/studio";

import { ShareCard } from "./ShareCard";

/**
 * "Share" in the studio's header: the leader's link (`ShareCard`) in a dialog titled "Your link",
 * so the page body keeps to publishing and trades. The card mounts only while the dialog is open.
 */
export function ShareDialog({ address, counts, updating }: { address: string; counts: ShareCounts | null; updating: { signals: boolean; trades: boolean } }) {
  return (
    <Dialog>
      <DialogTrigger render={<Button variant="outline" data-testid="share-open" />}>
        <Share2Icon data-icon="inline-start" aria-hidden="true" />
        Share
      </DialogTrigger>
      <DialogContent className="max-h-[calc(100dvh-2rem)] gap-4 overflow-y-auto sm:max-w-lg" data-testid="share-dialog">
        <DialogHeader className="pr-8">
          <DialogTitle className="text-lg font-semibold">Your link</DialogTitle>
          <DialogDescription>Your address is your profile. Anyone with the link can see your record and follow you.</DialogDescription>
        </DialogHeader>
        <ShareCard address={address} counts={counts} updating={updating} />
      </DialogContent>
    </Dialog>
  );
}
