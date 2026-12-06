import { WalletIcon } from "lucide-react";

import { EmptyState } from "./states";
import { WalletButton } from "./WalletButton";

/** For pages that need an account: says why, and offers the connect button in place. */
export function ConnectWalletState({ title, description }: { title: string; description: string }) {
  return <EmptyState icon={WalletIcon} title={title} description={description} action={<WalletButton />} />;
}
