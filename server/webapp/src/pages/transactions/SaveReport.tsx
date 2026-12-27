import { useState } from "react";
import { Link, useNavigate } from "react-router";

import { type ReportFilters, useSavedReport, useSaveReport } from "@/api/savedReports";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { ReportDialog } from "@/pages/reports/ReportDialog";

type Period = Pick<ReportFilters, "startDate" | "endDate">;

/** Filters a report cannot keep stop the save, because a report without them would cover more than the list. */
const refusal = (unsaved: string[]) => unsaved.length ? `A report cannot keep this: ${unsaved.join(", ")}. Remove it first.` : null;
const reportUrl = (id: string) => `/reports?view=saved&id=${encodeURIComponent(id)}`;

export function SaveReport({ filters, period, unsaved }: { filters: ReportFilters; period: Period; unsaved: string[] }) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [refused, setRefused] = useState(false);
  const periods: Period[] = [period, ...(period.startDate && period.endDate ? [{ startDate: period.startDate }] : []), ...(period.startDate || period.endDate ? [{}] : [])];
  return <>
    <Button variant="link" size="xs" onClick={() => { setRefused(unsaved.length > 0); setOpen(unsaved.length === 0); }}>Save as report</Button>
    {refused && unsaved.length ? <span role="alert" className="text-destructive">{refusal(unsaved)}</span> : null}
    {open ? <ReportDialog filters={filters} periods={periods} onSaved={(report) => void navigate(reportUrl(report.id))} onClose={() => setOpen(false)} /> : null}
  </>;
}

/** Activity while it changes a saved report's filters. */
export function EditReport({ id, filters, unsaved, ready }: { id: string; filters: ReportFilters; unsaved: string[]; ready: boolean }) {
  const navigate = useNavigate();
  const saved = useSavedReport(id);
  const save = useSaveReport();
  const problem = saved.error?.message ?? refusal(unsaved) ?? save.error?.message;
  return (
    <Alert aria-label="Report filters">
      <AlertTitle className="wrap-anywhere">{saved.data ? `Filters of ${saved.data.report.name}` : "Report filters"}</AlertTitle>
      <AlertDescription>
        {problem ? <p role="alert" className="text-destructive">{problem}</p> : null}
        <div className="flex flex-wrap gap-2">
          <Button size="sm" disabled={!saved.data || !ready || unsaved.length > 0 || save.isPending}
            onClick={() => save.mutate({ id, filters }, { onSuccess: () => void navigate(reportUrl(id)) })}>{save.isPending ? "Saving…" : "Update report"}</Button>
          <Link to={reportUrl(id)} className={buttonVariants({ variant: "ghost", size: "sm" })}>Cancel</Link>
        </div>
      </AlertDescription>
    </Alert>
  );
}
