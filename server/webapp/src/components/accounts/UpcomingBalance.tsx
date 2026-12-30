import { balanceDisplay } from "@/components/shell/balanceDisplay";
import { fmtCents } from "@/lib/money";
import type { Account } from "@/lib/types";

/** Balances stop at today, so an account with later entries also says what they bring it to. */
export function UpcomingBalance({ account }: { account: Account }) {
  if (!account.futureCount) return null;
  return (
    <span className="block text-xs whitespace-normal text-muted-foreground tabular-nums">
      {balanceDisplay(account.kind === "credit_card", account.upcomingBalanceCents, fmtCents).text} after {account.futureCount} future {account.futureCount === 1 ? "entry" : "entries"}
    </span>
  );
}
