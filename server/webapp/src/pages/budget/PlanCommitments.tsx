import { useMemo, useState } from "react";
import { Link } from "react-router";
import { ChevronDown, Ellipsis, Plus } from "lucide-react";

import type { DateRange } from "@/lib/dates";
import type { BudgetCategoryPlan } from "@/api/budget";
import { recurrenceCadenceLabel, useRecurrences, type Recurrence } from "@/api/recurrences";
import { accountRegisterUrl } from "@/components/shell/nav";
import { DeleteScheduleDialog, ScheduleDialog } from "@/components/ScheduleDialog";
import { ErrorState } from "@/components/states";
import { fmtCents } from "@/lib/money";
import { formatPeriodDate } from "@/pages/overview/periodDates";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { PlanSection } from "./PlanSection";

export function PlanCommitments({ period, categories, onSelectCategory }: {
  period: DateRange;
  categories: BudgetCategoryPlan[];
  onSelectCategory: (id: string) => void;
}) {
  const recurrencesQ = useRecurrences();
  const [editing, setEditing] = useState<Recurrence | "new" | null>(null);
  const [deleting, setDeleting] = useState<Recurrence | null>(null);
  const actions = { categories, onSelectCategory, onEdit: setEditing, onDelete: setDeleting };
  const schedules = useMemo(
    () =>
      [...(recurrencesQ.data ?? [])]
        .filter((row) => row.amountCents < 0)
        .sort((a, b) => a.nextDate.localeCompare(b.nextDate) || a.id.localeCompare(b.id)),
    [recurrencesQ.data],
  );
  const due = schedules.filter((row) => row.nextDate >= period.startDate && row.nextDate <= period.endDate);
  const earlier = schedules.filter((row) => row.nextDate < period.startDate);
  const later = schedules.filter((row) => row.nextDate > period.endDate);
  const next = schedules[0];
  const summary = recurrencesQ.isError ? "Could not load schedules."
    : recurrencesQ.isLoading ? "Loading schedules…"
      : schedules.length === 0 ? "No outgoing schedules."
        : `${schedules.length} ${schedules.length === 1 ? "schedule" : "schedules"}${next ? `, next due ${formatPeriodDate(next.nextDate)}` : ""}.`;

  return (
    <>
      <PlanSection title="Scheduled payments" summary={summary} summarySlot="schedules-summary"
        warning="Not added to the plan totals. Do not add schedules twice.">
        {recurrencesQ.isError ? (
          <ErrorState title="Could not load schedules." onRetry={() => void recurrencesQ.refetch()} />
        ) : recurrencesQ.isLoading ? (
          <p role="status" className="text-sm text-muted-foreground">Loading schedules…</p>
        ) : schedules.length === 0 ? (
          <p className="text-sm text-muted-foreground">Bills without a schedule do not show here.</p>
        ) : (
          <>
            <h3 className="text-sm font-medium">Due this month</h3>
            {due.length === 0 ? <p className="text-sm text-muted-foreground">None due this month.</p>
              : <ScheduleList rows={due} {...actions} />}
            {earlier.length > 0 ? <ScheduleGroup title="Earlier" rows={earlier} {...actions} /> : null}
            {later.length > 0 ? <ScheduleGroup title="Later" rows={later} {...actions} /> : null}
          </>
        )}
        {recurrencesQ.isError ? null : (
          <div>
            <Button variant="outline" size="sm" onClick={() => setEditing("new")}>
              <Plus data-icon="inline-start" aria-hidden="true" />
              Add schedule
            </Button>
          </div>
        )}
      </PlanSection>
      {editing ? <ScheduleDialog schedule={editing === "new" ? null : editing} onClose={() => setEditing(null)} /> : null}
      {deleting ? <DeleteScheduleDialog schedule={deleting} onClose={() => setDeleting(null)} /> : null}
    </>
  );
}

interface ScheduleActions {
  categories: BudgetCategoryPlan[];
  onSelectCategory: (id: string) => void;
  onEdit: (row: Recurrence) => void;
  onDelete: (row: Recurrence) => void;
}

function ScheduleGroup({ title, rows, ...actions }: ScheduleActions & { title: string; rows: Recurrence[] }) {
  return (
    <Collapsible>
      <CollapsibleTrigger render={<Button variant="ghost" size="sm" />}>
        {title} ({rows.length})
        <ChevronDown data-icon="inline-end" className="transition-transform group-data-panel-open/button:rotate-180" aria-hidden="true" />
      </CollapsibleTrigger>
      <CollapsibleContent className="mt-2">
        <ScheduleList rows={rows} {...actions} />
      </CollapsibleContent>
    </Collapsible>
  );
}

function ScheduleList({ rows, categories, onSelectCategory, onEdit, onDelete }: ScheduleActions & { rows: Recurrence[] }) {
  return (
    <ul className="flex flex-col divide-y">
      {rows.map((row) => {
        const category = categories.find((item) => item.categoryId === row.categoryId);
        const name = row.payeeName?.trim() || category?.categoryName || row.notes?.trim() || "Unnamed schedule";
        return (
          <li key={row.id} className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-3 gap-y-1 py-3 text-sm">
            <div className="flex min-w-0 flex-col gap-1">
              <span className="truncate font-medium">{name}</span>
              <span className="truncate text-xs text-muted-foreground">
                {category?.categoryName ?? (row.categoryId ? "Category not in this plan" : "No category")} · {recurrenceCadenceLabel(row)}
              </span>
            </div>
            <div className="flex flex-col items-end gap-1">
              <strong className="tabular-nums">{fmtCents(-row.amountCents)}</strong>
              <time dateTime={row.nextDate} className="text-xs text-muted-foreground">{formatPeriodDate(row.nextDate)}</time>
            </div>
            <DropdownMenu>
              <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label={`Actions for ${name}`} />}>
                <Ellipsis aria-hidden="true" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="min-w-48">
                <DropdownMenuGroup>
                  {row.notes && row.notes !== name ? <DropdownMenuLabel className="max-w-64 whitespace-normal">{row.notes}</DropdownMenuLabel> : null}
                  {category ? (
                    <DropdownMenuItem onClick={() => onSelectCategory(category.categoryId)}>Open {category.categoryName}</DropdownMenuItem>
                  ) : null}
                  <DropdownMenuItem render={<Link to={accountRegisterUrl(row.accountId, "all")} />}>Account activity</DropdownMenuItem>
                </DropdownMenuGroup>
                <DropdownMenuSeparator />
                <DropdownMenuGroup>
                  <DropdownMenuItem onClick={() => onEdit(row)}>Edit schedule</DropdownMenuItem>
                  <DropdownMenuItem variant="destructive" onClick={() => onDelete(row)}>Delete schedule</DropdownMenuItem>
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          </li>
        );
      })}
    </ul>
  );
}
