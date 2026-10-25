import type { ReactNode } from "react";
import { Link } from "react-router";
import { ArrowRight } from "lucide-react";

import { type CardBillState, type Standing, useStanding } from "@/api/standing";
import { Figure } from "@/components/Figure";
import { ErrorState } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { fmtCents } from "@/lib/money";
import { cn } from "@/lib/utils";
import { formatPeriodDate } from "./periodDates";

const READY_WORDS: Record<Standing["readyToAssign"]["state"], { label: string; hint: string }> = {
  unassigned: { label: "Ready to Assign", hint: "Assign this money to categories in Plan." },
  assigned: { label: "All money assigned", hint: "All money is in categories." },
  over_assigned: { label: "Assigned more than you have", hint: "Take money back from a category." },
};

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** Every figure comes from /standing; this component only words and links them. */
export function WhereYouStand({ enabled }: { enabled: boolean }) {
  const query = useStanding(enabled);
  if (query.isLoading) {
    return (
      <div role="status" aria-label="Loading where you stand" aria-busy="true" className={STANDING_GRID}>
        <Skeleton className="h-32 w-full" />
        <Skeleton className="h-32 w-full" />
      </div>
    );
  }
  if (!query.data) {
    return query.isError
      ? <ErrorState title="Could not load where you stand." message={query.error.message} onRetry={() => void query.refetch()} />
      : null;
  }
  return (
    <section className={STANDING_GRID} aria-labelledby="where-you-stand">
      <h2 id="where-you-stand" className="sr-only">Where you stand</h2>
      <ReadyToAssign standing={query.data} />
      <Actions standing={query.data} />
    </section>
  );
}

/** Slow figures and terms of art go last, each with a line that says what it measures. */
export function BigPicture({ enabled }: { enabled: boolean }) {
  const query = useStanding(enabled);
  if (query.isLoading) return <Skeleton role="status" aria-label="Loading the big picture" className="h-48 w-full" />;
  if (!query.data) return null;
  const { runway, netPosition } = query.data;
  const months = runway.months;
  return (
    <section className="flex flex-col gap-3" aria-labelledby="big-picture">
      <div className="flex flex-col gap-1">
        <h2 id="big-picture" className="eyebrow">Big picture</h2>
        <p className="text-sm text-muted-foreground">These change over months, not days.</p>
      </div>
      <ul className="flex flex-col">
        <NetPosition position={netPosition} />
        {months !== null ? <Runway runway={runway} months={months} /> : <li className="border-b py-3"><NoRunway runway={runway} /></li>}
        {months !== null && runway.ageOfMoneyDays !== null ? (
          <BigRow title="Age of Money" subtitle="The average time money stays before you spend it." figure={plural(runway.ageOfMoneyDays, "day", "days")} />
        ) : null}
      </ul>
    </section>
  );
}

const STANDING_GRID = "grid gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] lg:gap-12";
const BIG_ROW = "grid min-h-14 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-6 gap-y-1 border-b py-3 first:border-t";

function ReadyToAssign({ standing }: { standing: Standing }) {
  const { cents, state } = standing.readyToAssign;
  const words = READY_WORDS[state];
  return (
    <Link to="/budget" data-slot="standing-ready" data-state={state} className="focus-ring group flex min-w-0 flex-col gap-2 self-start rounded-sm">
      <span className="eyebrow">{words.label}</span>
      <strong className={cn("text-5xl leading-none font-light xl:text-6xl", state === "over_assigned" && "text-money-out")}>
        <Figure cents={cents} />
      </strong>
      <small className="flex items-center gap-1 text-sm text-muted-foreground group-hover:text-foreground">
        {words.hint} <ArrowRight className="size-3.5" aria-hidden="true" />
      </small>
    </Link>
  );
}

function ageOfMoneyWords(days: number | null): string {
  return days === null ? "Age of Money: not known yet" : `Age of Money: ${plural(days, "day", "days")}, the average time money stays before you spend it`;
}

function BigRow({ title, subtitle, figure, slot }: { title: string; subtitle: ReactNode; figure: ReactNode; slot?: string }) {
  return (
    <li data-slot={slot} className={BIG_ROW}>
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="text-sm font-medium">{title}</span>
        <span className="text-sm text-muted-foreground">{subtitle}</span>
      </span>
      <span className="text-lg font-medium tabular-nums">{figure}</span>
    </li>
  );
}

function Runway({ runway, months }: { runway: Standing["runway"]; months: number }) {
  return (
    <BigRow slot="standing-runway" title="Runway" figure={`${months} ${months === 1 ? "month" : "months"}`}
      subtitle={runway.averageMonthlySpendingCents === null
        ? "How long bank and cash money lasts at your average spending."
        : `How long bank and cash money lasts at ${fmtCents(runway.averageMonthlySpendingCents)} a month, your average over the last ${plural(runway.basisMonths, "month", "months")}.`} />
  );
}

function NoRunway({ runway }: { runway: Standing["runway"] }) {
  const noHistory = runway.averageMonthlySpendingCents === null;
  const reason = noHistory ? "Runway shows after one full month of spending." : "No runway: average spending is not above zero.";
  return (
    <p data-slot="standing-runway" className="text-sm text-muted-foreground">
      {noHistory && runway.ageOfMoneyDays === null
        ? "Runway and Age of Money show after one full month of spending."
        : `${reason} ${ageOfMoneyWords(runway.ageOfMoneyDays)}.`}
    </p>
  );
}

function NetPosition({ position }: { position: Standing["netPosition"] }) {
  return (
    <li className="border-b first:border-t">
      <Link to="/accounts" data-slot="standing-net" className={cn(BIG_ROW, "focus-ring group border-0 first:border-t-0")}>
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="text-sm font-medium">Net position</span>
          <span className="text-sm text-muted-foreground tabular-nums group-hover:text-foreground">
            What you own minus what you owe. Assets {fmtCents(position.assetsCents)} · Debts {fmtCents(position.debtsCents)}
          </span>
        </span>
        <span className={cn("flex items-center gap-2 text-lg font-medium", position.netCents < 0 && "text-money-out")}>
          <Figure cents={position.netCents} />
          <ArrowRight className="size-4 shrink-0 text-muted-foreground group-hover:text-foreground" aria-hidden="true" />
        </span>
      </Link>
    </li>
  );
}

type Tone = "danger" | "warning" | "ok" | "muted";

const TONE_WORD: Record<"danger" | "warning", string> = { danger: "Act now", warning: "To do" };

const BILL_STATE: Record<CardBillState, { word: string; tone: Tone }> = {
  overdue: { word: "Overdue", tone: "danger" },
  short: { word: "Short", tone: "warning" },
  covered: { word: "Covered", tone: "ok" },
  not_in_plan: { word: "Not in plan", tone: "muted" },
};

const TONE_BADGE: Record<Tone, "soft-out" | "soft-warning" | "soft-in" | "secondary"> = {
  danger: "soft-out", warning: "soft-warning", ok: "soft-in", muted: "secondary",
};

function ActionRow({ to, tone, word, children }: { to: string; tone: Tone; word: string; children: ReactNode }) {
  return (
    <li className="border-b first:border-t">
      <Link
        to={to}
        data-tone={tone}
        className="focus-ring group grid min-h-12 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 py-3 text-sm sm:grid-cols-[6.5rem_minmax(0,1fr)_auto]"
      >
        <span className="col-span-2 sm:col-span-1">
          <Badge variant={TONE_BADGE[tone]}>{word}</Badge>
        </span>
        <span className="min-w-0">{children}</span>
        <ArrowRight className="size-4 shrink-0 self-center text-muted-foreground group-hover:text-foreground" aria-hidden="true" />
      </Link>
    </li>
  );
}

function Actions({ standing }: { standing: Standing }) {
  const { overspent, underfunded, cardBills } = standing.actions;
  const rows: ReactNode[] = [];
  if (overspent.categories.length > 0) {
    const only = overspent.categories.length === 1 ? overspent.categories[0] : undefined;
    rows.push(
      <ActionRow key="overspent" to="/budget?filter=overspent" tone="danger" word={TONE_WORD.danger}>
        {only ? `${only.name} is overspent` : `${plural(overspent.categories.length, "category is", "categories are")} overspent`} by{" "}
        <strong className="tabular-nums">{fmtCents(overspent.cents)}</strong>. Cover it in Plan.
      </ActionRow>,
    );
  }
  if (underfunded.count > 0) {
    rows.push(
      <ActionRow key="underfunded" to="/budget?filter=underfunded" tone="warning" word={TONE_WORD.warning}>
        {plural(underfunded.count, "target needs", "targets need")}{" "}
        <strong className="tabular-nums">{fmtCents(underfunded.cents)}</strong> this month.
      </ActionRow>,
    );
  }
  for (const bill of cardBills) {
    const due = formatPeriodDate(bill.dueDate);
    const { word, tone } = BILL_STATE[bill.state];
    rows.push(
      <ActionRow key={`card-${bill.accountId}`} to={`/transactions?accounts=${encodeURIComponent(bill.accountId)}`}
        tone={tone} word={word}>
        {bill.name} bill <strong className="tabular-nums">{fmtCents(bill.owedCents)}</strong>{" "}
        {bill.state === "overdue" ? `was due ${due}.` : `is due ${due}.`}
        {bill.state === "short" && <> The payment category is short by <strong className="tabular-nums">{fmtCents(bill.shortCents)}</strong>.</>}
        {bill.state === "covered" && " The payment category covers it."}
        {bill.state === "not_in_plan" && " This card is not in the plan."}
      </ActionRow>,
    );
  }
  return (
    <div className="flex min-w-0 flex-col gap-3" data-slot="standing-actions">
      <div className="flex flex-col gap-1">
        <h3 className="eyebrow">What needs action</h3>
        <p className="text-sm text-muted-foreground">Fix these before they cost you.</p>
      </div>
      {rows.length === 0
        ? <p className="border-y py-3 text-sm text-muted-foreground">Nothing needs action now.</p>
        : <ul className="flex flex-col">{rows}</ul>}
    </div>
  );
}
