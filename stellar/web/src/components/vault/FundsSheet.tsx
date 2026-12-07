import { ArrowDownToLineIcon, ArrowUpFromLineIcon } from "lucide-react";
import { useState } from "react";

import { PageAction } from "@/components/sigmax/PageAction";
import { TxStatus } from "@/components/sigmax/TxSteps";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import type { FundsAction } from "@/lib/portfolio";

import { FundsCard, type FundsProps } from "./FundsCard";

/**
 * Below 1024 px, the vault's Funds card lives in a bottom sheet opened by Deposit or Withdraw: in the
 * phone dock below 768 px, in place above the balances from 768 px. The page mounts this instead of
 * the rail's card, so one Funds card exists at any width. While the sheet is closed, the progress of
 * a deposit or withdrawal started in it stays on the page.
 */
export function FundsSheet(props: FundsProps) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<FundsAction>("deposit");
  const show = (t: FundsAction) => {
    setTab(t);
    setOpen(true);
  };
  return (
    <>
      <div className="flex flex-wrap gap-2 empty:hidden">
        <PageAction>
          <Button onClick={() => show("deposit")} data-testid="deposit-open">
            <ArrowDownToLineIcon data-icon="inline-start" aria-hidden="true" />
            Deposit
          </Button>
          <Button variant="outline" onClick={() => show("withdraw")} data-testid="withdraw-open">
            <ArrowUpFromLineIcon data-icon="inline-start" aria-hidden="true" />
            Withdraw
          </Button>
        </PageAction>
      </div>
      {!open && <TxStatus tx={props.tx} actions={["deposit", "withdraw"]} />}
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="bottom" aria-labelledby="funds-title" className="max-h-[85dvh] overflow-y-auto p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
          <FundsCard {...props} tab={tab} onTabChange={setTab} className="border-0 bg-transparent" />
        </SheetContent>
      </Sheet>
    </>
  );
}
