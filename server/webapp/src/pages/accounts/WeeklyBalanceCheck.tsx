import { useSyncExternalStore } from "react";
import { Link } from "react-router";
import { ChevronRight } from "lucide-react";

import { useAccountReview } from "@/api/accounts";
import { fmtExact } from "@/lib/money";
import { balanceDisplay } from "@/components/shell/balanceDisplay";
import { iso, isIsoDate, parseIsoDate } from "@/lib/dates";
import type { Account, Bootstrap } from "@/lib/types";

const checkedKey = (id: string) => `worthnook_checked_${id}`;

export function rememberBalanceCheck(accountId: string, today: string) {
  try {
    window.localStorage.setItem(checkedKey(accountId), today);
    window.dispatchEvent(new Event("worthnook:checked"));
  } catch { /* Reconciliation still succeeds when browser storage is disabled. */ }
}

function subscribe(notify: () => void) {
  window.addEventListener("storage", notify);
  window.addEventListener("worthnook:checked", notify);
  return () => {
    window.removeEventListener("storage", notify);
    window.removeEventListener("worthnook:checked", notify);
  };
}

function nextCheck({ today, accounts }: Bootstrap) {
  const weekAgo = parseIsoDate(today);
  if (!weekAgo) return;
  weekAgo.setDate(weekAgo.getDate() - 7);
  let oldest = iso(weekAgo);
  let next: Account | undefined;
  for (const account of accounts) {
    if (account.archived || account.kind === "cash") continue;
    let last: string | null = null;
    try {
      last = window.localStorage.getItem(checkedKey(account.id));
    } catch { /* Treat unavailable history as unchecked. */ }
    if (!last || !isIsoDate(last) || last > today) return account;
    if (last < oldest || (!next && last === oldest)) {
      oldest = last;
      next = account;
    }
  }
  return next;
}

export function WeeklyBalanceCheck({ data }: { data: Bootstrap }) {
  const account = useSyncExternalStore(subscribe, () => nextCheck(data));
  return account ? <CheckLink account={account} today={data.today} /> : null;
}

function CheckLink({ account, today }: { account: Account; today: string }) {
  const query = useAccountReview(account.id);
  const review = query.data;
  const current = query.isSuccess && review?.accountId === account.id && review.today === today
    && Number.isSafeInteger(review.clearedBalanceCents);
  return (
    <Link to={`/accounts?reconcile=${account.id}`} aria-busy={query.isLoading}
      className="focus-ring inline-flex w-fit max-w-full items-center gap-1 rounded-sm text-sm text-muted-foreground hover:text-foreground">
      <span className="wrap-anywhere tabular-nums">
        {current ? `Does ${account.name} match ${balanceDisplay(account.kind === "credit_card", review.clearedBalanceCents, fmtExact).text}?`
          : `Compare ${account.name} with your bank statement`}
      </span>
      <ChevronRight aria-hidden="true" className="size-3.5 shrink-0" />
    </Link>
  );
}
