import { useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router";
import { CalendarClock, Check, Plus } from "lucide-react";

import { useMarkBillPaid } from "@/api/bills";
import { type SuggestedBill, useReport } from "@/api/reports";
import { RecurringReview } from "./bills/RecurringReview";
import { useBootstrap } from "@/api/ledger";
import { CategoryMark } from "@/components/CategoryMark";
import { ColumnAmount, Figure, MoneyColumns } from "@/components/Figure";
import { PageHeader } from "@/components/PageHeader";
import { EmptyState, ErrorState } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast";
import { fmtCents, fmtExact, moneyColumn } from "@/lib/money";
import type { Bill, BillsSummary, DueBill, PaidBill } from "@/lib/types";
import { cn } from "cn";
import { BillDialog, CADENCE_LABEL } from "./bills/BillDialog";
import { formatPeriodDate, formatPeriodRange } from "./overview/periodDates";

type Editing = { bill: Bill | null; suggestion?: SuggestedBill } | null;

export function BillsPage() {
  const summary = useBootstrap();
  const recurring = useReport("recurring");
  const [editing, setEditing] = useState<Editing>(null);
  const edit = (bill: Bill | null) => setEditing({ bill });
  const data = summary.data?.bills;
  const review = data && <RecurringReview query={recurring} bills={data} onEdit={edit} onAdd={suggestion => setEditing({ bill: null, suggestion })} />;
  return (
    <>
      <PageHeader title="Bills" actions={
        <Button size="sm" disabled={!data || summary.isError} onClick={() => edit(null)}>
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
      ) : data.totals.committedCents === 0 && data.otherBills.length === 0 ? (
        <EmptyState icon={CalendarClock} title="No bills yet."
          hint="Add rent or a subscription to see when it’s due." />
      ) : (
        <MoneyColumns value={{ amount: moneyColumn([
          ...data.dueSoon.map(row => row.amountCents), ...data.upcoming.map(row => row.amountCents),
          ...data.paidThisMonth.map(row => row.paidAmountCents), ...data.otherBills.map(row => row.amountCents),
        ]) }}>
          <BillsLead summary={data} />
          {data.dueSoon.length > 0 ? (
            <BillSection title="Due soon">
              {data.dueSoon.map((row) => <DueRow key={`${row.bill.id}-${row.dueDate}`} row={row} onEdit={edit} />)}
            </BillSection>
          ) : null}
          {data.upcoming.length > 0 ? (
            <BillSection title="Upcoming">
              {data.upcoming.map((row) => <DueRow key={`${row.bill.id}-${row.dueDate}`} row={row} onEdit={edit} />)}
            </BillSection>
          ) : null}
          {data.paidThisMonth.length > 0 ? (
            <BillSection title="Paid this month">
              {data.paidThisMonth.map((row) => <PaidRow key={row.transactionId} row={row} onEdit={edit} />)}
            </BillSection>
          ) : null}
          {(["Other bills", "Expected income"] as const).map(title => {
            const rows = data.otherBills.filter(bill => (bill.amountCents > 0) === (title === "Expected income"));
            return rows.length > 0 && <BillSection key={title} title={title}>
              {rows.map(bill => <LaterRow key={bill.id} bill={bill} onEdit={edit} />)}
            </BillSection>;
          })}
        </MoneyColumns>
      )}
      {!summary.isError && review}
      {editing ? <BillDialog bill={editing.bill} suggestion={editing.suggestion} onClose={() => setEditing(null)} /> : null}
    </>
  );
}

function BillsLead({ summary: { period, totals } }: { summary: BillsSummary }) {
  return (
    <section aria-labelledby="bills-lead" className="flex flex-wrap items-center justify-between gap-x-10 gap-y-3 rounded-2xl bg-panel p-5 text-panel-foreground @2xl/page:p-6">
      <div className="flex flex-col gap-1">
        <h2 id="bills-lead" className="eyebrow text-panel-muted">Left to pay</h2>
        <strong className="text-[clamp(1.875rem,1.2rem+3.5cqi,2.75rem)]"><Figure cents={totals.unpaidCents} /></strong>
      </div>
      {totals.committedCents > 0 && (
        <div className="flex min-w-0 flex-1 basis-72 flex-col gap-2 text-sm tabular-nums @xl/page:max-w-sm">
          <span className="text-panel-muted">{formatPeriodRange(period.startDate, period.endDate)}</span>
          <progress aria-label="Bills paid" value={totals.paidCents} max={totals.committedCents} className="funding-progress" />
          <p>{fmtCents(totals.paidCents)} paid of {fmtCents(totals.committedCents)}</p>
        </div>
      )}
    </section>
  );
}

function BillSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-1 rounded-2xl border bg-card p-4 @2xl/page:px-6">
      <h2 className="sheet-title">{title}</h2>
      <ul className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 @3xl/page:grid-cols-[minmax(0,1fr)_auto_auto_7rem]">{children}</ul>
    </section>
  );
}

function BillTitle({ bill, detail, onEdit }: { bill: Bill; detail: ReactNode; onEdit: (bill: Bill) => void }) {
  return (
    <span className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-0.5 @max-md/page:gap-x-0">
      <CategoryMark name={bill.categoryName ?? bill.name} className="row-span-2 size-9 rounded-lg bg-primary/10 p-2 text-primary @max-md/page:hidden" />
      <button type="button" onClick={() => onEdit(bill)} aria-label={`Edit ${bill.name}`}
        className="focus-ring col-start-2 min-w-0 wrap-anywhere rounded-sm text-start font-semibold hover:underline active:underline">
        {bill.name}
      </button>
      <span className="col-start-2 flex min-w-0 flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">{detail}</span>
    </span>
  );
}

const ROW = "col-span-full grid grid-cols-subgrid min-h-14 items-center gap-y-2 border-b py-3 last:border-b-0";
const BADGES = "flex flex-wrap items-center gap-1.5 @max-3xl/page:row-start-2 @3xl/page:justify-end";
const ACTION = "justify-self-end @max-3xl/page:col-start-2 @max-3xl/page:row-start-2";

function dueWords(row: DueBill): string {
  if (row.daysUntilDue < 0) return `Overdue · ${-row.daysUntilDue} ${row.daysUntilDue === -1 ? "day" : "days"}`;
  if (row.daysUntilDue === 0) return "Due today";
  if (row.daysUntilDue === 1) return "Due tomorrow";
  return `In ${row.daysUntilDue} days`;
}

function DueRow({ row, onEdit }: { row: DueBill; onEdit: (bill: Bill) => void }) {
  return (
    <li data-slot="bill-row" data-status={row.status} className={ROW}>
      <BillTitle bill={row.bill} onEdit={onEdit} detail={<>
        <span>{formatPeriodDate(row.dueDate)}</span>
        <span className="wrap-anywhere">· {row.accountName}</span>
        {row.categoryName ? <span className="hidden @3xl/page:inline">· {row.categoryName}</span> : null}
        {row.bill.autopay ? <Badge variant="outline" className="h-5">Autopay</Badge> : null}
      </>} />
      <span className={BADGES}>
        <Badge variant={row.status === "overdue" ? "soft-out" : row.status === "due_soon" ? "soft-warning" : "secondary"}>{dueWords(row)}</Badge>
        {row.envelopeAvailableCents === null ? (
          <Badge variant="outline">No category</Badge>
        ) : row.covered ? (
          <Badge variant="soft-in">Covered</Badge>
        ) : (
          <Badge variant="soft-out">Short by {fmtCents(row.shortCents)}</Badge>
        )}
      </span>
      <strong className="text-right font-heading text-lg font-semibold tracking-[-0.02em] tabular-nums"><ColumnAmount cents={row.amountCents} /></strong>
      {row.canMarkPaid && <PaymentButton row={row} />}
    </li>
  );
}

function PaymentButton({ row }: { row: DueBill }) {
  const markPaid = useMarkBillPaid();
  const navigate = useNavigate();
  const [id] = useState(() => crypto.randomUUID());
  const [open, setOpen] = useState(false);
  const title = `Mark ${row.bill.name} paid`;
  const pay = async (transactionId?: string) => {
    if (markPaid.isPending) return;
    setOpen(false);
    try {
      const payment = transactionId ? { transactionId } : { id };
      const { transaction } = await markPaid.mutateAsync({ billId: row.bill.id, dueDate: row.dueDate, ...payment });
      toast.add({ title: transactionId ? `${row.bill.name} payment linked` : `${row.bill.name} paid`, type: "success", actionProps: {
        children: "View",
        onClick: () => navigate(`/transactions?range=all&transaction=${encodeURIComponent(transaction.id)}`),
      } });
    } catch (err) {
      toast.add({ title: err instanceof Error ? err.message : "Could not mark it paid. Try again.", type: "error" });
    }
  };
  const options = row.paymentOptions;
  const button = (
    <Button size="sm" variant={row.status === "upcoming" ? "outline" : "default"} className={ACTION}
      disabled={markPaid.isPending} onClick={options?.length ? undefined : () => void pay()} aria-label={title}>
      <Check data-icon="inline-start" aria-hidden="true" />
      {markPaid.isPending ? "Saving…" : "Mark paid"}
    </Button>
  );
  if (!options?.length) return button;
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={button} />
      <DialogContent className="gap-4">
        <DialogHeader>
          <DialogTitle className="wrap-anywhere">{title}</DialogTitle>
          <DialogDescription>Due {formatPeriodDate(row.dueDate)} · {row.accountName}</DialogDescription>
        </DialogHeader>
        <div className="grid min-w-0 gap-2">
          <p>Already logged it? Link the expense to avoid counting it twice.</p>
          {options.map((payment) => (
            <Button key={payment.id} variant="outline" className="h-auto min-h-11 flex-wrap justify-between rounded-xl py-2"
              disabled={markPaid.isPending} onClick={() => void pay(payment.id)}>
              <span className="tabular-nums">Link {fmtExact(-payment.amountCents)}</span>
              <span className="text-muted-foreground">{formatPeriodDate(payment.date)}</span>
            </Button>
          ))}
        </div>
        <Button variant="secondary" className="h-auto min-h-11 flex-wrap justify-between rounded-xl py-2"
          disabled={markPaid.isPending} onClick={() => void pay()}>
          <span>Record new payment</span>
          <span className="tabular-nums">{fmtExact(row.amountCents)}</span>
        </Button>
      </DialogContent>
    </Dialog>
  );
}

function PaidRow({ row, onEdit }: { row: PaidBill; onEdit: (bill: Bill) => void }) {
  return (
    <li data-slot="bill-row" data-status="paid" className={ROW}>
      <BillTitle bill={row.bill} onEdit={onEdit} detail={<>
        <span>Paid {formatPeriodDate(row.paidDate)}</span>
        <span className="wrap-anywhere">· {row.accountName}</span>
      </>} />
      <span className={BADGES}>
        <Badge variant="soft-in"><Check aria-hidden="true" />Paid</Badge>
        {row.bill.autopay ? <Badge variant="outline">Autopay</Badge> : null}
      </span>
      <strong className="text-right font-heading text-lg font-semibold tracking-[-0.02em] text-muted-foreground tabular-nums"><ColumnAmount cents={row.paidAmountCents} /></strong>
      <Link to={`/transactions?range=all&transaction=${encodeURIComponent(row.transactionId)}`}
        className={cn(ACTION, "focus-ring rounded-sm text-sm text-muted-foreground hover:text-foreground")}>View</Link>
    </li>
  );
}

function LaterRow({ bill, onEdit }: { bill: Bill; onEdit: (bill: Bill) => void }) {
  return (
    <li data-slot="bill-row" data-status={bill.active ? "later" : "paused"} className={ROW}>
      <BillTitle bill={bill} onEdit={onEdit} detail={<>
        <span>{CADENCE_LABEL[bill.cadence]}</span>
        <span>{bill.active ? `${bill.amountCents > 0 ? "From" : "Next"} ${formatPeriodDate(bill.nextDueDate)}` : "Paused"}</span>
        <span className="wrap-anywhere">{bill.accountName}</span>
      </>} />
      <span className="hidden justify-end @3xl/page:flex">
        {bill.autopay ? <Badge variant="outline">Autopay</Badge> : null}
      </span>
      <strong className="text-right font-heading text-lg font-semibold tracking-[-0.02em] tabular-nums"><ColumnAmount cents={Math.abs(bill.amountCents)} /></strong>
    </li>
  );
}
