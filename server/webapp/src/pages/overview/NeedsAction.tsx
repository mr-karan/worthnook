import { type ReactNode, useState } from "react";
import { Link } from "react-router";
import { ArrowRight, CalendarDays } from "lucide-react";

import { Skeleton } from "@/components/ui/skeleton";
import { type SpendingRoom, useReport } from "@/api/reports";
import { Figure } from "@/components/Figure";
import { Badge } from "@/components/ui/badge";
import { shiftMonth } from "@/lib/dates";
import { fmtCents, fmtWholeUnitsDown, moneyColumn } from "@/lib/money";
import type { BillReminder, Bootstrap, BudgetCategoryPlan, DueBill } from "@/lib/types";
import { cn } from "cn";
import { WeeklyBalanceCheck } from "../accounts/WeeklyBalanceCheck";
import { isOverspent } from "../budget/planStatus";
import { formatPeriodDate } from "./periodDates";

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

interface Focus {
  label: string;
  amount?: number;
  action: string;
  to: string;
  urgent?: boolean;
  bill?: DueBill;
  note?: string;
  kind?: "payday" | "cover" | "setup";
  account?: ShortAccount;
}

type ShortAccount = SpendingRoom["shortAccounts"][number];

/** Money already in Ready to Assign makes a gap a step still to take, not a loss. */
interface Funds { deficits: boolean; bill(due: DueBill | BillReminder): boolean }

function fundsOf({ budget }: Bootstrap, deficits: BudgetCategoryPlan[]): Funds {
  return {
    deficits: budget.readyToAssign + deficits.reduce((sum, row) => sum + row.availableCents, 0) >= 0,
    // Next month's plan funds next month's bills.
    bill: (due) => budget.readyToAssign >= due.shortCents || ("bill" in due && due.dueDate > budget.period.endDate),
  };
}

const cashFlowUrl = (account: ShortAccount) => "/accounts?view=calendar&income=all&accountId=" + encodeURIComponent(account.accountId);
const coverUrl = (row: BudgetCategoryPlan) => "/budget?cover=" + encodeURIComponent(row.categoryId);
const shortWords = ({ name, date }: ShortAccount) => date ? `${name} goes below zero on ${formatPeriodDate(date)}` : `${name} is below zero`;

function nextDecision(data: Bootstrap, envelopes: BudgetCategoryPlan[], deficit: BudgetCategoryPlan | undefined, funds: Funds, accounts: ShortAccount[]): Focus | null {
  const { budget, bills } = data;
  const short = (account: ShortAccount): Focus => ({
    account, label: shortWords(account), amount: account.shortCents, action: "See cash flow", to: cashFlowUrl(account), urgent: true,
  });
  const below = accounts.find(account => !account.date);
  const due = bills.dueSoon.find(row => row.daysUntilDue <= 0);
  if (!envelopes.some(c => !c.isCreditCardPayment)) {
    return { kind: "setup", label: "Start your plan", amount: budget.readyToAssign, action: "Add a category", to: "/budget" };
  }
  if (below) return short(below);
  if (due) return {
    bill: due, label: due.bill.name + " " + dueWords(due.daysUntilDue), amount: due.amountCents,
    action: due.covered ? "Review payment" : "Review bill", to: "/bills", urgent: due.daysUntilDue < 0 || (!due.covered && !funds.bill(due)),
  };
  if (accounts[0]) return short(accounts[0]);
  if (budget.readyToAssign < 0) return {
    label: "Assigned more than you have", amount: -budget.readyToAssign, action: "Reduce assignments", to: "/budget", urgent: true,
  };
  if (deficit && funds.deficits) return {
    kind: "cover", label: `${deficit.categoryName} needs`, amount: -deficit.availableCents, action: "Assign money", to: coverUrl(deficit),
    note: deficit.isCreditCardPayment ? "You paid the card more than the plan had set aside for it. Ready to Assign has enough to cover it."
      : "You spent this before setting it aside. Ready to Assign has enough to cover it.",
  };
  if (deficit) return {
    kind: "cover", label: deficit.categoryName + (deficit.status === "overspent_card" ? " overspent on card" : " overspent"),
    amount: -deficit.availableCents, action: "Cover overspending",
    to: coverUrl(deficit), urgent: true,
  };
  if (budget.readyToAssign > 0) return {
    kind: "payday", label: "Ready to Assign", amount: budget.readyToAssign, action: "Plan this money", to: "/budget?preview=payday",
  };
  const gap = bills.dueSoon.find(row => !row.covered && !funds.bill(row));
  if (gap) return {
    bill: gap, label: gap.bill.name + " " + dueWords(gap.daysUntilDue), amount: gap.amountCents, action: "Review bills", to: "/bills", urgent: true,
  };
  if (budget.period.totalDays - budget.period.elapsedDays <= 2) return {
    label: "Month ends " + formatPeriodDate(budget.period.endDate), action: "Plan next month",
    to: "/budget?month=" + shiftMonth(data.month, 1),
  };
  return null;
}

function DailyBalances({ envelopes }: { envelopes: BudgetCategoryPlan[] }) {
  const everyday = envelopes.filter(c => !c.isCreditCardPayment && c.target?.kind !== "by_date" && !c.upcomingCents && c.availableCents > 0)
    .sort((a, b) => b.spendingCents - a.spendingCents).slice(0, 3);
  const amount = moneyColumn(everyday.map(c => c.availableCents));
  return <div className="grid gap-2">
    <h3 className="eyebrow text-panel-muted">{everyday.length ? "Available by category" : "All money assigned"}</h3>
    {everyday.map(c => <Link key={c.categoryId} to={"/budget?category=" + encodeURIComponent(c.categoryId)}
      className="focus-ring flex flex-wrap items-baseline justify-between gap-x-3 rounded-sm hover:underline">
      <span className="wrap-anywhere">{c.categoryName}</span><strong className="tabular-nums">{amount(c.availableCents)}</strong>
    </Link>)}
    <Link to="/budget" className="focus-ring inline-flex items-center gap-2 rounded-sm text-sm font-semibold hover:underline">
      See all categories <ArrowRight className="size-4" aria-hidden="true" />
    </Link>
  </div>;
}

export function Standing({ data }: { data?: Bootstrap }) {
  const room = useReport("spending-room");
  if (!data) return <>
    <Skeleton role="status" aria-label="Loading where you stand" className="h-52 w-full rounded-2xl" />
    <Skeleton className="h-52 w-full rounded-2xl" />
  </>;
  const envelopes = data.budget.groups.flatMap(group => group.categories);
  const deficits = envelopes.filter(row => isOverspent(row.status)).sort((a, b) => a.availableCents - b.availableCents);
  const funds = fundsOf(data, deficits);
  const shortAccounts = room.data?.shortAccounts ?? [];
  const decision = nextDecision(data, envelopes, deficits[0], funds, shortAccounts);
  const spending = decision?.kind === "setup" || room.isLoadingError ? undefined : room.data;
  const lowBalance = moneyColumn(spending?.accounts.map(a => a.lowCents) ?? []);
  const overdrawn = spending?.accounts.filter(a => a.lowCents < 0) ?? [];
  // Accounts named under "What needs action" are not repeated here.
  const later = overdrawn.find(a => !shortAccounts.some(row => row.name === a.name));
  const focus = !room.isLoadingError && decision?.kind === "payday" ? null : decision;
  const waiting = decision?.kind === "payday" && room.isLoading;
  return <>
    <div className={cn("flex min-w-0 flex-col justify-between gap-4 rounded-2xl p-5 @2xl/page:p-6",
      focus?.urgent ? "bg-money-out-soft text-foreground" : "lead valley")}>
      {waiting && <span role="status" className="min-h-28 text-sm text-panel-muted">Checking available balances…</span>}
      {spending && !focus && <div className="grid gap-1">
        <h3 className="eyebrow text-panel-muted">{"Set aside for everyday spending " + (spending.payday ? "until the " + formatPeriodDate(spending.payday) + " deposit" : "through " + formatPeriodDate(spending.through))}</h3>
        <strong className="text-figure-lead"><Figure cents={spending.availableCents} /></strong>
        <p className="text-sm">{fmtWholeUnitsDown(spending.dailyCents)} a day · {plural(spending.days, "day", "days")} left</p>
      </div>}
      {focus ? <Link to={focus.to} data-slot="standing-ready"
        className="focus-ring group flex flex-col items-start gap-2 rounded-lg active:opacity-80">
        <h3 className={cn("eyebrow wrap-anywhere", !focus.urgent && "text-panel-muted")}>{focus.label}</h3>
        {focus.amount !== undefined && <strong className="text-figure-lead"><Figure cents={focus.amount} /></strong>}
        {focus.bill && !focus.bill.covered && <span className="text-sm">{funds.bill(focus.bill) ? `${fmtCents(focus.bill.shortCents)} to set aside` : `Short by ${fmtCents(focus.bill.shortCents)}`}</span>}
        {focus.note && <span className="text-sm">{focus.note}</span>}
        <span className="inline-flex items-center gap-2 rounded-lg bg-card px-3 py-2 text-sm font-semibold text-foreground group-hover:underline">
          {focus.action} <ArrowRight className="size-4" aria-hidden="true" />
        </span>
      </Link> : !waiting && !spending && <DailyBalances envelopes={envelopes} />}
      {spending && <details className="text-sm">
        <summary className="focus-ring min-h-6 cursor-pointer rounded-sm font-semibold hover:underline active:opacity-75">
          {focus ? fmtCents(spending.availableCents) + " for everyday spending through " + formatPeriodDate(spending.through) : "How we calculate this"}
        </summary>
        <div className="grid gap-2 pbs-2">
          <SpendingSteps room={spending} />
          <p>Your plan counts {fmtCents(data.budget.readyToAssignParts.cashCents)} in bank and cash accounts{data.budget.readyToAssign > 0 ? `, with ${fmtCents(data.budget.readyToAssign)} not assigned yet` : ""}.</p>
          <p>Lowest planned balances through {formatPeriodDate(spending.through)} before new spending</p>
          {spending.accounts.map((a, i) => <p key={i} className="flex flex-wrap justify-between gap-2"><span className="wrap-anywhere">{a.name}</span><strong>{lowBalance(a.lowCents)}</strong></p>)}
          <Link className="focus-ring inline-flex items-center underline active:opacity-75" to="/budget">Check category balances</Link>
        </div>
      </details>}
      {spending && later ? <Link className="focus-ring text-sm font-semibold underline active:opacity-75" to="/accounts?view=calendar">
        {later.name} could be {fmtCents(-later.lowCents)} short by {formatPeriodDate(spending.through)}
      </Link> : spending && !overdrawn.length && spending.shortfallCents > 0 && <Link className="focus-ring text-sm font-semibold underline active:opacity-75" to="/budget">
        Your plan needs {fmtCents(spending.shortfallCents)} more than you have
      </Link>}
      {decision?.kind !== "setup" && room.isLoadingError && <button onClick={() => void room.refetch()} className="focus-ring self-start text-sm underline active:opacity-75">Retry spending estimate</button>}
      <Link to="/bills" className="focus-ring flex flex-wrap items-baseline justify-between gap-2 border-bs border-current/20 pbs-4 text-sm hover:underline active:opacity-80">
        <span>Unpaid bills this month</span>
        <strong className="text-base tabular-nums">{fmtCents(data.bills.totals.unpaidCents)}</strong>
      </Link>
    </div>
    <NeedsAction data={data} envelopes={envelopes} leadBill={focus?.bill} funds={funds} leads={focus?.kind === "cover"}
      shortAccounts={shortAccounts.filter(row => row !== focus?.account)}
      overspent={focus?.kind === "cover" ? deficits.slice(1) : deficits}
      showPayday={data.budget.readyToAssign > 0 && focus?.kind !== "payday" && focus?.kind !== "setup"} />
  </>;
}

/** The server's own steps, so they always add up to the figure above. */
function SpendingSteps({ room }: { room: SpendingRoom }) {
  const amount = moneyColumn([room.everydayCents, room.availableCents, ...room.heldBack.map(step => step.cents)]);
  const words = ({ reason, name, belowCents = 0 }: SpendingRoom["heldBack"][number]) => reason === "account"
    ? `Kept back because ${name} is or goes ${fmtCents(belowCents)} below zero`
    : reason === "plan" ? "Kept back because the plan assigns more than you have" : "More than your accounts will hold";
  return <>
    <p className="text-pretty">Everyday categories have no dated goal, bill or card payment. Future income is not counted.</p>
    <ul aria-label="How the amount is worked out" className="grid gap-1">
      <li className="flex justify-between gap-3"><span>In everyday categories</span><span className="tabular-nums">{amount(room.everydayCents)}</span></li>
      {room.heldBack.map((step, i) => <li key={i} className="flex justify-between gap-3">
        <span className="wrap-anywhere">{words(step)}</span><span className="whitespace-nowrap tabular-nums">{amount(-step.cents)}</span>
      </li>)}
      <li className="flex justify-between gap-3 border-bs border-current/20 pbs-1 font-semibold"><span>For everyday spending</span><span className="tabular-nums">{amount(room.availableCents)}</span></li>
    </ul>
  </>;
}

type Tone = "danger" | "warning" | "ok";
const TONE_BADGE: Record<Tone, "soft-out" | "soft-warning" | "soft-in"> = { danger: "soft-out", warning: "soft-warning", ok: "soft-in" };

function ActionRow({ to, tone, word, children }: { to: string; tone: Tone; word: string; children: ReactNode }) {
  return (
    <li className="border-b last:border-b-0">
      <Link to={to} data-tone={tone}
        className="focus-ring group grid min-h-12 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 rounded-lg py-2.5 text-sm hover:bg-muted/50 active:bg-muted/70">
        <Badge variant={TONE_BADGE[tone]}>{word}</Badge>
        <span className="min-w-0 wrap-anywhere">{children}</span>
        <ArrowRight className="size-4 shrink-0 self-center text-muted-foreground group-hover:text-foreground" aria-hidden="true" />
      </Link>
    </li>
  );
}

function dueWords(days: number): string {
  if (days < 0) return `was due ${plural(-days, "day", "days")} ago`;
  if (days === 0) return "is due today";
  return `is due in ${plural(days, "day", "days")}`;
}

function Gap({ row, funds }: { row: DueBill | BillReminder; funds: Funds }) {
  const amount = <strong className="tabular-nums">{fmtCents(row.shortCents)}</strong>;
  return funds.bill(row) ? <> {amount} to set aside.</> : <> Short by {amount}.</>;
}

/** Accounts below zero, overspent envelopes, then bills and card payments due within the week; every figure is the server's. */
function NeedsAction({ data, envelopes, overspent, showPayday, leadBill, funds, leads, shortAccounts }: {
  funds: Funds;
  /** The largest overspent category is already shown above. */
  leads: boolean;
  shortAccounts: ShortAccount[];
  leadBill?: DueBill;
  data: Bootstrap;
  envelopes: BudgetCategoryPlan[];
  overspent: BudgetCategoryPlan[];
  showPayday: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const underfunded = envelopes.filter((row) => row.status === "underfunded");
  const cards = data.bills.reminders.filter((row) => row.kind === "card");
  const paymentUrl = (cardId: string) => {
    const payment = envelopes.find(row => data.cardCategories[row.categoryId] === cardId);
    return payment ? "/budget?category=" + encodeURIComponent(payment.categoryId) : "/budget";
  };
  const rows: ReactNode[] = [];
  const covered: ReactNode[] = [];
  for (const account of shortAccounts) rows.push(
    <ActionRow key={`account-${account.accountId}`} to={cashFlowUrl(account)} tone="danger" word="Act now">
      {shortWords(account)} by <strong className="tabular-nums">{fmtCents(account.shortCents)}</strong>.
    </ActionRow>,
  );
  if (overspent.length > 0) {
    const only = overspent.length === 1 ? overspent[0] : undefined;
    const many = leads ? plural(overspent.length, "more category is", "more categories are") : plural(overspent.length, "category is", "categories are");
    rows.push(funds.deficits ? (
      <ActionRow key="overspent" to={only ? coverUrl(only) : "/budget?filter=overspent"} tone="warning" word="To do">
        {only ? <>{only.categoryName} needs <strong className="tabular-nums">{fmtCents(-only.availableCents)}</strong> from Ready to Assign.</>
          : `${many} overspent. Ready to Assign has enough to cover them.`}
      </ActionRow>
    ) : (
      <ActionRow key="overspent" to="/budget?filter=overspent" tone="danger" word="Act now">
        {only ? `${only.categoryName} is overspent by ` : `${many} overspent. `}
        {only ? <strong className="tabular-nums">{fmtCents(-only.availableCents)}</strong> : null}
        {only ? ". Cover it in Plan." : "Cover them in Plan."}
      </ActionRow>
    ));
  }
  if (showPayday) rows.push(
    <ActionRow key="payday" to="/budget?preview=payday" tone="ok" word="Plan this money">
      <strong className="tabular-nums">{fmtCents(data.budget.readyToAssign)}</strong> ready to assign.
    </ActionRow>,
  );
  for (const due of data.bills.dueSoon) {
    if (due === leadBill) continue;
    (due.covered && due.status !== "overdue" ? covered : rows).push(
      <ActionRow key={`bill-${due.bill.id}-${due.dueDate}`} to="/bills" tone={due.status === "overdue" ? "danger" : due.covered ? "ok" : "warning"}
        word={due.status === "overdue" ? "Overdue" : due.covered ? "Covered" : funds.bill(due) ? "To do" : "Short"}>
        {due.bill.name} <strong className="tabular-nums">{fmtCents(due.amountCents)}</strong> {dueWords(due.daysUntilDue)}.
        {!due.covered ? <Gap row={due} funds={funds} /> : null}
      </ActionRow>,
    );
  }
  for (const card of cards) {
    (card.covered ? covered : rows).push(
      <ActionRow key={card.id} to={paymentUrl(card.sourceId)} tone={card.covered ? "ok" : "warning"}
        word={card.covered ? "Covered" : funds.bill(card) ? "To do" : "Short"}>
        {card.title} <strong className="tabular-nums">{fmtCents(card.amountCents)}</strong> is due {formatPeriodDate(card.dueDate)}.
        {card.covered ? null : <Gap row={card} funds={funds} />}
      </ActionRow>,
    );
  }
  if (underfunded.length > 0) {
    rows.push(
      <ActionRow key="underfunded" to="/budget?filter=underfunded" tone="warning" word="To do">
        {plural(underfunded.length, "target needs", "targets need")}{" "}
        <strong className="tabular-nums">{fmtCents(data.budget.underfundedCents)}</strong> this month.
      </ActionRow>,
    );
  }
  const visible = (rows.length ? rows : covered).slice(0, 3);
  const more = [...rows, ...covered].slice(visible.length);
  return (
    <div className="flex min-w-0 flex-col gap-2 surface p-5" data-slot="standing-actions">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="sheet-title">{rows.length ? "What needs action" : "Coming up"}</h3>
        <span className="text-xs text-muted-foreground">Today · {formatPeriodDate(data.today)}</span>
      </div>
      {rows.length + covered.length === 0
        ? <p className="py-3 text-sm text-muted-foreground">Nothing due this week.</p>
        : <ul className="flex flex-col">{visible}</ul>}
      {more.length > 0 && (
        <details onToggle={event => setExpanded(event.currentTarget.open)}>
          <summary className="focus-ring min-h-6 cursor-pointer rounded-sm text-sm text-muted-foreground hover:underline active:opacity-75">
            {expanded ? "Show fewer" : `Show ${more.length} more`}
          </summary>
          <ul>{more}</ul>
        </details>
      )}
      <div className="mbs-auto flex flex-wrap items-center justify-between gap-2 border-bs pbs-3">
        <WeeklyBalanceCheck data={data} />
        <Link to="/accounts?view=calendar" className="focus-ring inline-flex items-center gap-2 rounded-sm text-sm font-semibold text-primary hover:underline">
          <CalendarDays className="size-4" aria-hidden="true" /> Cash flow calendar
        </Link>
      </div>
    </div>
  );
}
