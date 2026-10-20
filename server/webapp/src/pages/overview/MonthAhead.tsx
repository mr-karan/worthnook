import { Link } from "react-router";
import { ArrowRight } from "lucide-react";

import { type MonthAhead as MonthAheadData, useMonthAhead } from "@/api/monthAhead";
import { Skeleton } from "@/components/ui/skeleton";
import { monthName } from "@/lib/dates";
import { fmtCents } from "@/lib/money";
import { cn } from "@/lib/utils";
import { formatPeriodDate } from "./periodDates";

function days(count: number): string {
  return `${count} ${count === 1 ? "day" : "days"}`;
}

function words(data: MonthAheadData): { line: string; link: string; to: string } {
  const now = monthName(data.month);
  const next = monthName(data.next.month);
  switch (data.state) {
    case "ahead":
      return { line: `${next} is funded before it starts. Money has a job through ${formatPeriodDate(data.fundedThrough ?? data.next.endDate)}.`, link: "Open Plan", to: "/budget" };
    case "current":
      return { line: `${now} is funded. ${next} needs ${fmtCents(data.next.toGoCents)} more.`, link: `Fund ${next}`, to: "/budget" };
    case "behind":
      return { line: `${now} is not funded. Fund this month first.`, link: "Open Plan", to: "/budget" };
    case "no_targets":
      return { line: "Set targets in Plan to see how far ahead you are.", link: "Open Plan", to: "/budget" };
  }
}

/** The server decides the state and the days; this component only words them. */
export function MonthAhead({ enabled }: { enabled: boolean }) {
  const query = useMonthAhead(enabled);
  if (query.isLoading) return <Skeleton role="status" aria-label="Loading month ahead" className="h-20 w-full" />;
  if (!query.data) {
    return query.isError ? <p className="text-sm text-muted-foreground">Could not load the month ahead. {query.error.message}</p> : null;
  }
  const data = query.data;
  const { line, link, to } = words(data);
  return (
    <Link to={to} data-slot="month-ahead" data-state={data.state}
      className="focus-ring group flex flex-col gap-2 rounded-sm border-y py-4 sm:flex-row sm:items-baseline sm:gap-6">
      <span className="eyebrow sm:w-32 sm:shrink-0">Month ahead</span>
      {data.state === "no_targets" ? null : (
        <strong className={cn("text-3xl leading-none font-light tabular-nums sm:shrink-0",
          data.state === "ahead" && "text-money-in", data.state === "behind" && "text-money-out")}>
          {days(data.daysAhead)}
        </strong>
      )}
      <span className="min-w-0 flex-1 text-sm">{line}</span>
      <small className="flex items-center gap-1 text-sm text-muted-foreground group-hover:text-foreground">
        {link} <ArrowRight className="size-3.5" aria-hidden="true" />
      </small>
    </Link>
  );
}
