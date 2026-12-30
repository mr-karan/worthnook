import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router";

import { useAccountReview } from "@/api/accounts";
import { invalidateLedger } from "@/api/ledger";
import { AmountPreview } from "@/components/AmountPreview";
import { balanceDisplay } from "@/components/shell/balanceDisplay";
import { accountRegisterUrl } from "@/components/shell/nav";
import { ErrorState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast";
import { api, ApiError } from "@/lib/api";
import { currencyMinorDigits, currencySymbol, fmtCents, moneyColumn, majorUnitErrorText, readMajorUnits } from "@/lib/money";
import type { Account } from "@/lib/types";
import { useUndo } from "@/undo/UndoProvider";
import { formatPeriodDate } from "../overview/periodDates";
import { rememberBalanceCheck } from "./WeeklyBalanceCheck";

export function ReconcileDialog({ account, onClose }: { account: Account; onClose: () => void }) {
  const cash = account.kind === "cash";
  const client = useQueryClient();
  const { trackChange } = useUndo();
  const path = `/api/v1/accounts/${account.id}/reconcile`;
  const query = useAccountReview(account.id);
  const review = query.data;
  const save = useMutation({
    mutationFn: (input: { revision: string; statementBalanceCents: number; transactionIds: string[]; adjustmentCents?: number }) =>
      api.post<{ changed: number; changeId: number | null }>(path, input),
    onSuccess: ({ changeId }) => {
      if (review && !cash) rememberBalanceCheck(account.id, review.today);
      const label = cash ? `${account.name} checked` : `${account.name} matches your statement`;
      if (changeId) trackChange({ changeId, label });
      else toast.add({ title: label, type: "success" });
      onClose();
      void invalidateLedger(client);
    },
  });
  const [amount, setAmount] = useState("");
  const card = account.kind === "credit_card";
  const [negative, setNegative] = useState(card);
  const [changes, setChanges] = useState(new Set<string>());
  const reading = readMajorUnits(amount, { allowZero: true });
  const statement = reading.ok ? (negative ? -reading.minor : reading.minor) : null;
  const posted = review?.entries.reduce((sum, entry) => changes.has(entry.id)
    ? sum + (entry.cleared ? -entry.amountCents : entry.amountCents) : sum, review.clearedBalanceCents);
  const gap = statement === null || posted === undefined ? null : statement - posted;
  // Keep exact pending matches at the top without moving a row when checked.
  const initialGap = statement !== null && review ? statement - review.clearedBalanceCents : 0;
  const entries = review?.entries ?? [];
  const entryAmount = moneyColumn(entries.map(row => row.amountCents));
  const ordered = initialGap ? [...entries].sort((a, b) =>
    Number(!b.cleared && b.amountCents === initialGap) - Number(!a.cleared && a.amountCents === initialGap)) : entries;
  const stale = save.error instanceof ApiError && save.error.status === 409;
  const busy = save.isPending || query.isFetching;
  const confirm = (adjustmentCents?: number) => {
    if (!review || statement === null || busy || (gap !== 0 && adjustmentCents !== gap)) return;
    save.mutate({ revision: review.revision, statementBalanceCents: statement, transactionIds: [...changes], ...(adjustmentCents && { adjustmentCents }) });
  };

  return (
    <Dialog open onOpenChange={open => { if (!open && !save.isPending) onClose(); }}>
      <DialogContent className="flex flex-col gap-4 sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="wrap-anywhere">{cash ? `Check ${account.name}` : `Check ${account.name} against your bank statement`}</DialogTitle>
          <DialogDescription>{cash ? "Count your cash, then tick the entries it already includes." : "Enter the balance on your statement, then tick the entries your bank shows. Leave pending payments unticked."}</DialogDescription>
        </DialogHeader>
        {query.isLoadingError ? <ErrorState message={query.error.message} onRetry={() => void query.refetch()} />
          : !review || posted === undefined ? <Skeleton className="h-56" /> : <>
            <div className="flex flex-col gap-2 rounded-xl bg-muted p-3">
              <div className="flex flex-wrap justify-between gap-1">
                <span>Cleared through {formatPeriodDate(review.today)}</span>
                <strong className="tabular-nums">{balanceDisplay(card, posted, moneyColumn([posted, review.balanceCents])).text}</strong>
              </div>
              <div className="flex flex-wrap justify-between gap-1 text-muted-foreground">
                <span>Including pending</span>
                <span className="tabular-nums">{balanceDisplay(card, review.balanceCents, moneyColumn([posted, review.balanceCents])).text}</span>
              </div>
            </div>
            {query.isRefetchError && <ErrorState message={query.error.message} onRetry={() => void query.refetch()} />}
            <div className="grid gap-1">
              <label htmlFor="statement-balance">{cash ? "Cash you have" : "Statement balance"} ({currencySymbol()})</label>
              <div className="flex gap-2">
                <Input id="statement-balance" autoFocus inputMode="decimal" placeholder="0" value={amount} disabled={save.isPending}
                  onChange={e => setAmount(e.target.value)} />
                <NativeSelect className="w-fit shrink-0" aria-label="Balance sign" value={negative ? "-" : "+"} disabled={save.isPending} onChange={e => setNegative(e.target.value === "-")}>
                  <NativeSelectOption value="+">{card ? "In credit" : "Positive"}</NativeSelectOption>
                  <NativeSelectOption value="-">{card ? "Owed" : "Negative"}</NativeSelectOption>
                </NativeSelect>
              </div>
              <AmountPreview value={amount} allowZero />
              <p role="status" className="min-h-5 font-medium tabular-nums">
                {!reading.ok && amount ? majorUnitErrorText(reading.error, currencyMinorDigits())
                  : gap === 0 ? "Balances match" : gap === null ? null
                  : `Worthnook shows ${fmtCents(Math.abs(gap))} ${card ? gap < 0 ? "less owed" : "more owed" : gap < 0 ? "more" : "less"} than your ${cash ? "count" : "statement"}. ${gap < 0
                    ? "Look for a payment you haven’t logged or ticked, or money in logged twice." : "Look for money in you haven’t logged or ticked, or a payment logged twice."}`}
              </p>
              {gap ? <p className="text-sm text-muted-foreground">If you can’t find the reason, record the difference as a “Balance adjustment” entry, dated today.</p> : null}
            </div>
            {review.entries.length > 0 && <div className="min-h-24 overflow-y-auto overscroll-contain border-y">
              <ul aria-label="Pending and recent entries" className="divide-y">
                {ordered.map(row => {
                  const checked = row.cleared !== changes.has(row.id);
                  const match = gap !== null && gap !== 0 && (checked ? -row.amountCents : row.amountCents) === gap;
                  return <li key={row.id}>
                    <label className="flex cursor-pointer items-center gap-3 py-2 pe-1">
                      <input type="checkbox" className="ms-1 size-4 shrink-0 accent-primary" checked={checked} disabled={save.isPending}
                        onChange={() => {
                          const next = new Set(changes);
                          if (!next.delete(row.id)) next.add(row.id);
                          setChanges(next);
                        }} />
                      <span className="min-w-0 flex-1 wrap-anywhere">
                        {row.name}
                        <span className="block text-xs text-muted-foreground">{formatPeriodDate(row.date)}{match && " · Matches difference"}</span>
                      </span>
                      <span className="tabular-nums">{entryAmount(row.amountCents)}</span>
                    </label>
                  </li>;
                })}
              </ul>
            </div>}
            <p className="text-xs text-muted-foreground">Pending entries and 30 days of cleared activity. <Link to={accountRegisterUrl(account.id)} className="inline-flex items-center underline">View all activity</Link></p>
            {save.error && <p role="alert" className="text-destructive">{save.error.message}</p>}
            <DialogFooter>
              <Button variant="ghost" disabled={save.isPending} onClick={onClose}>Cancel</Button>
              {stale ? <Button disabled={busy} onClick={() => {
                setChanges(new Set());
                save.reset();
                void query.refetch();
              }}>Refresh entries</Button> :
              gap ? <Button variant="outline" disabled={busy || query.isError} onClick={() => confirm(gap)}>
                {save.isPending ? "Checking…" : `Record ${fmtCents(gap)} adjustment`}
              </Button> :
              <Button disabled={busy || query.isError || gap !== 0} onClick={() => confirm()}>{save.isPending ? "Checking…" : "Confirm match"}</Button>}
            </DialogFooter>
          </>}
      </DialogContent>
    </Dialog>
  );
}
