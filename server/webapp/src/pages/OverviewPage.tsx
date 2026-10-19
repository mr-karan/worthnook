import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { ArrowRight, ChevronDown, Receipt } from "lucide-react";

import { useAccounts } from "@/api/accounts";
import { useCategories, useCategoryGroups } from "@/api/categories";
import { useOverview, type OverviewResponse } from "@/api/overview";
import { useStanding } from "@/api/standing";
import { useTags } from "@/api/tags";
import { PageHeader } from "@/components/PageHeader";
import { EmptyState, ErrorState } from "@/components/states";
import { Skeleton } from "@/components/ui/skeleton";
import { Button, buttonVariants } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Figure } from "@/components/Figure";
import { cn } from "@/lib/utils";
import { useSignedIn } from "@/hooks/useSession";
import { fmtCents } from "@/lib/money";
import { buildCategoryGroups, groupByDate, registerBlocks } from "./transactions/filters";
import { RegisterList } from "./transactions/RegisterList";
import { TransactionDetailDialog } from "./transactions/TransactionDetailDialog";
import { CategoryBreakdown } from "./overview/CategoryBreakdown";
import { FirstRun, showFirstRun, useFirstRunDismissal } from "./overview/FirstRun";
import { activityEvidenceUrl, type ActivityMetric } from "./overview/evidence";
import { PeriodNavigation } from "./overview/PeriodNavigation";
import { formatPeriodDate } from "./overview/periodDates";
import { SpendingComparison } from "./overview/SpendingComparison";
import { SpendingPace } from "./overview/SpendingPace";
import { WhereYouStand } from "./overview/WhereYouStand";

export function OverviewPage() {
  const connected = useSignedIn();
  const [params] = useSearchParams();
  const asOf = params.get("asOf") ?? undefined;
  const query = useOverview(asOf, connected);
  const standing = useStanding(connected);
  const [dismissed, dismiss] = useFirstRunDismissal();
  const period = query.data?.period;
  const today = asOf === undefined;
  const setup = standing.data?.setup;
  const firstRun = today && setup !== undefined && showFirstRun(setup, dismissed);
  const thin = setup !== undefined && !setup.hasTransaction;
  const header = <PageHeader title="Overview" workflow="overview" actions={
    <Link to="/accounts" className={cn(buttonVariants({ variant: "outline", size: "sm" }))}>Accounts</Link>
  } />;
  // Until the server answers, today's page does not know if this is a first run.
  if (today && standing.isLoading) {
    return <>{header}<Skeleton role="status" aria-label="Loading overview" className="h-48 w-full" /></>;
  }
  if (firstRun && !setup.hasAccount) return <>{header}<FirstRun setup={setup} onDismiss={dismiss} /></>;
  return <>
    {header}
    {firstRun ? <FirstRun setup={setup} onDismiss={dismiss} /> : null}
    {today || period?.isCurrent ? <WhereYouStand enabled={connected} /> : null}
    {/* With no transaction anywhere, period figures would be zeros dressed as answers. */}
    {thin ? null : <>
      <PeriodNavigation period={period} />
      {query.isError ? <ErrorState title="Could not load this period." message={query.error.message} onRetry={() => void query.refetch()} /> : null}
      {/* An unknown period is never drawn as zero. */}
      {query.isLoading ? <Skeleton className="h-48 w-full" /> : query.data ? <>
        {query.isError ? <p role="status" className="text-sm text-muted-foreground">Showing the last loaded figures, to {formatPeriodDate(query.data.period.endDate)}.</p> : null}
        <Actuals data={query.data} />
        <SpendingPace asOf={asOf} />
      </> : null}
      <div className="flex min-w-0 flex-col gap-6">
        {query.data ? <CategoryBreakdown data={query.data} /> : null}
        {query.data ? <RecentActivity data={query.data} /> : null}
      </div>
    </>}
  </>;
}

/** Spending and income keep fixed positions; other flows show only when present.
 * Warnings that change what a figure means stay outside the disclosure. */
function Actuals({ data }: { data: OverviewResponse }) {
  const { period, flows } = data;
  const range = { startDate: period.startDate, endDate: period.endDate };
  const flow = (label: string, metric: ActivityMetric, cents: number) => (
    <Link
      className="focus-ring flex min-h-11 items-baseline justify-between gap-3 border-b py-2.5 text-sm hover:text-foreground"
      key={metric}
      to={activityEvidenceUrl(range, metric)}
    >
      <span className="text-muted-foreground">{label}</span>
      <strong className="font-medium tabular-nums">{fmtCents(cents)}</strong>
    </Link>
  );
  const secondary = [
    flows.refundsCents !== 0 ? flow("Gross spending", "gross", flows.grossCents) : null,
    flows.refundsCents !== 0 ? flow("Refunds", "refunds", flows.refundsCents) : null,
    flows.transfersCents !== 0 ? flow("Transfers", "transfers", flows.transfersCents) : null,
    flows.repaymentsCents !== 0 ? flow("Debt repayments", "repayments", flows.repaymentsCents) : null,
  ].filter(Boolean);
  return (
    <section className="flex flex-col gap-6 border-t pt-6" aria-label="Period totals">
      <div className="grid gap-8 lg:grid-cols-3 lg:gap-10">
        <section aria-label="Spending summary" className="flex flex-col gap-5 lg:col-span-2">
          <Link className="focus-ring group flex flex-col gap-2 rounded-sm" to={activityEvidenceUrl(range, "spending")}>
            <span className="eyebrow">
              Spending this month
            </span>
            <strong className="text-5xl leading-none font-light">
              <Figure cents={flows.spendingCents} />
            </strong>
            <small className="flex items-center gap-1 text-sm text-muted-foreground group-hover:text-foreground">
              Refunds subtracted · View Activity <ArrowRight className="size-3.5" aria-hidden="true" />
            </small>
          </Link>
          <SpendingComparison data={data} />
        </section>
        <Link
          className="focus-ring group flex flex-col gap-2 self-start rounded-sm"
          to={activityEvidenceUrl(range, "income")}
        >
          <span className="eyebrow">Income</span>
          <strong className="text-4xl leading-none font-light text-money-in">
            <Figure cents={flows.incomeCents} />
          </strong>
          <small className="text-sm text-muted-foreground group-hover:text-foreground">
            Through {formatPeriodDate(period.endDate)} · {data.currencyCode}
          </small>
        </Link>
      </div>
      {secondary.length > 0 ? (
        <div className="grid gap-x-10 sm:grid-cols-2 lg:grid-cols-3">{secondary}</div>
      ) : null}
      {flows.unclassifiedInflowCents > 0 ? (
        <p data-slot="overview-note" className="text-sm text-warning">
          Income includes {fmtCents(flows.unclassifiedInflowCents)} that is not classified yet.
        </p>
      ) : null}
      <Collapsible data-slot="overview-explainer" className="text-sm">
        <CollapsibleTrigger render={<Button variant="ghost" size="sm" className="-ml-2 text-muted-foreground" />}>
          What counts
          <ChevronDown data-icon="inline-end" className="transition-transform group-data-panel-open/button:rotate-180" aria-hidden="true" />
        </CollapsibleTrigger>
        <CollapsibleContent className="mt-2 flex flex-col gap-1 text-muted-foreground">
          <p>Transfers and card bill payments are not spending or income.</p>
          <p>Scheduled payments are not included.</p>
          <p>Reconciliation adjustments are not counted. They correct an account balance to match the bank.</p>
        </CollapsibleContent>
      </Collapsible>
    </section>
  );
}

function RecentActivity({ data }: { data: OverviewResponse }) {
  const accounts = useAccounts();
  const categories = useCategories();
  const groups = useCategoryGroups();
  const tags = useTags();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = data.recentActivity.find((row) => row.id === selectedId) ?? null;
  const blocks = useMemo(() => registerBlocks(groupByDate(data.recentActivity)), [data.recentActivity]);
  const categoryGroups = useMemo(
    () => buildCategoryGroups(categories.data ?? [], groups.data ?? []),
    [categories.data, groups.data],
  );
  return (
    <section className="flex flex-col gap-3" aria-label="Recent activity">
      {data.recentActivity.length === 0 ? (
        <>
          <h2 className="font-heading text-base font-medium">Recent activity</h2>
          <EmptyState
            icon={Receipt}
            title="No transactions in this period."
            hint="Press N or use Log expense to add the first one."
          />
        </>
      ) : (
        <RegisterList
          title="Recent activity"
          blocks={blocks} categoryGroups={categoryGroups}
          categoryName={(id) => categories.data?.find((c) => c.id === id)?.name ?? "Uncategorised"}
          accountName={(id) => accounts.data?.find((a) => a.id === id)?.name ?? "Account unavailable"}
          accountCurrency={(id) => accounts.data?.find((a) => a.id === id)?.currencyCode ?? null}
          showAccount entryCount={data.recentActivity.length}
          onTransactionDetails={(row) => setSelectedId(row.id)} />
      )}
      <Link
        to={activityEvidenceUrl(data.period)}
        className={cn(buttonVariants({ variant: "outline", size: "sm" }), "self-start")}
      >
        View all activity
      </Link>
      {selected ? <TransactionDetailDialog transaction={selected} accounts={accounts.data ?? []} categories={categories.data ?? []}
        tags={tags.data ?? []} open onOpenChange={(open) => { if (!open) setSelectedId(null); }} onDeleted={() => setSelectedId(null)} /> : null}
    </section>
  );
}
