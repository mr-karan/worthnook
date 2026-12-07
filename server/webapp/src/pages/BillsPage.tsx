import { useMemo, useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router";
import { CalendarClock, Check, Plus } from "lucide-react";

import { useBills, useBillsSummary, useMarkBillPaid } from "@/api/bills";
import { useToday } from "@/api/ledger";
import { Figure } from "@/components/Figure";
import { PageHeader } from "@/components/PageHeader";
import { EmptyState, ErrorState } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast";
import { fmtCents } from "@/lib/money";
import type { Bill, BillsSummary, DueBill, PaidBill } from "@/lib/types";
import { cn } from "@/lib/utils";
import { BillDialog, CADENCE_LABEL } from "./bills/BillDialog";
import { formatPeriodDate, formatPeriodRange } from "./overview/periodDates";

type Editing = { bill: Bill | null } | null;

export function BillsPage() {
  const { month } = useToday();
  const summary = useBillsSummary(month);
  const bills = useBills();
  const [editing, setEditing] = useState<Editing>(null);
  const edit = (bill: Bill | null) => setEditing({ bill });
  const data = summary.data;
  // Active bills with nothing due or paid this month still need a place to be edited.
  const later = useMemo(() => {
    if (!data) return [];
    const shown = new Set([...data.dueSoon, ...data.upcoming, ...data.paidThisMonth].map((row) => row.bill.id));
    return (bills.data ?? []).filter((bill) => !shown.has(bill.id));
  }, [data, bills.data]);

  return (
    <>
      <PageHeader title="Bills" actions={
        <Button size="sm" onClick={() => edit(null)}>
          <Plus data-icon="inline-start" aria-hidden="true" />
          Add bill
        </Button>
      } />
      {summary.isError ? (
        <ErrorState title="Could not load bills." message={summary.error.message} onRetry={() => void summary.refetch()} />
      ) : !data ? (
        <div role="status" aria-label="Loading bills" aria-busy="true" className="flex flex-col gap-4">
          <Skeleton className="h-44 w-full rounded-[1.75rem]" />
          <Skeleton className="h-64 w-full rounded-[1.25rem]" />
        </div>
      ) : data.totals.committedCents === 0 && later.length === 0 ? (
        <EmptyState icon={CalendarClock} title="No bills yet."
          hint="Add rent, subscriptions and card payments that repeat, so Plan knows what is coming."
          action={{ label: "Add bill", onClick: () => edit(null) }} />
      ) : (
        <>
          <BillsLead summary={data} onAdd={() => edit(null)} />
          {data.dueSoon.length > 0 ? (
            <BillSection title="Due soon" hint="Overdue, or due within a week.">
              {data.dueSoon.map((row) => <DueRow key={`${row.bill.id}-${row.dueDate}`} row={row} onEdit={edit} />)}
            </BillSection>
          ) : null}
          {data.upcoming.length > 0 ? (
            <BillSection title="Upcoming" hint="Later this month.">
              {data.upcoming.map((row) => <DueRow key={`${row.bill.id}-${row.dueDate}`} row={row} onEdit={edit} />)}
            </BillSection>
          ) : null}
          {data.paidThisMonth.length > 0 ? (
            <BillSection title="Paid this month">
              {data.paidThisMonth.map((row) => <PaidRow key={row.transactionId} row={row} onEdit={edit} />)}
            </BillSection>
          ) : null}
          {later.length > 0 ? (
            <BillSection title="Later" hint="Nothing due this month.">
              {later.map((bill) => <LaterRow key={bill.id} bill={bill} onEdit={edit} />)}
            </BillSection>
          ) : null}
        </>
      )}
      {editing ? <BillDialog bill={editing.bill} onClose={() => setEditing(null)} /> : null}
    </>
  );
}

/** Committed = paid + overdue + due soon + upcoming, every part the server's own sum. */
function BillsLead({ summary, onAdd }: { summary: BillsSummary; onAdd: () => void }) {
  const { totals } = summary;
  const dueSoonCents = totals.overdueCents + totals.dueSoonCents;
  const share = (cents: number) => (totals.committedCents > 0 ? `${(cents / totals.committedCents) * 100}%` : "0%");
  const parts = [
    { label: "Paid", cents: totals.paidCents, swatch: "bg-money-in" },
    { label: totals.overdueCents > 0 ? "Due soon or overdue" : "Due soon", cents: dueSoonCents, swatch: totals.overdueCents > 0 ? "bg-money-out" : "bg-warning" },
    { label: "Upcoming", cents: totals.upcomingCents, swatch: "bg-panel-muted" },
  ];
  return (
    <section aria-labelledby="bills-lead" className="relative isolate flex flex-col gap-5 overflow-hidden rounded-[1.75rem] bg-panel p-6 text-panel-foreground sm:p-8
      after:pointer-events-none after:absolute after:-top-16 after:-right-16 after:-z-10 after:size-64 after:rounded-full after:border-[2.75rem] after:border-current after:opacity-[0.06]">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex flex-col gap-2">
          <h2 id="bills-lead" className="eyebrow text-panel-muted">Monthly fixed bills</h2>
          <strong className="text-[2.75rem] @3xl/page:text-6xl"><Figure cents={totals.committedCents} /></strong>
          <small className="text-[0.9375rem] text-panel-muted">{formatPeriodRange(summary.period.startDate, summary.period.endDate)}</small>
        </div>
        <Button onClick={onAdd} className="rounded-full bg-panel-foreground text-panel hover:bg-panel-foreground/90">
          <Plus data-icon="inline-start" aria-hidden="true" />
          Add bill
        </Button>
      </div>
      <div aria-hidden="true" className="flex h-2.5 overflow-hidden rounded-full bg-panel-foreground/15">
        {parts.map((part) => <span key={part.label} className={cn("h-full", part.swatch)} style={{ width: share(part.cents) }} />)}
      </div>
      <dl className="grid gap-3 sm:grid-cols-3">
        {parts.map((part) => (
          <div key={part.label} className="flex flex-col gap-1">
            <dt className="flex items-center gap-2 text-sm text-panel-muted">
              <span aria-hidden="true" className={cn("size-2.5 rounded-full", part.swatch)} />
              {part.label}
            </dt>
            <dd className="font-heading text-xl font-semibold tracking-[-0.02em] tabular-nums">{fmtCents(part.cents)}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function BillSection({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-2 rounded-[1.25rem] border bg-card p-5 shadow-xs sm:p-6 dark:shadow-none">
      <div className="flex flex-col gap-1">
        <h2 className="sheet-title">{title}</h2>
        {hint ? <p className="text-sm text-muted-foreground">{hint}</p> : null}
      </div>
      <ul className="flex flex-col">{children}</ul>
    </section>
  );
}

function BillTitle({ bill, detail, onEdit }: { bill: Bill; detail: ReactNode; onEdit: (bill: Bill) => void }) {
  return (
    <span className="flex min-w-0 flex-col gap-0.5">
      <button type="button" onClick={() => onEdit(bill)} aria-label={`Edit ${bill.name}`}
        className="focus-ring min-w-0 truncate rounded-sm text-left font-medium hover:underline">
        {bill.name}
      </button>
      <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">{detail}</span>
    </span>
  );
}

const ROW = "grid min-h-14 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 border-b py-3 last:border-b-0 sm:grid-cols-[minmax(0,1fr)_auto_auto_auto]";

function dueWords(row: DueBill): string {
  if (row.daysUntilDue < 0) return `Overdue · ${-row.daysUntilDue} ${row.daysUntilDue === -1 ? "day" : "days"}`;
  if (row.daysUntilDue === 0) return "Due today";
  if (row.daysUntilDue === 1) return "Due tomorrow";
  return `In ${row.daysUntilDue} days`;
}

function DueRow({ row, onEdit }: { row: DueBill; onEdit: (bill: Bill) => void }) {
  const markPaid = useMarkBillPaid();
  const navigate = useNavigate();
  const pay = () => markPaid.mutate({ billId: row.bill.id, id: crypto.randomUUID() }, {
    onSuccess: ({ transaction }) => toast.add({ title: `${row.bill.name} paid`, type: "success", actionProps: {
      children: "View",
      onClick: () => navigate(`/transactions?range=all&transaction=${encodeURIComponent(transaction.id)}`),
    } }),
    onError: (err) => toast.add({ title: err instanceof Error ? err.message : "Could not mark it paid. Try again.", type: "error" }),
  });
  return (
    <li data-slot="bill-row" data-status={row.status} className={ROW}>
      <BillTitle bill={row.bill} onEdit={onEdit} detail={<>
        <span>{formatPeriodDate(row.dueDate)}</span>
        <span aria-hidden="true">·</span>
        <span className="truncate">{row.accountName}</span>
        {row.categoryName ? <><span aria-hidden="true">·</span><span className="truncate">{row.categoryName}</span></> : null}
        {row.bill.autopay ? <Badge variant="outline" className="h-5">Autopay</Badge> : null}
      </>} />
      <span className="flex flex-wrap items-center justify-end gap-1.5 max-sm:col-span-2 max-sm:row-start-2 max-sm:justify-start">
        <Badge variant={row.status === "overdue" ? "soft-out" : row.status === "due_soon" ? "soft-warning" : "secondary"}>{dueWords(row)}</Badge>
        {row.envelopeAvailableCents === null ? (
          <Badge variant="outline">No category</Badge>
        ) : row.covered ? (
          <Badge variant="soft-in">Covered</Badge>
        ) : (
          <Badge variant="soft-out">Short by {fmtCents(row.shortCents)}</Badge>
        )}
      </span>
      <strong className="text-right font-heading text-lg font-semibold tracking-[-0.02em] tabular-nums">{fmtCents(row.amountCents)}</strong>
      <Button size="sm" variant={row.status === "upcoming" ? "outline" : "default"} className="rounded-full max-sm:col-start-2 max-sm:row-start-2"
        disabled={markPaid.isPending} onClick={pay} aria-label={`Mark ${row.bill.name} paid`}>
        <Check data-icon="inline-start" aria-hidden="true" />
        {markPaid.isPending ? "Saving…" : "Mark paid"}
      </Button>
    </li>
  );
}

function PaidRow({ row, onEdit }: { row: PaidBill; onEdit: (bill: Bill) => void }) {
  return (
    <li data-slot="bill-row" data-status="paid" className={ROW}>
      <BillTitle bill={row.bill} onEdit={onEdit} detail={<>
        <span>Paid {formatPeriodDate(row.paidDate)}</span>
        <span aria-hidden="true">·</span>
        <span className="truncate">{row.accountName}</span>
      </>} />
      <span className="flex flex-wrap items-center justify-end gap-1.5 max-sm:col-span-2 max-sm:row-start-2 max-sm:justify-start">
        <Badge variant="soft-in"><Check aria-hidden="true" />Paid</Badge>
        {row.bill.autopay ? <Badge variant="outline">Autopay</Badge> : null}
      </span>
      <strong className="text-right font-heading text-lg font-semibold tracking-[-0.02em] text-muted-foreground tabular-nums">{fmtCents(row.paidAmountCents)}</strong>
      <Link to={`/transactions?range=all&transaction=${encodeURIComponent(row.transactionId)}`}
        className="focus-ring rounded-sm text-sm text-muted-foreground hover:text-foreground max-sm:col-start-2 max-sm:row-start-2">View</Link>
    </li>
  );
}

function LaterRow({ bill, onEdit }: { bill: Bill; onEdit: (bill: Bill) => void }) {
  return (
    <li data-slot="bill-row" data-status={bill.active ? "later" : "paused"} className={ROW}>
      <BillTitle bill={bill} onEdit={onEdit} detail={<>
        <span>{CADENCE_LABEL[bill.cadence]}</span>
        <span aria-hidden="true">·</span>
        <span>Next {formatPeriodDate(bill.nextDueDate)}</span>
        <span aria-hidden="true">·</span>
        <span className="truncate">{bill.accountName}</span>
      </>} />
      <span className="flex justify-end max-sm:hidden">
        {bill.active ? null : <Badge variant="secondary">Paused</Badge>}
        {bill.autopay ? <Badge variant="outline">Autopay</Badge> : null}
      </span>
      <strong className="text-right font-heading text-lg font-semibold tracking-[-0.02em] tabular-nums">{fmtCents(Math.abs(bill.amountCents))}</strong>
      <span className="max-sm:hidden" />
    </li>
  );
}
