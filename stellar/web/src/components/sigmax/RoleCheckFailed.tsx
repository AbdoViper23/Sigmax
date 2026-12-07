import { useIsFetching, useQueryClient } from "@tanstack/react-query";
import { CircleAlertIcon } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { qk } from "@/lib/queries";

/**
 * The relay did not say what `address` may do (`useRoles(...).error`). Shown in place of anything
 * that depends on the role, so a real leader is never offered the Apply form during an outage.
 */
export function RoleCheckFailed({ address }: { address: string }) {
  const qc = useQueryClient();
  const fetching = useIsFetching({ queryKey: qk.roles(address) }) > 0;
  return (
    <Alert variant="destructive" className="max-w-xl" data-testid="role-check-failed">
      <CircleAlertIcon aria-hidden="true" />
      <AlertTitle>Could not check your role. Try again.</AlertTitle>
      {/* Below the title, not in the corner: a corner button covers the title on a phone. */}
      <AlertDescription className="mt-2">
        <Button size="sm" variant="outline" disabled={fetching} onClick={() => void qc.refetchQueries({ queryKey: qk.roles(address) })}>
          {fetching ? "Checking…" : "Try again"}
        </Button>
      </AlertDescription>
    </Alert>
  );
}
