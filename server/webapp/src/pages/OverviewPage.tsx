import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { ArrowRight, ChevronDown, Receipt } from "lucide-react";

import { useAccounts } from "@/api/accounts";
import { useBootstrap } from "@/api/ledger";
import { useBreakdown, useOverview, type OverviewResponse } from "@/api/overview";
import { Figure } from "@/components/Figure";
import { PageHeader } from "@/components/PageHeader";
import { EmptyState, ErrorState } from "@/components/states";
import { Button, buttonVariants } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Skeleton } from "@/components/ui/skeleton";
import type { Bootstrap } from "@/lib/types";
import { cn } from "@/lib/utils";
import { CategoryBreakdown } from "./overview/CategoryBreakdown";
import { activityEvidenceUrl } from "./overview/evidence";
import { NeedsAction, ReadyToAssignHero } from "./overview/NeedsAction";
import { PeriodNavigation } from "./overview/PeriodNavigation";
import { formatPeriodDate } from "./overview/periodDates";
import { SpendingComparison } from "./overview/SpendingComparison";
import { buildCategoryGroups, groupByDate, registerBlocks } from "./transactions/filters";
import { RegisterList } from "./transactions/RegisterList";
import { TransactionDetailDialog } from "./transactions/TransactionDetailDialog";

const RECENT_ROWS = 5;
const STANDING_GRID = "grid gap-4 @3xl/page:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]";

export function OverviewPage() {
  const [params] = useSearchParams();
  const asOf = params.get("asOf") ?? undefined;
  const boot = useBootstrap();
  const query = useOverview(asOf);
  const period = query.data?.period;
  const breakdown = useBreakdown(period?.month);
  const header = <PageHeader title="Overview" actions={
    <Link to="/accounts" className={cn(buttonVariants({ variant: "outline", size: "sm" }))}>Accounts</Link>
  } />;
  return <>
    {header}
    {boot.isLoading ? (
      <div role="status" aria-label="Loading where you stand" aria-busy="true" className={STANDING_GRID}>
        <Skeleton className="h-56 w-full rounded-[1.75rem]" />
        <Skeleton className="h-56 w-full rounded-[1.25rem]" />
      </div>
    ) : boot.data ? (
      <section className={STANDING_GRID} aria-labelledby="where-you-stand">
        <h2 id="where-you-stand" className="sr-only">Where you stand</h2>
        <ReadyToAssignHero cents={boot.data.budget.readyToAssign} />
        <NeedsAction data={boot.data} />
      </section>
    ) : boot.isError ? (
      <ErrorState title="Could not load where you stand." message={boot.error.message} onRetry={() => void boot.refetch()} />
    ) : null}
    <PeriodNavigation period={period} />
    {query.isError ? <ErrorState title="Could not load this period." message={query.error.message} onRetry={() => void query.refetch()} /> : null}
    {query.isLoading ? <Skeleton className="h-48 w-full" /> : query.data ? <Actuals data={query.data} /> : null}
    <div className="grid min-w-0 gap-6 @5xl/page:grid-cols-2 @5xl/page:items-start">
      {breakdown.data && period ? <CategoryBreakdown data={breakdown.data} range={period} /> : breakdown.isLoading ? <Skeleton className="h-64 w-full" /> : null}
      {boot.data ? <RecentActivity data={boot.data} /> : null}
    </div>
  </>;
}

function Actuals({ data }: { data: OverviewResponse }) {
  const { period, flows } = data;
  const range = { startDate: period.startDate, endDate: period.endDate };
  return (
    <section className="flex flex-col gap-4" aria-label="Period totals">
      <div className="grid gap-4 @3xl/page:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <section aria-label="Spending summary" className="flex flex-col gap-5 rounded-[1.25rem] bg-band-3 p-5 sm:p-6">
          <Link className="focus-ring group flex flex-col gap-2 rounded-lg" to={activityEvidenceUrl(range, "spending")}>
            <span className="eyebrow">Spending this month</span>
            <strong className="text-[2.5rem] @3xl/page:text-5xl"><Figure cents={flows.spendingCents} /></strong>
            <small className="flex items-center gap-1 text-sm text-muted-foreground group-hover:text-foreground">
              Refunds subtracted · View Activity <ArrowRight className="size-3.5" aria-hidden="true" />
            </small>
          </Link>
          <SpendingComparison data={data} />
        </section>
        <Link className="focus-ring group flex flex-col gap-2 rounded-[1.25rem] bg-band-2 p-5 transition-colors sm:p-6" to={activityEvidenceUrl(range, "income")}>
          <span className="eyebrow">Income</span>
          <strong className="text-[2.5rem] text-money-in @3xl/page:text-5xl"><Figure cents={flows.incomeCents} /></strong>
          <small className="text-sm text-muted-foreground group-hover:text-foreground">
            Through {formatPeriodDate(period.endDate)} · {data.currencyCode}
          </small>
        </Link>
      </div>
      <Collapsible data-slot="overview-explainer" className="text-sm">
        <CollapsibleTrigger render={<Button variant="ghost" size="sm" className="-ml-2 text-muted-foreground" />}>
          What counts
          <ChevronDown data-icon="inline-end" className="transition-transform group-data-panel-open/button:rotate-180" aria-hidden="true" />
        </CollapsibleTrigger>
        <CollapsibleContent className="mt-2 flex flex-col gap-1 text-muted-foreground">
          <p>Spending is what left minus refunds. A refund is never income.</p>
          <p>Transfers and card bill payments are not spending or income.</p>
          <p>Bills not yet paid are not included.</p>
        </CollapsibleContent>
      </Collapsible>
    </section>
  );
}

function RecentActivity({ data }: { data: Bootstrap }) {
  const accounts = useAccounts();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const recent = useMemo(() => data.recentTransactions.slice(0, RECENT_ROWS), [data.recentTransactions]);
  const selected = recent.find((row) => row.id === selectedId) ?? null;
  const blocks = useMemo(() => registerBlocks(groupByDate(recent)), [recent]);
  const categoryGroups = useMemo(() => buildCategoryGroups(data.categories, data.categoryGroups), [data.categories, data.categoryGroups]);
  const accountName = (id: string) => accounts.data?.find((a) => a.id === id)?.name ?? data.accounts.find((a) => a.id === id)?.name ?? "Account unavailable";
  return (
    <section className="flex min-w-0 flex-col gap-3" aria-label="Recent activity">
      {recent.length === 0 ? (
        <>
          <h2 className="font-heading text-base font-medium">Recent activity</h2>
          <EmptyState icon={Receipt} title="No transactions yet." hint="Press N or use Log expense to add the first one." />
        </>
      ) : (
        <RegisterList title="Recent activity" blocks={blocks} categoryGroups={categoryGroups}
          categoryName={(id) => data.categories.find((c) => c.id === id)?.name ?? "Uncategorised"}
          accountName={accountName} showAccount entryCount={recent.length}
          onTransactionDetails={(row) => setSelectedId(row.id)} />
      )}
      <Link to="/transactions" className={cn(buttonVariants({ variant: "outline", size: "sm" }), "self-start")}>View all activity</Link>
      {selected ? <TransactionDetailDialog transaction={selected} accounts={accounts.data ?? data.accounts} categories={data.categories}
        open onOpenChange={(open) => { if (!open) setSelectedId(null); }} onDeleted={() => setSelectedId(null)} /> : null}
    </section>
  );
}
