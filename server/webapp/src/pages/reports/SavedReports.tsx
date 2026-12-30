import { cn } from "cn";
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, FileChartColumn, Plus } from "lucide-react";

import { useAccounts } from "@/api/accounts";
import { useMembers } from "@/api/household";
import { namedCategories, useBootstrap } from "@/api/ledger";
import { type GoneFilter, type SavedReport, savedReportsQuery, useDeleteReport, useSavedReport } from "@/api/savedReports";
import { Figure } from "@/components/Figure";
import { EmptyState, ErrorState } from "@/components/states";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast";
import { roundedColumn } from "@/lib/money";
import { formatPeriodDate, formatPeriodRange } from "@/pages/overview/periodDates";
import { link, panel, Ranking } from "./parts";
import { ReportDialog } from "./ReportDialog";
import { describeFilters, describePeriod, reportActivityUrl } from "./reportFilters";
import { SpendingColumns, transactions } from "./SpendingColumns";

const LIST = "/reports?view=saved";
const NEW = "/transactions?range=all";

/** Names for the IDs in a report's filters, with the ones the ledger no longer has. */
function useFilterNames() {
  const boot = useBootstrap();
  const accounts = useAccounts();
  const { personName } = useMembers();
  if (!boot.data) return null;
  const accountNames = new Map((accounts.data ?? boot.data.accounts).map((a) => [a.id, a.name]));
  const categoryNames = new Map(namedCategories(boot.data).map((c) => [c.id, c.name]));
  return ({ report, gone }: { report: SavedReport; gone: GoneFilter[] }, most?: number) => {
    const goneName = (value: string) => { const name = gone.find((row) => row.value === value)?.name; return name ? `${name} (deleted)` : "deleted"; };
    return describeFilters(report.filters, (value) => accountNames.get(value) ?? goneName(value), (value) => categoryNames.get(value) ?? goneName(value),
      personName, most);
  };
}

/** Its part of all spending before net refunds. Never a flat 0% or 100% for a part that is not. */
function share(cents: number, total: number): string | null {
  if (cents < 0) return "Net refund";
  if (total <= 0) return null;
  const percent = cents / total * 100, rounded = Math.round(percent);
  if (percent > 0 && rounded === 0) return "<1%";
  if (percent < 100 && rounded === 100) return ">99%";
  return `${rounded}%`;
}

export function SavedReports({ id }: { id: string | null }) {
  return id ? <Report key={id} id={id} /> : <List />;
}

function List() {
  const navigate = useNavigate();
  const query = useQuery(savedReportsQuery);
  const words = useFilterNames();
  if (query.isLoadingError) return <ErrorState title="Could not load your reports." message={query.error.message} onRetry={() => void query.refetch()} />;
  if (!query.data) return <Skeleton className="h-64" />;
  const { reports } = query.data;
  const amount = roundedColumn(reports.map((report) => report.spendingCents ?? 0));
  if (!reports.length) return <EmptyState icon={FileChartColumn} title="No saved reports yet."
    hint="Filter Activity to a trip or a project, for example by tag, then choose Save as report." action={{ label: "Open Activity", onClick: () => void navigate(NEW) }} />;
  return <section className={panel}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="sheet-title">Saved reports</h2>
      <Link to={NEW} className={buttonVariants({ variant: "outline", size: "sm" })}><Plus data-icon="inline-start" aria-hidden />New report</Link>
    </div>
    <ul className="grid divide-y">
      {reports.map((report) => <li key={report.id}>
        <Link to={`${LIST}&id=${encodeURIComponent(report.id)}`} className="focus-ring flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 rounded-sm py-3 hover:underline active:opacity-75">
          <span className="min-w-0"><span className="font-semibold wrap-anywhere">{report.name}</span>
            <span className="block text-sm text-muted-foreground wrap-anywhere">{words?.({ report, gone: report.gone }, 3).join(" · ") || "All spending"}</span>
            <span className="block text-sm text-muted-foreground">{describePeriod(report.filters)}{report.endDate ? ` · last on ${formatPeriodDate(report.endDate)}` : null}</span></span>
          <span className="text-end">{report.spendingCents === null ? <span className="text-sm text-warning">A filter is gone</span> : <>
            <strong className="tabular-nums">{amount(report.spendingCents)}</strong>
            <span className="block text-sm text-muted-foreground">{transactions(report.count!)}</span></>}</span>
        </Link>
      </li>)}
    </ul>
  </section>;
}

function goneSentence({ filter, name }: GoneFilter): string {
  if (filter === "tag" || filter === "excludeTag") return `No transaction has the tag ${name} any more.`;
  if (filter === "filterPayee") return `No transaction has the payee ${name} any more.`;
  if (filter === "createdBy") return "Somebody in this filter has left the household and has no entries.";
  const kind = filter === "accountId" ? "account" : "category";
  return name ? `The ${kind} ${name} was deleted.` : `One ${kind} was deleted.`;
}

function Report({ id }: { id: string }) {
  const navigate = useNavigate();
  const words = useFilterNames();
  const query = useSavedReport(id);
  const remove = useDeleteReport();
  const [renaming, setRenaming] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const back = <Link to={LIST} className={link + " gap-1 text-sm"}><ArrowLeft className="size-4" aria-hidden />Saved reports</Link>;
  if (query.isError && !query.data) return <>{back}<ErrorState title="Could not load this report." message={query.error.message} onRetry={() => void query.refetch()} /></>;
  if (!query.data || !words) return <Skeleton className="h-64" />;
  const { report, gone, totals } = query.data;
  const { filters } = report;
  const url = (narrow: Parameters<typeof reportActivityUrl>[1] = {}) => reportActivityUrl(filters, { metric: "spending", ...narrow });
  const byDay = !!totals?.periods.every((period) => period.startDate === period.endDate);
  // A list with one row would only repeat the total, so the category is named beside it and one merchant gives way to its payments.
  const oneCategory = totals?.categories.length === 1 ? totals.categories[0]!.name : null;
  const onePayee = totals?.payees.length === 1;
  // Both lists open to the same length, so neither column runs far past the other.
  const spent = totals?.categories.reduce((sum, row) => sum + Math.max(0, row.spendingCents), 0) ?? 0;
  const show = totals ? Math.min(8, Math.max(5, Math.min(totals.categories.length, onePayee ? totals.largest.length : totals.payees.length))) : 5;

  return <>
    {back}
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div className="min-w-0">
        <h2 className="text-xl font-semibold wrap-anywhere">{report.name}</h2>
        <p className="text-sm text-muted-foreground wrap-anywhere">{[describePeriod(filters), ...words({ report, gone })].join(" · ")}</p>
      </div>
      <div className="flex flex-wrap items-center gap-1">
        <Link to={reportActivityUrl(filters, { report: id })} className={buttonVariants({ variant: "outline", size: "sm" })}>Edit filters</Link>
        <Button variant="ghost" size="sm" onClick={() => setRenaming(true)}>Rename</Button>
        <AlertDialog open={confirming} onOpenChange={(open) => { if (!remove.isPending) { remove.reset(); setConfirming(open); } }}>
          <AlertDialogTrigger render={<Button variant="danger" size="sm" />}>Delete</AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Delete {report.name}?</AlertDialogTitle>
              <AlertDialogDescription>Your transactions stay.</AlertDialogDescription>
            </AlertDialogHeader>
            {remove.error ? <p role="alert" className="text-sm text-destructive">{remove.error.message}</p> : null}
            <AlertDialogFooter>
              <Button variant="ghost" disabled={remove.isPending} onClick={() => setConfirming(false)}>Cancel</Button>
              <Button variant="destructive" disabled={remove.isPending} onClick={() => remove.mutate(id, { onSuccess: () => {
                toast.add({ title: `${report.name} deleted`, type: "success" });
                void navigate(LIST, { replace: true });
              } })}>{remove.isPending ? "Deleting…" : "Delete report"}</Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
    </div>
    {!totals ? (
      <Alert>
        <AlertTitle>This report has no total, because a filter is gone.</AlertTitle>
        <AlertDescription>
          {gone.map((row) => <p key={row.filter + row.value}>{goneSentence(row)}</p>)}
          <p>Choose <b>Edit filters</b> to remove or replace it.</p>
        </AlertDescription>
      </Alert>
    ) : <>
      <section aria-label="Report total" className="lead grid gap-1 p-5 @2xl/page:p-6">
        <span className="eyebrow text-panel-muted">Net spending</span>
        <strong className="@container"><Link to={url()} className="focus-ring inline-block max-w-full rounded-sm text-figure-lead hover:underline active:opacity-75">
          <Figure cents={totals.spendingCents} />
        </Link></strong>
        <p className="text-sm text-panel-muted">
          {totals.startDate && totals.endDate ? `${transactions(totals.count)}${oneCategory ? ` in ${oneCategory}` : ""}, ${formatPeriodRange(totals.startDate, totals.endDate)}` : "No spending found in this period."}
        </p>
        {totals.refundsCents ? <p className="text-xs text-panel-muted"><Link className="focus-ring rounded-sm hover:underline" to={url({ metric: "refunds" })}>After {roundedColumn([totals.refundsCents])(totals.refundsCents)} credited back</Link></p> : null}
      </section>
      {totals.count > 0 ? <>
        {totals.periods.length > 1 ? <SpendingColumns byDay={byDay} columns={totals.periods.map((row) => ({ ...row, to: row.count ? url(row) : null }))} /> : null}
        <div className={cn("grid items-start gap-4", !oneCategory && "@3xl/page:grid-cols-2")}>
          {oneCategory ? null : <Ranking title="Categories" show={show} column={roundedColumn} rows={totals.categories.map((row) => ({
            name: row.name, cents: row.spendingCents, detail: share(row.spendingCents, spent), to: url({ categoryId: row.categoryId }),
          }))} />}
          {onePayee ? <Ranking title="Largest payments" show={show} column={roundedColumn} rows={totals.largest.map((row) => ({
            name: `${formatPeriodDate(row.date)} · ${row.payeeName || "No merchant"}`, cents: -row.amountCents, to: url({ transaction: row.id }),
          }))} /> : <Ranking title="Merchants" show={show} column={roundedColumn} rows={totals.payees.map((row) => ({
            name: row.payeeName || "No merchant", cents: row.spendingCents, detail: transactions(row.count), to: row.payeeName ? url({ payeeName: row.payeeName }) : null,
          }))} />}
        </div>
        <Link to={url()} className={link + " w-fit"}>{totals.count === 1 ? "See the transaction" : `See all ${transactions(totals.count)}`}</Link>
      </> : null}
    </>}
    {renaming ? <ReportDialog report={report} onSaved={() => setRenaming(false)} onClose={() => setRenaming(false)} /> : null}
  </>;
}
