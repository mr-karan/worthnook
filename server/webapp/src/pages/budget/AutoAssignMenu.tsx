import { useState } from "react";
import { ChevronDown, Zap } from "lucide-react";

import { type AutoAssignStrategy, useAutoAssign, useAutoAssignPreview } from "@/api/budget";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { toast } from "@/components/ui/toast";
import { fmtCents } from "@/lib/money";
import { useUndo } from "@/undo/UndoProvider";

const STRATEGY_LABEL: Record<AutoAssignStrategy, string> = {
  underfunded: "Fund targets that need money",
  assigned_last_month: "Assigned last month",
  spent_last_month: "Spent last month",
  average_assigned: "Average assigned",
  average_spent: "Average spent",
  reset_available: "Reset available to zero",
  reset_assigned: "Reset assigned to zero",
};

const GROUPS: AutoAssignStrategy[][] = [
  ["underfunded"],
  ["assigned_last_month", "spent_last_month", "average_assigned", "average_spent"],
  ["reset_available", "reset_assigned"],
];

type Estimate = NonNullable<ReturnType<typeof useAutoAssignPreview>["data"]>["strategies"][number];

function effect({ addedCents = 0, removedCents = 0 }: Partial<Estimate>): string {
  return [addedCents > 0 && `Adds ${fmtCents(addedCents)}`, removedCents > 0 && `Removes ${fmtCents(removedCents)}`].filter(Boolean).join(" · ") || "No change";
}

export function AutoAssignMenu({ month }: { month: string }) {
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState<Estimate | null>(null);
  const preview = useAutoAssignPreview(month, null, open);
  const autoAssign = useAutoAssign();
  const { trackPlan } = useUndo();

  const run = (strategy: AutoAssignStrategy) => autoAssign.mutate({ month, strategy }, {
    onSuccess: ({ undo }) => undo
      ? trackPlan({ undo, label: `${STRATEGY_LABEL[strategy]} applied` })
      : toast.add({ title: "Nothing changed." }),
    onError: (error) => toast.add({ title: error instanceof Error ? error.message : "Could not assign. Try again.", type: "error" }),
  });

  return (<>
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger render={<Button variant="outline" size="sm" disabled={autoAssign.isPending} aria-label="Auto-Assign" title="Auto-Assign" />}>
        <Zap className="@max-[22rem]/page:hidden" data-icon="inline-start" aria-hidden="true" /> Auto-Assign
        <ChevronDown data-icon="inline-end" aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-80 max-w-[calc(100vw-2rem)]">
        {preview.isError && <p role="alert" className="px-3 py-2 text-sm text-destructive">Could not load estimates. Reopen to try again.</p>}
        {GROUPS.map((group, index) => (
          <DropdownMenuGroup key={group[0]}>
            {index > 0 ? <DropdownMenuSeparator /> : <DropdownMenuLabel>Auto-Assign for the whole month</DropdownMenuLabel>}
            {group.map((strategy) => {
              const entry = preview.data?.strategies.find(item => item.strategy === strategy);
              const changed = entry && ((entry.changedCount ?? entry.changes?.length ?? 0) > 0 || entry.deltaCents !== 0);
              return (
                <DropdownMenuItem key={strategy} disabled={!changed} onClick={() => (entry?.removedCents ?? 0) > 0 ? setAsking(entry!) : run(strategy)}>
                  <span className="flex flex-col">
                    {STRATEGY_LABEL[strategy]}
                    <span className="text-sm text-muted-foreground tabular-nums">{entry ? effect(entry) : "…"}</span>
                  </span>
                </DropdownMenuItem>
              );
            })}
          </DropdownMenuGroup>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
    {asking && <AlertDialog open onOpenChange={(next) => { if (!next) setAsking(null); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{STRATEGY_LABEL[asking.strategy]}?</AlertDialogTitle>
          <AlertDialogDescription>
            {`This takes ${fmtCents(asking.removedCents)} out of categories${asking.addedCents > 0 ? ` and adds ${fmtCents(asking.addedCents)} to others` : " and puts it in Ready to Assign"}.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={() => { setAsking(null); run(asking.strategy); }}>Apply</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>}
  </>);
}
