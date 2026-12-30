import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { ArrowRight, Calculator, ChevronDown, Receipt } from "lucide-react";

import { useAuthStatus } from "@/api/auth";
import { CopyButton } from "@/components/RecoveryCodes";
import { useShellActions } from "@/components/shell/shellActions";
import { useAccounts } from "@/api/accounts";
import { namedCategories, useBootstrap } from "@/api/ledger";
import { useOverview, type OverviewResponse } from "@/api/overview";
import { Figure } from "@/components/Figure";
import { PageHeader } from "@/components/PageHeader";
import { EmptyState, ErrorState } from "@/components/states";
import { Button, buttonVariants } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Skeleton } from "@/components/ui/skeleton";
import type { Bootstrap, Transaction } from "@/lib/types";
import { cn } from "cn";
import { CategoryBreakdown } from "./overview/CategoryBreakdown";
import { activityEvidenceUrl } from "./overview/evidence";
import { Standing } from "./overview/NeedsAction";
import { loadingPeriod } from "./overview/periodDates";
import { PeriodNavigation } from "./overview/PeriodNavigation";
import { SpendingComparison } from "./overview/SpendingComparison";
import { buildCategoryGroups, groupByDate, registerBlocks } from "./transactions/filters";
import { RegisterList } from "./transactions/RegisterList";
import { TransactionDetailDialog } from "./transactions/TransactionDetailDialog";

const STANDING_GRID = "grid gap-4 @3xl/page:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]";

export function OverviewPage() {
  const [params] = useSearchParams();
  const asOf = params.get("asOf") ?? undefined;
  const boot = useBootstrap();
  const query = useOverview(asOf);
  const period = query.data?.period;
  if (boot.data?.accounts.length === 0 && !asOf) return <FirstAccount />;
  return <>
    <PageHeader title="Overview" actions={boot.data?.budget.groups.some(g => g.categories.some(c => !c.isCreditCardPayment))
      ? <Link to="/budget?preview=purchase" className={buttonVariants({ variant: "outline", size: "sm" })}><Calculator aria-hidden="true" /> What if?</Link> : null} />
    {boot.isError && !boot.data ? (
      <ErrorState title="Could not load where you stand." message={boot.error.message} onRetry={() => void boot.refetch()} />
    ) : (
      <section className={STANDING_GRID} aria-labelledby="where-you-stand" aria-busy={boot.isLoading}>
        <h2 id="where-you-stand" className="sr-only">Where you stand</h2>
        <Standing data={boot.data} />
      </section>
    )}
    <div className="flex flex-wrap items-center justify-between gap-2">
      <PeriodNavigation period={period ?? loadingPeriod(asOf, boot.data?.settings.salaryDay)} />
      {period && <Link className="focus-ring inline-flex items-center gap-1 rounded-sm text-sm font-semibold text-primary hover:underline active:opacity-75"
        to={"/reports?month=" + period.month}>Monthly review <ArrowRight className="size-4" aria-hidden="true" /></Link>}
    </div>
    {query.isLoadingError ? <ErrorState title="Could not load this period." message={query.error.message} onRetry={() => void query.refetch()} /> : null}
    {query.isLoading ? <Skeleton className="h-48 w-full" /> : query.data ? <Actuals data={query.data} investing={!!boot.data?.categoryGroups.some(g => g.isInvesting)} /> : null}
    <div className="grid min-w-0 gap-4 @3xl/page:grid-cols-2 @3xl/page:items-start">
      {query.data && <CategoryBreakdown data={query.data} />}
      {boot.data && query.data && <RecentActivity data={boot.data} overview={query.data} />}
    </div>
  </>;
}

function FirstAccount() {
  const { openAddAccount } = useShellActions();
  const { data } = useAuthStatus();
  const owner = data?.user?.role === "owner" && data.authenticated !== false;
  const canImport = owner && !data?.demo;
  const prompt = `Set up my budget with me on ${window.location.origin}/api/v1/mcp. Read the bootstrap_household skill and follow it.`;
  return <>
    <PageHeader title="Set up your budget" />
    <section className="flex max-w-3xl flex-col gap-4">
        <EmptyState title="Add your first account" hint="Start with the balance in your bank account or the cash you have on hand. Worthnook never connects to your bank or moves money."
          action={{ label: "Add account", onClick: openAddAccount }} />
        <div className="rounded-xl border bg-card p-4 text-sm">
          <h2 className="font-medium">After that</h2>
          <ul className="list-disc ps-5 text-muted-foreground">
            <li>Log a purchase or money that came in.</li>
            {owner && <li>If you share money with someone, <Link to="/settings#household" className="focus-ring inline-flex items-center underline">invite your household</Link>.</li>}
          </ul>
        </div>
        {canImport && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card p-4">
            <div className="min-w-0">
              <p className="font-medium">Moving from another app?</p>
              <p className="text-sm text-muted-foreground">Import a budget from Actual, or a CSV from your bank or another app.</p>
            </div>
            <Link to="/import" className={buttonVariants({ variant: "outline", size: "sm" })}>
              Import
            </Link>
          </div>
        )}
      {owner && <details className="rounded-xl border bg-card p-4 text-sm">
        <summary className="focus-ring cursor-pointer rounded-sm font-medium">Set up with an AI agent instead</summary>
        <div className="flex min-w-0 flex-col items-start gap-4 pbs-4">
        <p className="text-muted-foreground">If you use Claude Code, Codex or another agent, connect it with full access in <Link to="/settings#agents" className="focus-ring inline-flex items-center font-semibold underline">Settings → Agents</Link>, then send it this prompt.</p>
        <blockquote className="rounded-xl bg-muted p-4 text-foreground wrap-anywhere">{prompt}</blockquote>
        <CopyButton value={prompt} label="Copy prompt" />
        </div>
      </details>}
    </section>
  </>;
}

function Actuals({ data, investing }: { data: OverviewResponse; investing: boolean }) {
  const { period, flows } = data;
  const range = { startDate: period.startDate, endDate: period.endDate };
  return (
    <section className="flex flex-col gap-1 surface p-4" aria-label="Period totals">
      <div className="grid gap-4 @3xl/page:grid-cols-3 @3xl/page:divide-x @3xl/page:[&>*+*]:ps-2">
        <section aria-label="Spending summary" className="flex flex-col">
          <Link className="focus-ring group flex flex-col gap-1 rounded-lg" to={activityEvidenceUrl(range, "spending")}>
            <span className="eyebrow inline-flex items-center gap-1">Net spending <ArrowRight className="size-3.5" aria-hidden /></span>
            <strong className="text-figure"><Figure cents={flows.spendingCents} /></strong>
          </Link>
          <Collapsible data-slot="overview-explainer" className="text-sm">
            <CollapsibleTrigger render={<Button variant="quiet" size="sm" className="-ms-3.5" />}>
              How spending is calculated
              <ChevronDown data-icon="inline-end" className="transition-transform group-data-panel-open/button:rotate-180" aria-hidden="true" />
            </CollapsibleTrigger>
            <CollapsibleContent className="mt-2 flex flex-col gap-1 text-muted-foreground">
              <p>Spending is purchases minus refunds. Refunds never count as income.</p>
              <p>We exclude transfers, card payments and unpaid bills.</p>
            </CollapsibleContent>
          </Collapsible>
        </section>
        <Link className="focus-ring group flex flex-col gap-1" to={activityEvidenceUrl(range, "income")}>
          <span className="eyebrow inline-flex items-center gap-1">Income <ArrowRight className="size-3.5" aria-hidden /></span>
          <strong className="text-figure text-money-in"><Figure cents={flows.incomeCents} /></strong>
        </Link>
        <SpendingComparison data={data} />
      </div>
      {investing && <div className="mt-2 grid grid-cols-2 gap-4 border-bs pt-4 @3xl/page:grid-cols-3">
        <div className="grid content-end gap-1">
          <span className="eyebrow">Income less spending</span>
          <strong className="text-xl"><Figure cents={flows.incomeCents - flows.spendingCents} /></strong>
        </div>
        <Link className="focus-ring grid content-end gap-1 rounded-lg hover:underline @3xl/page:ps-2" to={activityEvidenceUrl(range, "investing")}>
          <span className="eyebrow inline-flex items-center gap-1">Invested <ArrowRight className="size-3.5" aria-hidden /></span>
          <strong className="text-xl"><Figure cents={flows.investingCents} /></strong>
        </Link>
      </div>}
    </section>
  );
}

function RecentActivity({ data, overview }: { data: Bootstrap; overview: OverviewResponse }) {
  const recent = overview.recentActivity;
  const isArchived = (id: string) => !data.accounts.some((account) => account.id === id);
  const accounts = useAccounts(recent.some((row) => isArchived(row.accountId) || !!row.transferAccountId && isArchived(row.transferAccountId)));
  const [selected, setSelected] = useState<Transaction | null>(null);
  const blocks = useMemo(() => registerBlocks(groupByDate(recent)), [recent]);
  const categoryGroups = useMemo(() => buildCategoryGroups(data.categories, data.categoryGroups), [data.categories, data.categoryGroups]);
  const names = namedCategories(data);
  const accountName = (id: string) => data.accounts.find((a) => a.id === id)?.name ?? accounts.data?.find((a) => a.id === id)?.name ?? "Account unavailable";
  return (
    <section className="flex min-w-0 flex-col gap-3" aria-label="Recent activity">
      {recent.length === 0 ? (
        <>
          <h2 className="font-heading text-base font-medium">Recent activity</h2>
          <EmptyState icon={Receipt} title="No transactions in this period." />
        </>
      ) : (
        <RegisterList compact title="Recent activity" blocks={blocks} categoryGroups={categoryGroups}
          categoryName={(id) => names.find((c) => c.id === id)?.name ?? "Uncategorised"}
          accountName={accountName} showAccount
          onTransactionDetails={setSelected} />
      )}
      <Link to={activityEvidenceUrl(overview.period)} className={cn(buttonVariants({ variant: "outline", size: "sm" }), "self-start")}>View all activity</Link>
      {selected ? <TransactionDetailDialog transaction={selected} accounts={accounts.data ?? data.accounts} categories={names}
        open onOpenChange={(open) => { if (!open) setSelected(null); }} onDeleted={() => setSelected(null)} /> : null}
    </section>
  );
}
