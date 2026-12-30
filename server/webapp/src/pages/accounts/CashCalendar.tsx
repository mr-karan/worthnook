import { useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ArrowLeft, CalendarDays, Plus } from "lucide-react";
import { Link, useSearchParams } from "react-router";

import { LEDGER, useBootstrap } from "@/api/ledger";
import { PageHeader } from "@/components/PageHeader";
import { balanceDisplay } from "@/components/shell/balanceDisplay";
import { EmptyState, ErrorState } from "@/components/states";
import { Button, buttonVariants } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { api } from "@/lib/api";
import { iso, parseIsoDate } from "@/lib/dates";
import { cn } from "cn";
import { fmtCents, moneyColumn } from "@/lib/money";
import type { Account, Bill } from "@/lib/types";
import { BillDialog } from "../bills/BillDialog";
import { formatPeriodDate, formatPeriodRange } from "../overview/periodDates";
import { formatRegisterDate } from "../transactions/filters";

interface CashEvent {
  id: string;
  kind: "bill" | "transaction" | "transfer" | "income";
  accountId: string;
  name: string;
  date: string;
  amountCents: number;
  projectedBalanceCents: number;
  withoutIncomeCents: number;
  incomeKey?: string;
  skipped?: boolean;
}

interface CashFlow {
  today: string;
  through: string;
  accounts: Pick<Account, "id" | "name" | "kind" | "balanceCents">[];
  events: CashEvent[];
}

export function CashCalendar() {
  const [params, setParams] = useSearchParams();
  const boot = useBootstrap();
  const [editing, setEditing] = useState<{ bill: Bill | null } | null>(null);
  const [income, setIncome] = useState(params.get("income") === "all" ? "all" : "none");
  const withoutIncome = income === "none";
  const skip = withoutIncome || income === "all" ? "" : income;
  const [days, setDays] = useState(30);
  const end = parseIsoDate(boot.data?.today ?? "");
  if (end) end.setDate(end.getDate() + days);
  const through = end ? iso(end) : "";
  const flow = useQuery({
    queryKey: [LEDGER, "cash-flow", through, skip],
    enabled: !!boot.data,
    placeholderData: keepPreviousData,
    queryFn: ({ signal }) => api.get<CashFlow>(`/api/v1/cash-flow?through=${through}` + (skip ? "&skipIncome=" + encodeURIComponent(skip) : ""), signal),
  });
  const data = flow.data;
  const accounts = new Map(data?.accounts.map(a => [a.id, a]));
  const account = accounts.get(params.get("accountId") ?? "");
  const rows = data?.events.filter(e => !account || e.accountId === account.id) ?? [];
  const incomes = rows.filter(e => e.kind === "income");
  const balance = (row: CashEvent) => withoutIncome ? row.withoutIncomeCents : row.projectedBalanceCents;
  const cashPayments = rows.filter(e => e.amountCents < 0 && accounts.get(e.accountId)?.kind !== "credit_card");
  const amount = moneyColumn(rows.map(row => row.amountCents));
  const projected = moneyColumn(rows.map(balance));
  const below = data?.accounts.filter(a => a.kind !== "credit_card" && a.balanceCents < 0 && (!account || a.id === account.id)) ?? [];
  const firstGap = cashPayments.find(e => balance(e) < 0 && !below.some(a => a.id === e.accountId));
  const low = cashPayments.reduce<CashEvent | undefined>((min, e) => !min || balance(e) < balance(min) ? e : min, undefined);
  const cards = boot.data?.bills.reminders.filter(r => r.kind === "card" && (!account || account.id === r.sourceId));
  const deposits = new Map(boot.data?.bills.otherBills.filter(b => b.amountCents > 0).map(b => [b.id, b]));
  const failed = boot.isLoadingError ? boot : flow.isLoadingError ? flow : null;
  return (
    <>
      <PageHeader title="Cash flow" actions={
        <>
          <Link to="/accounts" className={buttonVariants({ variant: "ghost", size: "sm" })}><ArrowLeft aria-hidden />Accounts</Link>
          <Button size="sm" onClick={() => setEditing({ bill: null })} disabled={!accounts.size || !!failed}>
            <Plus aria-hidden />Schedule income
          </Button>
        </>
      } />
      {failed ? <ErrorState message={failed.error.message} onRetry={() => {
        if (skip) setIncome("none");
        else void failed.refetch();
      }} />
        : !data ? <Skeleton className="h-80" /> : <>
          <div className="flex flex-wrap items-center gap-3">
            <NativeSelect aria-label="Account" value={account?.id ?? ""} className="w-fit max-w-full"
              onChange={e => {
                if (skip) setIncome("all");
                setParams({ view: "calendar", ...(e.target.value && { accountId: e.target.value }) });
              }}>
              <NativeSelectOption value="">All accounts</NativeSelectOption>
              {data.accounts.map(a => <NativeSelectOption key={a.id} value={a.id}>{a.name}</NativeSelectOption>)}
            </NativeSelect>
            <NativeSelect className="w-fit" aria-label="Time period" value={days} onChange={e => {
              if (skip) setIncome("all");
              setDays(Number(e.target.value));
            }}>
              <NativeSelectOption value={30}>30 days</NativeSelectOption>
              <NativeSelectOption value={90}>90 days</NativeSelectOption>
            </NativeSelect>
            {incomes.length > 0 && <NativeSelect aria-label="Expected income" className="w-fit max-w-full"
              value={income} onChange={e => setIncome(e.target.value)}>
              <NativeSelectOption value="none">Without income</NativeSelectOption>
              <NativeSelectOption value="all">Include expected income</NativeSelectOption>
              {incomes.length > 1 && incomes.map(e => <NativeSelectOption key={e.incomeKey} value={e.incomeKey}>
                Skip {e.name} · {formatPeriodDate(e.date)}
              </NativeSelectOption>)}
            </NativeSelect>}
          </div>
          <section className="flex flex-col gap-1 lead p-5" aria-label="Cash flow outlook" aria-live="polite">
            <span className="text-sm text-panel-muted">{flow.isPlaceholderData ? "Updating…" : formatPeriodRange(data.today, data.through)}</span>
            {below.map(a => <h2 key={a.id} className="sheet-title wrap-anywhere">{a.name} is {fmtCents(-a.balanceCents)} below zero now</h2>)}
            {firstGap ? <>
              <span className="eyebrow text-panel-muted">First projected shortfall</span>
              <h2 className="sheet-title wrap-anywhere">{accounts.get(firstGap.accountId)?.name} could fall below zero</h2>
              <p className="wrap-anywhere text-sm">{fmtCents(-balance(firstGap))} short after {firstGap.name} · {firstGap.date < data.today ? "overdue" : formatPeriodDate(firstGap.date)}</p>
            </> : below.length ? null : low ? <>
              <span className="eyebrow text-panel-muted">Lowest balance after a payment</span>
              <h2 className="sheet-title wrap-anywhere">{accounts.get(low.accountId)?.name} · {fmtCents(balance(low))}</h2>
              <p className="wrap-anywhere text-sm">After {low.name} · {low.date < data.today ? "overdue" : formatPeriodDate(low.date)}</p>
            </> : account ? <>
              <h2 className="sheet-title wrap-anywhere">{account.name} · {balanceDisplay(account.kind === "credit_card", account.balanceCents).text} today</h2>
            </> : <h2 className="sheet-title">Upcoming payments and deposits</h2>}
            <p className="text-sm text-panel-muted">Excludes unscheduled spending. Payments come before same-day deposits.</p>
          </section>
          {rows.length === 0 ? (
            <EmptyState icon={CalendarDays} title="Nothing scheduled here." hint="Add a bill, or schedule income you expect." />
          ) : (
            <ol className="divide-y surface px-4" aria-label="Cash flow calendar">
              {rows.map(row => {
                const current = accounts.get(row.accountId)!;
                const after = balanceDisplay(current.kind === "credit_card", balance(row), projected);
                const excluded = row.kind === "income" && (withoutIncome || row.skipped);
                const deposit = row.kind === "income" && deposits.get(row.id);
                return (
                  <li key={row.kind + row.id + row.date} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 py-3 @2xl/page:grid-cols-[5rem_minmax(0,1fr)_auto_auto]">
                    <time dateTime={row.date} className="col-span-2 text-xs font-medium text-muted-foreground @2xl/page:col-span-1">
                      {row.date === data.today ? "Today" : formatRegisterDate(row.date)}
                    </time>
                    <div className="min-w-0 wrap-anywhere">
                      {deposit
                        ? <button type="button" className="focus-ring text-start font-medium hover:underline" onClick={() => setEditing({ bill: deposit })}>{row.name}</button>
                        : <Link className="focus-ring inline-flex items-center font-medium hover:underline" to={row.kind === "bill" ? "/bills" : "/transactions?range=all&transaction=" + encodeURIComponent(row.id)}>{row.name}</Link>}
                      <p className="text-xs text-muted-foreground">{current.name}
                        {row.date < data.today && <span className="text-money-out"> · Overdue</span>}
                        {row.kind === "income" && " · Expected"}
                      </p>
                    </div>
                    <span className={cn("text-end tabular-nums wrap-anywhere", excluded && "text-muted-foreground", !excluded && row.amountCents > 0 && "text-money-in")}>
                      {row.amountCents > 0 ? "+" : ""}{amount(row.amountCents)}
                    </span>
                    <span className={cn("col-span-2 text-end text-xs tabular-nums @2xl/page:col-span-1 @2xl/page:min-w-40", after.negative ? "text-money-out" : "text-muted-foreground")}>
                      {excluded ? "Excluded" : "After · " + after.text}
                    </span>
                  </li>
                );
              })}
            </ol>
          )}
          {!!cards?.length && <section className="grid gap-1 text-sm">
            <h2 className="sheet-title">Card reminders · next 30 days</h2>
            <p className="text-muted-foreground">No paying account is assumed. Only recorded transfers change the projection.</p>
            {cards.map(card => <p key={card.id}>{formatPeriodDate(card.dueDate)} · {card.title} · {fmtCents(card.amountCents)}</p>)}
          </section>}
        </>}
      {editing && <BillDialog bill={editing.bill} newDeposit={{ accountId: account?.id }} onClose={() => setEditing(null)} />}
    </>
  );
}
