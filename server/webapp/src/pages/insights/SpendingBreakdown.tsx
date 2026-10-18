import { Link } from "react-router";

import type { BreakdownReport } from "@/api/insights";
import { CategoryMark } from "@/components/CategoryMark";
import { Figure } from "@/components/Figure";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { categoryColours } from "@/lib/chartTheme";
import { fmtCents } from "@/lib/money";
import { activityEvidenceUrl } from "../overview/evidence";
import { formatPeriodDate } from "../overview/periodDates";
import type { Grouping } from "./insightsFilters";
import { EYEBROW, fmtShare, ReportLayout, Stat } from "./reportParts";

interface Row {
  key: string;
  name: string;
  spendingCents: number;
  share: number | null;
  href: string | null;
}

function rows(report: BreakdownReport, grouping: Grouping): Row[] {
  const range = { startDate: report.startDate, endDate: report.endDate };
  return grouping === "groups"
    ? report.groups.map((group) => ({ key: group.groupId ?? "none", name: group.name, spendingCents: group.spendingCents, share: group.share, href: null }))
    : report.categories.map((category) => ({
      key: category.categoryId ?? "none", name: category.name, spendingCents: category.spendingCents, share: category.share,
      href: activityEvidenceUrl(range, "spending", category.categoryId),
    }));
}

function GroupingToggle({ grouping, onChange }: { grouping: Grouping; onChange: (next: Grouping) => void }) {
  return (
    <ToggleGroup aria-label="Show by" value={[grouping]} onValueChange={(next) => {
      if (next[0] === "categories" || next[0] === "groups") onChange(next[0]);
    }}>
      <ToggleGroupItem value="categories" aria-pressed={grouping === "categories"}>Categories</ToggleGroupItem>
      <ToggleGroupItem value="groups" aria-pressed={grouping === "groups"}>Groups</ToggleGroupItem>
    </ToggleGroup>
  );
}

/** A net refund has no bar; it says so instead. */
function RankedRows({ rows: ranked, grouping }: { rows: Row[]; grouping: Grouping }) {
  const largest = Math.max(0, ...ranked.map((row) => row.spendingCents));
  const colours = categoryColours(ranked.map((row) => row.key));
  return (
    <ol className="flex flex-col" aria-label={grouping === "groups" ? "Spending by group" : "Spending by category"}>
      {ranked.map((row, index) => {
        const content = (
          <div className="grid min-h-12 grid-cols-[1rem_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1.5 border-b py-2 text-sm">
            {grouping === "categories" ? <CategoryMark name={row.name} /> : <span aria-hidden="true" />}
            <span className="truncate font-medium">{row.name}</span>
            <span className="flex items-baseline gap-3 tabular-nums">
              {row.spendingCents < 0 ? <span className="text-xs font-medium text-money-in">Net refund</span> : null}
              <strong className="font-medium">{fmtCents(row.spendingCents)}</strong>
              <span className="w-14 text-right text-muted-foreground">{fmtShare(row.share)}</span>
            </span>
            {row.spendingCents > 0 && largest > 0 ? (
              <span aria-hidden="true" className="col-span-2 col-start-2 h-1 overflow-hidden rounded-full bg-muted">
                <span className="block h-full rounded-full"
                  style={{ width: `${(row.spendingCents / largest) * 100}%`, backgroundColor: colours[index] }} />
              </span>
            ) : null}
          </div>
        );
        return (
          <li key={row.key}>
            {row.href ? <Link to={row.href} className="focus-ring block rounded-sm hover:bg-muted/60">{content}</Link> : content}
          </li>
        );
      })}
    </ol>
  );
}

export function SpendingBreakdown({ report, grouping, onGrouping }: {
  report: BreakdownReport; grouping: Grouping; onGrouping: (next: Grouping) => void;
}) {
  const { stats } = report;
  const ranked = rows(report, grouping);
  const chart = (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-col gap-2">
          <p className={EYEBROW}>Total spending</p>
          <Figure cents={report.spendingCents} className="text-5xl" />
          {report.refundsCents !== 0 ? (
            <p className="text-sm text-muted-foreground">Refunds subtracted: {fmtCents(report.refundsCents)}</p>
          ) : null}
        </div>
        <GroupingToggle grouping={grouping} onChange={onGrouping} />
      </div>
      {ranked.length === 0
        ? <p className="py-4 text-sm text-muted-foreground">No spending in this range.</p>
        : <RankedRows rows={ranked} grouping={grouping} />}
    </div>
  );
  const stat = (
    <>
      <Stat label="Average monthly spending" caption={`Over ${report.monthCount} ${report.monthCount === 1 ? "month" : "months"}`}>
        {fmtCents(stats.averageMonthlyCents)}
      </Stat>
      <Stat label="Average daily spending" caption={`Over ${report.dayCount} days`}>
        {fmtCents(stats.averageDailyCents)}
      </Stat>
      <Stat label="Most frequent category"
        caption={stats.mostFrequentCategory ? `${stats.mostFrequentCategory.transactionCount} transactions` : undefined}>
        {stats.mostFrequentCategory?.name ?? "None"}
      </Stat>
      <Stat label="Largest outflow"
        caption={stats.largestOutflow ? `${fmtCents(stats.largestOutflow.amountCents)} · ${formatPeriodDate(stats.largestOutflow.date)}` : undefined}>
        {stats.largestOutflow ? stats.largestOutflow.payeeName ?? "No payee" : "None"}
      </Stat>
    </>
  );
  return <ReportLayout label="Spending Breakdown" chart={chart} stats={stat} />;
}
