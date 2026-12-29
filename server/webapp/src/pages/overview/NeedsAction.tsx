import type { ReactNode } from "react";
import { Link } from "react-router";
import { ArrowRight, CalendarDays } from "lucide-react";

import { Skeleton } from "@/components/ui/skeleton";
import { useReport } from "@/api/reports";
import { Figure } from "@/components/Figure";
import { Badge } from "@/components/ui/badge";
import { shiftMonth } from "@/lib/dates";
import { fmtCents, fmtWholeUnitsDown, moneyColumn } from "@/lib/money";
import type { Bootstrap, BudgetCategoryPlan, DueBill } from "@/lib/types";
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
  kind?: "payday" | "cover" | "setup";
}

function nextDecision(data: Bootstrap, envelopes: BudgetCategoryPlan[], deficit?: BudgetCategoryPlan): Focus | null {
  const { budget, bills } = data;
  const due = bills.dueSoon.find(row => row.daysUntilDue <= 0);
  if (!envelopes.some(c => !c.isCreditCardPayment)) {
    return { kind: "setup", label: "Start your plan", amount: budget.readyToAssign, action: "Add a category", to: "/budget" };
  }
  if (due) return {
    bill: due, label: due.bill.name + " " + dueWords(due.daysUntilDue), amount: due.amountCents,
    action: due.covered ? "Review payment" : "Review bill", to: "/bills", urgent: !due.covered || due.daysUntilDue < 0,
  };
  if (budget.readyToAssign < 0) return {
    label: "Assigned more than you have", amount: -budget.readyToAssign, action: "Reduce assignments", to: "/budget", urgent: true,
  };
  if (deficit) return {
    kind: "cover", label: deficit.categoryName + (deficit.status === "overspent_card" ? " overspent on card" : " overspent"),
    amount: -deficit.availableCents, action: "Cover overspending",
    to: "/budget?cover=" + encodeURIComponent(deficit.categoryId), urgent: true,
  };
  if (budget.readyToAssign > 0) return {
    kind: "payday", label: "Ready to Assign", amount: budget.readyToAssign, action: "Plan payday", to: "/budget?preview=payday",
  };
  const gap = bills.dueSoon.find(row => !row.covered);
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
  const decision = nextDecision(data, envelopes, deficits[0]);
  const spending = decision?.kind === "setup" || room.isLoadingError ? undefined : room.data;
  const lowBalance = moneyColumn(spending?.accounts.map(a => a.lowCents) ?? []);
  const focus = !room.isLoadingError && decision?.kind === "payday" ? null : decision;
  const waiting = decision?.kind === "payday" && room.isLoading;
  return <>
    <div className={cn("flex min-w-0 flex-col justify-between gap-4 rounded-2xl p-5 @2xl/page:p-6",
      focus?.urgent ? "bg-money-out-soft text-foreground" : "lead valley")}>
      {waiting && <span role="status" className="min-h-28 text-sm text-panel-muted">Checking available balances…</span>}
      {spending && !focus && <div className="grid gap-1">
        <h3 className="eyebrow text-panel-muted">{spending.payday ? "Available until " + formatPeriodDate(spending.payday) + " deposit" : "Available through " + formatPeriodDate(spending.through)}</h3>
        <strong className="text-[clamp(1.85rem,1rem+5cqi,3rem)]"><Figure cents={spending.availableCents} /></strong>
        <p className="text-sm">{fmtWholeUnitsDown(spending.dailyCents)} a day · {plural(spending.days, "day", "days")} left</p>
      </div>}
      {focus ? <Link to={focus.to} data-slot="standing-ready"
        className="focus-ring group flex flex-col items-start gap-2 rounded-lg active:opacity-80">
        <h3 className={cn("eyebrow wrap-anywhere", !focus.urgent && "text-panel-muted")}>{focus.label}</h3>
        {focus.amount !== undefined && <strong className="text-[clamp(1.9rem,1.375rem+4cqi,3rem)]"><Figure cents={focus.amount} /></strong>}
        {focus.bill && !focus.bill.covered && <span className="text-sm">Short by {fmtCents(focus.bill.shortCents)}</span>}
        <span className="inline-flex items-center gap-2 rounded-lg bg-card px-3 py-2 text-sm font-semibold text-foreground group-hover:underline">
          {focus.action} <ArrowRight className="size-4" aria-hidden="true" />
        </span>
      </Link> : !waiting && !spending && <DailyBalances envelopes={envelopes} />}
      {spending && <details className="text-sm">
        <summary className="focus-ring cursor-pointer rounded-sm font-semibold hover:underline active:opacity-75">
          {focus ? fmtCents(spending.availableCents) + " for everyday spending through " + formatPeriodDate(spending.through) : "How we calculate this"}
        </summary>
        <div className="grid gap-2 pbs-2">
          <p className="text-pretty">{fmtCents(spending.everydayCents)} across categories without a dated goal, bill or card payment. We hold back any shortfall in the plan and exclude future income and unassigned cash.</p>
          <p>Lowest planned balances through {formatPeriodDate(spending.through)} before new spending</p>
          {spending.accounts.map((a, i) => <p key={i} className="flex flex-wrap justify-between gap-2"><span className="wrap-anywhere">{a.name}</span><strong>{lowBalance(a.lowCents)}</strong></p>)}
          <Link className="focus-ring inline-flex items-center underline active:opacity-75" to="/budget">Check category balances</Link>
        </div>
      </details>}
      {spending && spending.shortfallCents > 0 && <Link className="focus-ring text-sm font-semibold underline active:opacity-75" to={spending.accounts.some(a => a.lowCents < 0) ? "/accounts?view=calendar" : "/budget"}>
        Check a {fmtCents(spending.shortfallCents)} shortfall
      </Link>}
      {decision?.kind !== "setup" && room.isLoadingError && <button onClick={() => void room.refetch()} className="focus-ring self-start text-sm underline active:opacity-75">Retry spending estimate</button>}
      <Link to="/bills" className="focus-ring flex flex-wrap items-baseline justify-between gap-2 border-bs border-current/20 pbs-4 text-sm hover:underline active:opacity-80">
        <span>Unpaid bills this month</span>
        <strong className="text-base tabular-nums">{fmtCents(data.bills.totals.unpaidCents)}</strong>
      </Link>
    </div>
    <NeedsAction data={data} envelopes={envelopes} leadBill={focus?.bill}
      overspent={focus?.kind === "cover" ? deficits.slice(1) : deficits}
      showPayday={data.budget.readyToAssign > 0 && focus?.kind !== "payday" && focus?.kind !== "setup"} />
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

/** Overspent envelopes, then bills and card payments due within the week; every figure is the server's. */
function NeedsAction({ data, envelopes, overspent, showPayday, leadBill }: {
  leadBill?: DueBill;
  data: Bootstrap;
  envelopes: BudgetCategoryPlan[];
  overspent: BudgetCategoryPlan[];
  showPayday: boolean;
}) {
  const underfunded = envelopes.filter((row) => row.status === "underfunded");
  const cards = data.bills.reminders.filter((row) => row.kind === "card");
  const rows: ReactNode[] = [];
  const covered: ReactNode[] = [];
  if (overspent.length > 0) {
    const only = overspent.length === 1 ? overspent[0] : undefined;
    rows.push(
      <ActionRow key="overspent" to="/budget?filter=overspent" tone="danger" word="Act now">
        {only ? `${only.categoryName} is overspent by ` : `${plural(overspent.length, "category is", "categories are")} overspent. `}
        {only ? <strong className="tabular-nums">{fmtCents(-only.availableCents)}</strong> : null}
        {only ? ". " : null}Cover it in Plan.
      </ActionRow>,
    );
  }
  if (showPayday) rows.push(
    <ActionRow key="payday" to="/budget?preview=payday" tone="ok" word="Plan payday">
      <strong className="tabular-nums">{fmtCents(data.budget.readyToAssign)}</strong> ready to assign.
    </ActionRow>,
  );
  for (const due of data.bills.dueSoon) {
    if (due === leadBill) continue;
    (due.covered && due.status !== "overdue" ? covered : rows).push(
      <ActionRow key={`bill-${due.bill.id}-${due.dueDate}`} to="/bills" tone={due.status === "overdue" ? "danger" : due.covered ? "ok" : "warning"}
        word={due.status === "overdue" ? "Overdue" : due.covered ? "Covered" : "Short"}>
        {due.bill.name} <strong className="tabular-nums">{fmtCents(due.amountCents)}</strong> {dueWords(due.daysUntilDue)}.
        {!due.covered ? <> Short by <strong className="tabular-nums">{fmtCents(due.shortCents)}</strong>.</> : null}
      </ActionRow>,
    );
  }
  for (const card of cards) {
    (card.covered ? covered : rows).push(
      <ActionRow key={card.id} to={`/transactions?accounts=${encodeURIComponent(card.sourceId)}`} tone={card.covered ? "ok" : "warning"}
        word={card.covered ? "Covered" : "Short"}>
        {card.title} <strong className="tabular-nums">{fmtCents(card.amountCents)}</strong> is due {formatPeriodDate(card.dueDate)}.
        {card.covered ? null : <> Short by <strong className="tabular-nums">{fmtCents(card.shortCents)}</strong>.</>}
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
        ? <p className="py-3 text-sm text-muted-foreground">No other payments coming up this week.</p>
        : <ul className="flex flex-col">{visible}</ul>}
      {more.length > 0 && (
        <details>
          <summary className="focus-ring cursor-pointer rounded-sm text-sm text-muted-foreground hover:underline active:opacity-75">
            Show {more.length} more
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
