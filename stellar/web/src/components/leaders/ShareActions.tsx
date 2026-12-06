import { LinkIcon, Share2Icon } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { shortAddress } from "@/lib/format";

/** The profile's URL is the share link. Copy it, or hand it to the system share sheet where there is one. */
export function ShareActions({ address }: { address: string }) {
  const url = `${window.location.origin}/leaders/${address}`;
  const [canShare, setCanShare] = useState(false);
  useEffect(() => setCanShare(typeof navigator.share === "function"), []);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      toast.add({ title: "Link copied", description: "Anyone with it can open this profile and copy this leader.", type: "success", timeout: 2500 });
    } catch {
      toast.add({ title: "Could not copy", description: `Copy it from the address bar: ${url}`, type: "error" });
    }
  };
  const share = async () => {
    try {
      await navigator.share({ title: `Leader ${shortAddress(address)} on Sigmax`, text: "Copy this leader's trades from a vault you own.", url });
    } catch {
      // Closing the share sheet rejects; nothing to report.
    }
  };

  return (
    <>
      <Button variant="outline" onClick={() => void copy()} data-testid="copy-profile-link">
        <LinkIcon data-icon="inline-start" aria-hidden="true" />
        Copy link
      </Button>
      {canShare && (
        <Button variant="outline" onClick={() => void share()}>
          <Share2Icon data-icon="inline-start" aria-hidden="true" />
          Share
        </Button>
      )}
    </>
  );
}
