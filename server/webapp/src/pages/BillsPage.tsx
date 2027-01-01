import { createContext, useContext, useRef, useState, type ReactNode, type RefObject } from "react";
import { Link, useNavigate } from "react-router";
import { CalendarClock, Check, Ellipsis, Plus } from "lucide-react";

import { useMarkBillPaid, useSkipBill } from "@/api/bills";
import { type SuggestedBill, useReport } from "@/api/reports";
import { RecurringReview, useIgnoredCharges } from "./bills/RecurringReview";
import { useBootstrap } from "@/api/ledger";
import { BrandLogo, payeeLogo } from "@/components/BrandLogo";
import { CategoryMark } from "@/components/CategoryMark";
import { ColumnAmount, Figure, MoneyColumns } from "@/components/Figure";
import { PageHeader } from "@/components/PageHeader";
import { EmptyState, ErrorState } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast";
import { civilDate } from "@/lib/dates";
import { fmtCents, fmtExact, moneyColumn } from "@/lib/money";
import type { Bill, BillsSummary, DueBill, OtherBill, PaidBill } from "@/lib/types";
import { useUndo } from "@/undo/UndoProvider";
import { cn } from "cn";
import { BillDialog, CADENCE_LABEL } from "./bills/BillDialog";
import { formatPeriodDate, formatPeriodRange } from "./overview/periodDates";

type Editing = { bill: Bill | null; suggestion?: SuggestedBill } | null;

/** A paid bill leaves its place and another row moves under the pointer, so the list ignores the second click of a double click. */
const SETTLE_MS = 1000;
const PaidAt = createContext<RefObject<number>>({ current: -Infinity });

export function BillsPage() {
  const paidAt = useRef(-Infinity);
  const summary = useBootstrap();
  const recurring = useReport("recurring");
  const [editing, setEditing] = useState<Editing>(null);
  const edit = (bill: Bill | null) => setEditing({ bill });
  const data = summary.data?.bills;
  const [reviewing, setReviewing] = useState(false);
  const charges = useIgnoredCharges(recurring.data?.suggestions);
  const review = data && <RecurringReview query={recurring} bills={data} suggestions={charges.shown} onIgnore={charges.ignore}
    open={reviewing} onOpenChange={setReviewing} onEdit={edit} onAdd={suggestion => setEditing({ bill: null, suggestion })} />;
  const due = data ? [...data.dueSoon, ...data.upcoming] : [];
  const overdue = due.filter(row => row.status === "overdue");
  const soon = data?.dueSoon.filter(row => row.status !== "overdue") ?? [];
  // Money waiting in Ready to Assign can still fill every envelope, so nothing is missing yet. Next month's plan funds next month's bills.
  const isNext = (row: DueBill) => row.dueDate > data!.period.endDate;
  const canFund = !!summary.data && summary.data.budget.readyToAssign >= due.reduce((sum, row) => sum + (row.envelopeAvailableCents === null || isNext(row) ? 0 : row.shortCents), 0);
  return (
    <PaidAt value={paidAt}>
      <div className="contents" onClickCapture={(event) => {
        if (performance.now() - paidAt.current >= SETTLE_MS) return;
        event.preventDefault();
        event.stopPropagation();
      }}>
      <PageHeader title="Bills" actions={
        <Button size="sm" disabled={!data} onClick={() => edit(null)}>
          <Plus data-icon="inline-start" aria-hidden="true" />
          Add bill
        </Button>
      } />
      {summary.isLoadingError ? (
        <ErrorState title="Could not load bills." message={summary.error.message} onRetry={() => void summary.refetch()} />
      ) : !data ? (
        <div role="status" aria-label="Loading bills" aria-busy="true" className="flex flex-col gap-4">
          <Skeleton className="h-44 w-full rounded-2xl" />
          <Skeleton className="h-64 w-full rounded-2xl" />
        </div>
      ) : data.totals.committedCents === 0 && !due.length && data.otherBills.length === 0 ? (
        <EmptyState icon={CalendarClock} title="No bills yet."
          hint="Add rent or a subscription to see when it’s due." />
      ) : (
        <MoneyColumns value={{ amount: moneyColumn([
          ...data.dueSoon.map(row => row.amountCents), ...data.upcoming.map(row => row.amountCents),
          ...data.paidThisMonth.map(row => row.paidAmountCents), ...data.otherBills.map(row => row.amountCents),
        ]) }}>
          <BillsLead summary={data} />
          {charges.shown.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-3 surface p-4 text-sm @2xl/page:px-6">
              <p>{charges.shown.length === 1 ? "1 repeating charge isn’t" : `${charges.shown.length} repeating charges aren’t`} in your bills yet.</p>
              <Button variant="outline" size="sm" onClick={() => {
                setReviewing(true);
                requestAnimationFrame(() => document.getElementById("recurring-charges")?.scrollIntoView({ block: "center" }));
              }}>Review</Button>
            </div>
          )}
          {([["Overdue", overdue], ["Due in the next 7 days", soon], ["Later this month", data.upcoming]] as const).map(([title, rows]) => rows.length > 0 && (
            <BillSection key={title} title={title}>
              {rows.map((row) => <DueRow key={`${row.bill.id}-${row.dueDate}`} row={row} canFund={canFund || isNext(row)} onEdit={edit} />)}
            </BillSection>
          ))}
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
      {!summary.isLoadingError && review}
      {editing ? <BillDialog bill={editing.bill} suggestion={editing.suggestion} onClose={() => setEditing(null)} /> : null}
      </div>
    </PaidAt>
  );
}

function BillsLead({ summary: { month, period, totals } }: { summary: BillsSummary }) {
  return (
    <section aria-labelledby="bills-lead" className="flex flex-wrap items-center justify-between gap-x-10 gap-y-3 lead p-5 @2xl/page:p-6">
      <div className="flex flex-col gap-1">
        <h2 id="bills-lead" className="eyebrow text-panel-muted">Left to pay in {civilDate(`${month}-01`, { month: "long" })}</h2>
        <strong className="text-figure-lead"><Figure cents={totals.unpaidCents} /></strong>
      </div>
      <div className="flex min-w-0 flex-1 basis-72 flex-col gap-2 text-sm tabular-nums @xl/page:max-w-sm">
        <span className="text-panel-muted">{formatPeriodRange(period.startDate, period.endDate)}</span>
        {totals.committedCents > 0 && <>
          <progress aria-label="Bills paid" value={totals.paidCents} max={totals.committedCents} className="funding-progress" />
          <p>{fmtCents(totals.paidCents)} paid of {fmtCents(totals.committedCents)}</p>
        </>}
      </div>
      <p className="basis-full text-sm text-panel-muted">Marking a bill paid only records it here. Worthnook never pays bills or connects to your bank.</p>
    </section>
  );
}

function BillSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-1 surface p-4 @2xl/page:px-6">
      <h2 className="sheet-title">{title}</h2>
      <ul className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 @3xl/page:grid-cols-[minmax(0,1fr)_auto_auto_9.5rem]">{children}</ul>
    </section>
  );
}

function BillTitle({ bill, detail, onEdit }: { bill: Bill; detail: ReactNode; onEdit: (bill: Bill) => void }) {
  const logo = payeeLogo(bill.payeeName) ?? payeeLogo(bill.name);
  return (
    <span className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-0.5 @max-md/page:gap-x-0">
      {logo ? <BrandLogo id={logo} className="row-span-2 size-9 @max-md/page:hidden" />
        : <CategoryMark name={bill.categoryName ?? bill.name} className="row-span-2 size-9 rounded-lg bg-primary/10 p-2 text-primary @max-md/page:hidden" />}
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

function DueRow({ row, canFund, onEdit }: { row: DueBill; canFund: boolean; onEdit: (bill: Bill) => void }) {
  // The category holds enough on paper, but the accounts hold less than the plan.
  const planShort = (useBootstrap().data?.budget.readyToAssign ?? 0) < 0;
  return (
    <li data-slot="bill-row" data-status={row.status} className={ROW}>
      <BillTitle bill={row.bill} onEdit={onEdit} detail={<>
        <span>{formatPeriodDate(row.dueDate)}</span>
        <span className="wrap-anywhere">· {row.accountName}</span>
        {row.categoryName ? <span className="wrap-anywhere">· {row.categoryName}</span> : null}
        {row.bill.autopay ? <Badge variant="outline" className="h-5">Autopay</Badge> : null}
      </>} />
      <span className={BADGES}>
        <Badge variant={row.status === "overdue" ? "soft-out" : row.status === "due_soon" ? "soft-warning" : "secondary"}>{dueWords(row)}</Badge>
        {row.envelopeAvailableCents === null ? (
          <Badge variant="outline">No category</Badge>
        ) : row.covered ? (
          planShort ? <Badge variant="soft-warning">Plan is short</Badge> : <Badge variant="soft-in">Covered</Badge>
        ) : canFund ? (
          <Badge variant="outline">{fmtCents(row.shortCents)} to set aside</Badge>
        ) : (
          <Badge variant="soft-out">Short by {fmtCents(row.shortCents)}</Badge>
        )}
      </span>
      <strong className="text-end font-heading text-lg font-semibold tracking-[-0.02em] tabular-nums"><ColumnAmount cents={row.amountCents} /></strong>
      {row.canMarkPaid && <span className={cn(ACTION, "flex items-center gap-1")}><PaymentButton row={row} /><RowMenu row={row} /></span>}
    </li>
  );
}

function PaymentButton({ row }: { row: DueBill }) {
  const markPaid = useMarkBillPaid();
  const navigate = useNavigate();
  const { trackChange } = useUndo();
  const paidAt = useContext(PaidAt);
  const [id] = useState(() => crypto.randomUUID());
  const [open, setOpen] = useState(false);
  const title = `Mark ${row.bill.name} paid`;
  const pay = async (transactionId?: string) => {
    if (markPaid.isPending) return;
    setOpen(false);
    try {
      const payment = transactionId ? { transactionId } : { id };
      const { transaction, changeId } = await markPaid.mutateAsync({ billId: row.bill.id, dueDate: row.dueDate, ...payment });
      paidAt.current = performance.now();
      const label = transactionId ? `${row.bill.name} payment linked` : `${row.bill.name} paid`;
      if (changeId) return trackChange({ changeId, label });
      toast.add({ title: label, type: "success", actionProps: {
        children: "View",
        onClick: () => navigate(`/transactions?range=all&transaction=${encodeURIComponent(transaction.id)}`),
      } });
    } catch (err) {
      toast.add({ title: err instanceof Error ? err.message : "Could not mark it paid. Try again.", type: "error" });
    }
  };
  const options = row.paymentOptions;
  const button = (
    <Button size="sm" variant={row.status === "upcoming" ? "outline" : "default"}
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
            <Button key={payment.id} variant="outline" size="wrap"
              disabled={markPaid.isPending} onClick={() => void pay(payment.id)}>
              <span className="tabular-nums">Link {fmtExact(-payment.amountCents)}</span>
              <span className="text-muted-foreground">{formatPeriodDate(payment.date)}</span>
            </Button>
          ))}
        </div>
        <Button variant="secondary" size="wrap"
          disabled={markPaid.isPending} onClick={() => void pay()}>
          <span>Record new payment</span>
          <span className="tabular-nums">{fmtExact(row.amountCents)}</span>
        </Button>
      </DialogContent>
    </Dialog>
  );
}

function RowMenu({ row: { bill, dueDate } }: { row: DueBill }) {
  const skip = useSkipBill();
  const { trackChange } = useUndo();
  const paidAt = useContext(PaidAt);
  const skipOne = async () => {
    if (skip.isPending) return;
    try {
      const { bill: saved, changeId } = await skip.mutateAsync({ billId: bill.id, dueDate });
      paidAt.current = performance.now();
      const next = saved.active ? `Next due ${formatPeriodDate(saved.nextDueDate)}.` : "It has no more payments.";
      if (changeId) trackChange({ changeId, label: `${bill.name} skipped`, title: `${bill.name} skipped. ${next}` });
    } catch (err) {
      toast.add({ title: err instanceof Error ? err.message : "Could not skip it. Try again.", type: "error" });
    }
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" disabled={skip.isPending} />} aria-label={`More for ${bill.name}`}>
        <Ellipsis aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto">
        <DropdownMenuItem onClick={() => void skipOne()}>Skip this one</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function PaidRow({ row, onEdit }: { row: PaidBill; onEdit: (bill: Bill) => void }) {
  return (
    <li data-slot="bill-row" data-status="paid" className={ROW}>
      <BillTitle bill={row.bill} onEdit={onEdit} detail={<>
        <span>Paid {formatPeriodDate(row.paidDate)}</span>
        {/* A payment matched by payee has not moved the saved date on. */}
        {row.matchedBy !== "linked" ? null : row.bill.active ? <span>· Next due {formatPeriodDate(row.bill.nextDueDate)}</span>
          : row.bill.cadence !== "once" ? <span>· Last payment</span> : null}
        <span className="wrap-anywhere">· {row.accountName}</span>
      </>} />
      <span className={BADGES}>
        {row.bill.autopay ? <Badge variant="outline">Autopay</Badge> : null}
      </span>
      <strong className="text-end font-heading text-lg font-semibold tracking-[-0.02em] text-muted-foreground tabular-nums"><ColumnAmount cents={row.paidAmountCents} /></strong>
      <Link to={`/transactions?range=all&transaction=${encodeURIComponent(row.transactionId)}`}
        className={cn(ACTION, "focus-ring inline-flex items-center rounded-sm text-sm text-muted-foreground hover:text-foreground")}>View payment</Link>
    </li>
  );
}

function laterWords({ active, ended, cadence, amountCents, nextDueDate, endDate }: OtherBill): string {
  if (ended) return "Ended";
  if (!active) return "Paused";
  const date = formatPeriodDate(nextDueDate);
  if (cadence === "once") return date;
  return `${amountCents > 0 ? "From" : "Next"} ${date}${endDate ? ` · Ends ${formatPeriodDate(endDate)}` : ""}`;
}

function LaterRow({ bill, onEdit }: { bill: OtherBill; onEdit: (bill: Bill) => void }) {
  return (
    <li data-slot="bill-row" data-status={bill.ended ? "ended" : bill.active ? "later" : "paused"} className={ROW}>
      <BillTitle bill={bill} onEdit={onEdit} detail={<>
        <span>{CADENCE_LABEL[bill.cadence]}</span>
        <span>{laterWords(bill)}</span>
        <span className="wrap-anywhere">{bill.accountName}</span>
        {bill.categoryName ? <span className="wrap-anywhere">· {bill.categoryName}</span> : null}
        {bill.autopay ? <Badge variant="outline" className="h-5 @3xl/page:hidden">Autopay</Badge> : null}
      </>} />
      <span className="hidden justify-end @3xl/page:flex">
        {bill.autopay ? <Badge variant="outline">Autopay</Badge> : null}
      </span>
      <strong className="text-end font-heading text-lg font-semibold tracking-[-0.02em] tabular-nums"><ColumnAmount cents={Math.abs(bill.amountCents)} /></strong>
    </li>
  );
}
