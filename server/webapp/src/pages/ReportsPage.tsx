import { Link, useSearchParams } from "react-router";
import { ArrowRight, ChevronLeft, ChevronRight } from "lucide-react";

import { useBootstrap } from "@/api/ledger";
import { useReport, type MonthReview } from "@/api/reports";
import { Figure } from "@/components/Figure";
import { PageHeader } from "@/components/PageHeader";
import { ErrorState } from "@/components/states";
import { buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { isMonthKey, shiftMonth } from "@/lib/dates";
import { fmtCents, fmtCompact, moneyColumn } from "@/lib/money";
import { activityEvidenceUrl } from "./overview/evidence";
import { formatPeriodRange } from "./overview/periodDates";
import { ForecastPanel } from "./reports/ForecastPanel";
import { link, panel, Ranking } from "./reports/parts";
import { SavedReports } from "./reports/SavedReports";

const VIEWS = [["review", "Monthly review", "/reports"], ["forecast", "Forecast", "/reports?view=forecast"], ["saved", "Saved", "/reports?view=saved"]] as const;

export function ReportsPage() {
  const [params] = useSearchParams();
  const view = VIEWS.find(([key]) => key === params.get("view"))?.[0] ?? "review";
  const month = params.get("month");
  return <>
    <PageHeader title="Reports" actions={<nav className="view-strip flex" aria-label="Report">
      {VIEWS.map(([key, label, to]) => <Link key={key} to={to}
        aria-current={view === key ? "page" : undefined}
        className={buttonVariants({ size: "sm", variant: view === key ? "outline" : "ghost" })}>
        {label}
      </Link>)}
    </nav>} />
    {view === "forecast" ? <ForecastPanel />
      : view === "saved" ? <SavedReports id={params.get("id")} />
      : <Review month={isMonthKey(month) ? month : undefined} />}
  </>;
}

function Review({ month }: { month?: string }) {
  const boot = useBootstrap();
  const query = useReport("review", month ? { month } : {});
  const age = useReport("age-of-money").data?.days;
  const r = query.data;
  if (query.isLoadingError) return <ErrorState title="Could not load the review." message={query.error.message} onRetry={() => void query.refetch()} />;
  if (!r) return <Skeleton className="h-64" />;
  const next = shiftMonth(r.month, 1);
  const investing = boot.data?.categoryGroups.some(g => g.isInvesting);
  const more = (cents: number) => fmtCents(Math.abs(cents)) + (cents < 0 ? " less" : " more");
  const goalAmount = moneyColumn(r.goalAssignments.map(goal => goal.assignedCents));
  return <>
    <div className="flex flex-wrap items-center justify-between gap-1">
      <h2 className="sheet-title">{formatPeriodRange(r.startDate, r.endDate)}</h2>
      <nav className="flex items-center gap-2" aria-label="Review month">
        <Link className={buttonVariants({ variant: "ghost", size: "icon-sm" })} aria-label="Previous month" to={"/reports?month=" + shiftMonth(r.month, -1)}><ChevronLeft /></Link>
        {r.month !== boot.data?.month && <Link className={buttonVariants({ variant: "ghost", size: "sm" })} to="/reports">This month</Link>}
        {boot.data && next <= boot.data.month && <Link className={buttonVariants({ variant: "ghost", size: "icon-sm" })} aria-label="Next month" to={"/reports?month=" + next}><ChevronRight /></Link>}
      </nav>
    </div>
    <section className={"lead grid gap-4 p-5 @2xl/page:p-6 " + (investing
      ? "grid-cols-2 @3xl/page:grid-cols-4"
      : "@2xl/page:grid-cols-[minmax(0,1.2fr)_repeat(2,minmax(0,1fr))]")}>
      {([["net", "Income less spending", r.netCents],
        ...(investing ? [["investing", "Invested", r.investingCents] as const] : []),
        ["income", "Income", r.incomeCents],
        ["spending", "Net spending", r.spendingCents]] as const).map(([key, label, cents]) => <Link key={key} to={activityEvidenceUrl(r, key === "net" ? undefined : key)}
        className="focus-ring @container grid min-w-0 grid-cols-[minmax(0,1fr)] content-between gap-1 rounded-lg hover:underline active:opacity-75">
        <span className="eyebrow text-panel-muted">{label}</span>
        <strong className={key === "net" && !investing ? "text-figure-lead" : "text-figure-small"}><Figure cents={cents} /></strong>
      </Link>)}
    </section>
    <div className="grid gap-4 @3xl/page:grid-cols-2">
      <section className={panel}>
        <h2 className="sheet-title">Biggest changes</h2>
        {r.previous && r.changes?.largest.length ? <>
          <p className="text-sm text-muted-foreground">{r.changes.totalCents ? `${more(r.changes.totalCents)} in all than ` : "The same in all as "}<Link className={link} to={activityEvidenceUrl(r.previous, "spending")}>{formatPeriodRange(r.previous.startDate, r.previous.endDate)}</Link></p>
          {r.changes.largest.map(c => <div key={c.categoryId ?? ""} className="flex flex-wrap items-baseline justify-between gap-x-2">
            <Link className={link + " wrap-anywhere"} to={activityEvidenceUrl(r, "spending", c.categoryId)}>{c.name}</Link>
            <Link className="focus-ring inline-flex items-center rounded-sm text-sm tabular-nums hover:underline active:opacity-75" to={activityEvidenceUrl(c.deltaCents < 0 ? r.previous! : r, "spending", c.categoryId)}>
              {more(c.deltaCents)}
            </Link>
          </div>)}
          {r.changes.otherCount > 0 && <p className="flex flex-wrap items-baseline justify-between gap-x-2 text-sm text-muted-foreground">
            <span>{r.changes.otherCount === 1 ? "1 other category" : `${r.changes.otherCount} other categories`}</span>
            <span className="tabular-nums">{r.changes.otherCents ? more(r.changes.otherCents) : "No change in all"}</span>
          </p>}
        </> : <p className="text-sm text-muted-foreground">{r.previous ? "Spending by category held steady." : "No spending recorded in the comparison period."}</p>}
        {!!r.refundsCents && <Link className={link + " text-sm"} to={activityEvidenceUrl(r, "refunds")}>{fmtCents(r.refundsCents)} in refunds reduced spending</Link>}
        {!!r.goalAssignments?.length && <div className="grid gap-2 border-bs pbs-3 text-sm">
          <h3 className="eyebrow text-muted-foreground">Assigned to current goals</h3>
          {r.goalAssignments.map(goal => <Link key={goal.categoryId} className="focus-ring flex flex-wrap items-center justify-between gap-1 rounded-sm hover:underline active:opacity-75"
            to={"/budget?month=" + r.month + "&category=" + encodeURIComponent(goal.categoryId)}>
            <span className="wrap-anywhere">{goal.name}</span><strong className="wrap-anywhere tabular-nums">{goalAmount(goal.assignedCents)}</strong>
          </Link>)}
        </div>}
        <div className="flex flex-wrap gap-3 border-bs pbs-3 text-sm">
          <Link className={link + " inline-flex items-center gap-1"} to={"/budget?month=" + next}>Plan next month <ArrowRight className="size-4" /></Link>
        </div>
      </section>
      <Trends review={r} />
      <Ranking title="Categories" rows={r.categories.filter(c => c.spendingCents).map(c => ({
        name: c.name, cents: c.spendingCents, to: activityEvidenceUrl(r, "spending", c.categoryId),
      }))} />
      <Ranking title="Merchants" rows={r.payees.map(p => ({
        name: p.payeeName || "No merchant", cents: p.spendingCents,
        to: p.payeeName ? activityEvidenceUrl(r, "spending") + "&payee=" + encodeURIComponent(p.payeeName) : null,
      }))} />
      {typeof age === "number" && r.month === boot.data?.month && <section className={panel}>
        <h2 className="sheet-title">Age of money</h2>
        <p className="font-semibold tabular-nums">{age === 1 ? "1 day" : `${age} days`}</p>
        <p className="text-sm text-muted-foreground">Average days between receiving money and spending it.</p>
      </section>}
    </div>
  </>;
}

function Trends({ review }: { review: MonthReview }) {
  const max = Math.max(1, ...review.history.flatMap(r => [Math.abs(r.spendingCents), Math.abs(r.incomeCents)]));
  return <section className={panel}>
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h2 className="sheet-title">Six months</h2>
      <p className="flex gap-3 text-xs"><span className="text-money-in">● Income</span><span>● Spending</span></p>
    </div>
    <div className="grid gap-2">
      {review.history.map(row => <div key={row.month} className="grid grid-cols-[3rem_minmax(0,1fr)] items-center gap-1 text-xs">
        <Link className={link} to={"/reports?month=" + row.month}>{new Date(row.startDate + "T00:00:00Z").toLocaleDateString("en", { month: "short", timeZone: "UTC" })}</Link>
        <div className="grid">
          {(["income", "spending"] as const).map(metric => {
            const amount = metric === "income" ? row.incomeCents : row.spendingCents;
            const label = row.month + " " + metric + " " + fmtCents(amount);
            return <Link key={metric} aria-label={label} title={label} to={activityEvidenceUrl(row, metric)}
              className="focus-ring grid grid-cols-[minmax(0,1fr)_5rem] items-center gap-2 rounded-sm text-end tabular-nums hover:bg-muted active:opacity-75">
              <span className="h-2 rounded-e-sm" style={{ inlineSize: Math.abs(amount) / max * 100 + "%", background: metric === "income" ? "var(--money-in)" : "var(--foreground)" }} />
              {fmtCompact(amount)}
            </Link>;
          })}
        </div>
      </div>)}
    </div>
  </section>;
}
