import type { ReactNode } from "react";
import { Link } from "react-router";
import { ArrowRight } from "lucide-react";

import { Figure } from "@/components/Figure";
import { Badge } from "@/components/ui/badge";
import { fmtCents } from "@/lib/money";
import type { Bootstrap } from "@/lib/types";
import { cn } from "@/lib/utils";
import { formatPeriodDate } from "./periodDates";

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

export function ReadyToAssignHero({ data }: { data: Bootstrap }) {
  const cents = data.budget.readyToAssign;
  const over = cents < 0;
  return (
    <div className={cn("flex min-w-0 flex-col justify-between gap-4 rounded-2xl p-5 @2xl/page:p-6",
      over ? "bg-money-out-soft text-foreground" : "bg-panel text-panel-foreground")}>
      <Link to="/budget" data-slot="standing-ready" data-state={over ? "over_assigned" : cents === 0 ? "assigned" : "unassigned"}
        className="focus-ring group flex flex-col gap-2 rounded-lg active:opacity-80">
        <span className={cn("eyebrow", !over && "text-panel-muted")}>
          {over ? "Assigned more than you have" : cents === 0 ? "All money assigned" : "Ready to Assign"}
        </span>
        <strong className="text-[clamp(1.75rem,7cqi,3.25rem)]"><Figure cents={cents} /></strong>
        <span className="inline-flex items-center gap-2 text-sm font-semibold group-hover:underline">
          {over ? "Reduce assignments" : cents === 0 ? "Open Plan" : "Assign money in Plan"}
          <ArrowRight className="size-4" aria-hidden="true" />
        </span>
      </Link>
      <Link to="/bills" className="focus-ring flex flex-wrap items-baseline justify-between gap-2 border-bs border-current/20 pbs-4 text-sm hover:underline active:opacity-80">
        <span>Left to pay this month</span>
        <strong className="text-base tabular-nums">{fmtCents(data.bills.totals.unpaidCents)}</strong>
      </Link>
    </div>
  );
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
export function NeedsAction({ data }: { data: Bootstrap }) {
  const envelopes = data.budget.groups.flatMap((group) => group.categories);
  const overspent = envelopes.filter((row) => row.status === "overspent" || row.status === "overspent_card");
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
  for (const due of data.bills.dueSoon) {
    (due.covered && due.status !== "overdue" ? covered : rows).push(
      <ActionRow key={`bill-${due.bill.id}-${due.dueDate}`} to="/bills" tone={due.status === "overdue" ? "danger" : due.covered ? "ok" : "warning"}
        word={due.status === "overdue" ? "Overdue" : due.covered ? "Covered" : "Short"}>
        {due.bill.name} <strong className="tabular-nums">{fmtCents(due.amountCents)}</strong> {dueWords(due.daysUntilDue)}.
        {!due.covered && due.status !== "overdue" ? <> Short by <strong className="tabular-nums">{fmtCents(due.shortCents)}</strong>.</> : null}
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
  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-2xl border bg-card p-5" data-slot="standing-actions">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="sheet-title">{rows.length ? "What needs action" : "Coming up"}</h3>
        <span className="text-xs text-muted-foreground">Today · {formatPeriodDate(data.today)}</span>
      </div>
      {rows.length + covered.length === 0
        ? <p className="py-3 text-sm text-muted-foreground">Nothing needs action now.</p>
        : <ul className="flex flex-col">{rows}{rows.length ? null : covered}</ul>}
      {rows.length > 0 && covered.length > 0 && (
        <details>
          <summary className="focus-ring cursor-pointer rounded-sm text-sm text-muted-foreground hover:underline active:opacity-75">
            {plural(covered.length, "covered payment", "covered payments")}
          </summary>
          <ul>{covered}</ul>
        </details>
      )}
    </div>
  );
}
