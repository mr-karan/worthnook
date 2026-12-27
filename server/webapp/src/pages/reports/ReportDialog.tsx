import { useState } from "react";

import { type ReportFilters, type SavedReport, useSaveReport } from "@/api/savedReports";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { describePeriod } from "./reportFilters";

type Period = Pick<ReportFilters, "startDate" | "endDate">;

/** Names a new report over `filters`, or renames `report`. The first period is the one on screen. */
export function ReportDialog({ report, filters, periods = [], onSaved, onClose }: {
  report?: SavedReport; filters?: ReportFilters; periods?: Period[]; onSaved: (report: SavedReport) => void; onClose: () => void;
}) {
  const save = useSaveReport();
  const [name, setName] = useState(report?.name ?? "");
  const [period, setPeriod] = useState(0);
  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (save.isPending || !name.trim()) return;
    save.mutate({ id: report?.id, name: name.trim(), ...(filters && { filters: { ...filters, ...periods[period] } }) }, { onSuccess: (saved) => onSaved(saved.report) });
  };
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !save.isPending) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>{report ? "Rename report" : "Save as report"}</DialogTitle></DialogHeader>
        <form onSubmit={submit}>
          <FieldGroup className="gap-4">
            <Field>
              <FieldLabel htmlFor="report-name">Name</FieldLabel>
              <Input id="report-name" autoFocus required maxLength={200} placeholder="Goa trip" value={name} disabled={save.isPending} onChange={(e) => setName(e.target.value)} />
            </Field>
            {periods.length > 1 ? (
              <Field>
                <FieldLabel htmlFor="report-period">Period</FieldLabel>
                <NativeSelect id="report-period" className="w-full" value={period} disabled={save.isPending} onChange={(e) => setPeriod(Number(e.target.value))}>
                  {periods.map((option, i) => <NativeSelectOption key={i} value={i}>{describePeriod(option)}</NativeSelectOption>)}
                </NativeSelect>
              </Field>
            ) : null}
            {save.error ? <p role="alert" className="text-sm text-destructive">{save.error.message}</p> : null}
          </FieldGroup>
          <DialogFooter className="mt-6">
            <Button type="button" variant="ghost" disabled={save.isPending} onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={save.isPending || !name.trim()}>{save.isPending ? "Saving…" : "Save"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
