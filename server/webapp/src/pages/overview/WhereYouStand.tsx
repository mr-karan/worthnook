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
      <div role="status" aria-label="Loading where you stand" aria-busy="true" className="grid gap-8 lg:grid-cols-3">
        {[0, 1, 2].map((key) => <Skeleton key={key} className="h-24 w-full" />)}
      </div>
    );
  }
  if (!query.data) {
    return query.isError
      ? <ErrorState title="Could not load where you stand." message={query.error.message} onRetry={() => void query.refetch()} />
      : null;
  }
  const standing = query.data;
  const months = standing.runway.months;
  const hasRunway = months !== null;
  return (
    <section className="flex flex-col gap-8" aria-labelledby="where-you-stand">
      <h2 id="where-you-stand" className="sr-only">Where you stand</h2>
      <div className="flex flex-col gap-4">
        <div className="grid gap-8 sm:grid-cols-2 lg:grid-cols-3 lg:gap-10">
          <ReadyToAssign standing={standing} wide={hasRunway} />
          {months !== null ? <Runway runway={standing.runway} months={months} /> : null}
          <NetPosition position={standing.netPosition} />
        </div>
        {hasRunway ? null : <NoRunway runway={standing.runway} />}
      </div>
      <Actions standing={standing} />
    </section>
  );
}

const STAT = "focus-ring flex min-w-0 flex-col gap-2 rounded-sm";
const STAT_FIGURE = "text-5xl leading-none font-light xl:text-6xl";

function ReadyToAssign({ standing, wide }: { standing: Standing; wide: boolean }) {
  const { cents, state } = standing.readyToAssign;
  const words = READY_WORDS[state];
  return (
    <Link to="/budget" data-slot="standing-ready" data-state={state} className={cn(STAT, "group", wide && "sm:col-span-2 lg:col-span-1")}>
      <span className="eyebrow">{words.label}</span>
      <strong className={cn(STAT_FIGURE, state === "unassigned" && "text-money-in", state === "over_assigned" && "text-money-out")}>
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

function Runway({ runway, months }: { runway: Standing["runway"]; months: number }) {
  return (
    <div data-slot="standing-runway" className={STAT}>
      <span className="eyebrow">Runway</span>
      <strong className={cn(STAT_FIGURE, "tracking-tight tabular-nums")}>
        {`${months} ${months === 1 ? "month" : "months"}`}
      </strong>
      {runway.averageMonthlySpendingCents === null ? null : (
        <small className="text-sm text-muted-foreground">
          How long bank and cash money lasts at {fmtCents(runway.averageMonthlySpendingCents)} a month, your average over the last {plural(runway.basisMonths, "month", "months")}.
        </small>
      )}
      <small className="text-sm text-muted-foreground">{ageOfMoneyWords(runway.ageOfMoneyDays)}</small>
    </div>
  );
}

/** Words never take the figure style. */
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
    <Link to="/accounts" data-slot="standing-net" className={cn(STAT, "group")}>
      <span className="eyebrow">Net position</span>
      <small className="text-sm text-muted-foreground">What you own minus what you owe.</small>
      <strong className={cn(STAT_FIGURE, position.netCents < 0 && "text-money-out")}>
        <Figure cents={position.netCents} />
      </strong>
      <small className="text-sm text-muted-foreground tabular-nums group-hover:text-foreground">
        Assets <span className="text-money-in">{fmtCents(position.assetsCents)}</span> · Debts{" "}
        <span className={cn(position.debtsCents > 0 && "text-money-out")}>{fmtCents(position.debtsCents)}</span>
      </small>
    </Link>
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

/** The leading word states the tone, so colour is never the only signal. */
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
    <div className="flex flex-col gap-3" data-slot="standing-actions">
      <h3 className="eyebrow">What needs action</h3>
      {rows.length === 0
        ? <p className="border-y py-3 text-sm text-muted-foreground">Nothing needs action now.</p>
        : <ul className="flex flex-col">{rows}</ul>}
    </div>
  );
}
