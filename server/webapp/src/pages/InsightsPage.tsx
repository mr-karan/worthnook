import { useSearchParams } from "react-router";

import { useAccounts } from "@/api/accounts";
import { useCategories, useCategoryGroups } from "@/api/categories";
import { useHouseholdMonth } from "@/api/month";
import {
  useAgeOfMoneyReport, useBreakdownReport, useIncomeExpenseReport, useNetWorthReport, useTrendsReport, type InsightsQuery,
} from "@/api/insights";
import { PageHeader } from "@/components/PageHeader";
import { ErrorState } from "@/components/states";
import { Skeleton } from "@/components/ui/skeleton";
import { useSignedIn } from "@/hooks/useSession";
import { AgeOfMoney } from "./insights/AgeOfMoney";
import { IncomeExpense } from "./insights/IncomeExpense";
import { NetWorth } from "./insights/NetWorth";
import { InsightsFilterBar, ReportTabs, type ChoiceGroup } from "./insights/InsightsFilterBar";
import { readState, resolveMonths, writeState, type InsightsState } from "./insights/insightsFilters";
import { ReportQuery } from "./insights/reportParts";
import { SpendingBreakdown } from "./insights/SpendingBreakdown";
import { SpendingTrends } from "./insights/SpendingTrends";

export function InsightsPage() {
  const connected = useSignedIn();
  const [params, setParams] = useSearchParams();
  const state = readState(params);
  const month = useHouseholdMonth(undefined, connected);
  const categories = useCategories(connected);
  const groups = useCategoryGroups(connected);
  const accounts = useAccounts(connected);
  const currentMonth = month.data?.currentMonth;
  const query: InsightsQuery = {
    ...(currentMonth ? resolveMonths(state, currentMonth) : { endMonth: "" }),
    categoryIds: state.categoryIds,
    accountIds: state.accountIds,
  };
  const ready = connected && currentMonth !== undefined;
  const breakdown = useBreakdownReport(query, ready && state.report === "breakdown");
  const trends = useTrendsReport(query, ready && state.report === "trends");
  const netWorth = useNetWorthReport(query, ready && state.report === "net-worth");
  const incomeExpense = useIncomeExpenseReport(query, ready && state.report === "income-expense");
  const ageOfMoney = useAgeOfMoneyReport(query, ready && state.report === "age-of-money");
  const shown = {
    "breakdown": breakdown.data, "trends": trends.data, "net-worth": netWorth.data,
    "income-expense": incomeExpense.data, "age-of-money": ageOfMoney.data,
  }[state.report];
  const onChange = (next: InsightsState) => setParams(writeState(params, next));
  const onGrouping = (grouping: InsightsState["grouping"]) => onChange({ ...state, grouping });

  const categoryChoices: ChoiceGroup[] = [...(groups.data ?? [])].sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name))
    .map((group) => ({
      label: group.name,
      choices: (categories.data ?? []).filter((category) => category.groupId === group.id)
        .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name))
        .map((category) => ({ id: category.id, label: category.name })),
    })).filter((group) => group.choices.length > 0);
  const accountChoices: ChoiceGroup[] = [{
    label: "",
    choices: (accounts.data ?? []).filter((account) => !account.archived)
      .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name))
      .map((account) => ({ id: account.id, label: account.name })),
  }];

  return <>
    <PageHeader title="Overview" workflow="overview" />
    <div className="flex min-w-0 flex-col gap-4">
      <ReportTabs state={state} params={params} />
      {month.isError ? (
        <ErrorState title="Could not load the household month." message={month.error.message} onRetry={() => void month.refetch()} />
      ) : currentMonth === undefined ? (
        <Skeleton className="h-8 w-full max-w-xl" />
      ) : (
        <InsightsFilterBar state={state} currentMonth={currentMonth} shown={shown} categories={categoryChoices}
          accounts={accountChoices} onChange={onChange} />
      )}
    </div>
    {currentMonth === undefined ? null : state.report === "breakdown" ? (
      <ReportQuery query={breakdown} title="Spending Breakdown">
        {(report) => <SpendingBreakdown report={report} grouping={state.grouping} onGrouping={onGrouping} />}
      </ReportQuery>
    ) : state.report === "trends" ? (
      <ReportQuery query={trends} title="Spending Trends">
        {(report) => <SpendingTrends report={report} grouping={state.grouping} onGrouping={onGrouping} />}
      </ReportQuery>
    ) : state.report === "net-worth" ? (
      <ReportQuery query={netWorth} title="Net Worth">{(report) => <NetWorth report={report} />}</ReportQuery>
    ) : state.report === "income-expense" ? (
      <ReportQuery query={incomeExpense} title="Income v Expense">{(report) => <IncomeExpense report={report} />}</ReportQuery>
    ) : (
      <ReportQuery query={ageOfMoney} title="Age of Money">{(report) => <AgeOfMoney report={report} />}</ReportQuery>
    )}
  </>;
}
