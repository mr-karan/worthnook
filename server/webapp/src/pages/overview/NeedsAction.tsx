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

/** The plan's figure: positive is money waiting for a job, negative is more assigned than held. */
export function ReadyToAssignHero({ cents }: { cents: number }) {
  const over = cents < 0;
  return (
    <Link to="/budget" data-slot="standing-ready" data-state={over ? "over_assigned" : cents === 0 ? "assigned" : "unassigned"}
      className={cn("focus-ring group relative isolate flex min-h-56 min-w-0 flex-col gap-3 overflow-hidden rounded-[1.75rem] p-6 sm:p-8",
        "after:pointer-events-none after:absolute after:-top-16 after:-right-16 after:-z-10 after:size-64 after:rounded-full after:border-[2.75rem] after:border-current after:opacity-[0.06]",
        over ? "bg-money-out-soft text-foreground" : "bg-panel text-panel-foreground")}>
      <span className={cn("eyebrow", !over && "text-panel-muted")}>
        {over ? "Assigned more than you have" : cents === 0 ? "All money assigned" : "Ready to Assign"}
      </span>
      <strong className="text-[2.75rem] @3xl/page:text-6xl">
        <Figure cents={cents} />
      </strong>
      <small className={cn("text-[0.9375rem]", over ? "text-muted-foreground" : "text-panel-muted")}>
        {over ? "Take money back from a category." : cents === 0 ? "All money is in categories." : "Assign this money to categories in Plan."}
      </small>
      <span className={cn("mt-auto inline-flex h-9 w-fit items-center gap-1.5 rounded-full px-4 text-sm font-semibold transition-colors",
        over ? "bg-card text-foreground" : "bg-panel-foreground text-panel group-hover:bg-panel-foreground/90")}>
        Open Plan <ArrowRight className="size-3.5" aria-hidden="true" />
      </span>
    </Link>
  );
}

type Tone = "danger" | "warning" | "ok";
const TONE_BADGE: Record<Tone, "soft-out" | "soft-warning" | "soft-in"> = { danger: "soft-out", warning: "soft-warning", ok: "soft-in" };

function ActionRow({ to, tone, word, children }: { to: string; tone: Tone; word: string; children: ReactNode }) {
  return (
    <li className="border-b last:border-b-0">
      <Link to={to} data-tone={tone}
        className="focus-ring group grid min-h-12 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1.5 rounded-lg py-3.5 text-sm sm:grid-cols-[6.5rem_minmax(0,1fr)_auto]">
        <span className="col-span-2 sm:col-span-1"><Badge variant={TONE_BADGE[tone]}>{word}</Badge></span>
        <span className="min-w-0">{children}</span>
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
    rows.push(
      <ActionRow key={`bill-${due.bill.id}-${due.dueDate}`} to="/bills" tone={due.status === "overdue" ? "danger" : due.covered ? "ok" : "warning"}
        word={due.status === "overdue" ? "Overdue" : due.covered ? "Covered" : "Short"}>
        {due.bill.name} <strong className="tabular-nums">{fmtCents(due.amountCents)}</strong> {dueWords(due.daysUntilDue)}.
        {!due.covered && due.status !== "overdue" ? <> Short by <strong className="tabular-nums">{fmtCents(due.shortCents)}</strong>.</> : null}
      </ActionRow>,
    );
  }
  for (const card of cards) {
    rows.push(
      <ActionRow key={card.id} to={`/transactions?accounts=${encodeURIComponent(card.sourceId)}`} tone={card.covered ? "ok" : "warning"}
        word={card.covered ? "Covered" : "Short"}>
        {card.title} <strong className="tabular-nums">{fmtCents(card.amountCents)}</strong> is due {formatPeriodDate(card.dueDate)}.
        {card.covered ? " The payment category covers it." : <> The payment category is short by <strong className="tabular-nums">{fmtCents(card.shortCents)}</strong>.</>}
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
    <div className="flex min-w-0 flex-col gap-2 rounded-[1.25rem] border bg-card p-5 shadow-xs sm:p-6 dark:shadow-none" data-slot="standing-actions">
      <div className="flex flex-col gap-1">
        <h3 className="sheet-title">What needs action</h3>
        <p className="text-sm text-muted-foreground">Fix these before they cost you.</p>
      </div>
      {rows.length === 0
        ? <p className="py-3 text-sm text-muted-foreground">Nothing needs action now.</p>
        : <ul className="flex flex-col">{rows}</ul>}
    </div>
  );
}
