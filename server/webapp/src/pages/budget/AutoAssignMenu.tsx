import { useState } from "react";
import { ChevronDown, Zap } from "lucide-react";

import { type AutoAssignStrategy, useAutoAssign, useAutoAssignPreview } from "@/api/budget";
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
import { fmtCentsSigned } from "@/lib/money";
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

export function AutoAssignMenu({ month }: { month: string }) {
  const [open, setOpen] = useState(false);
  const preview = useAutoAssignPreview(month, null, open);
  const autoAssign = useAutoAssign();
  const { trackAssignBatch } = useUndo();

  const run = (strategy: AutoAssignStrategy) => autoAssign.mutate({ month, strategy }, {
    onSuccess: ({ changes, undo }) => changes.length > 0
      ? trackAssignBatch({ month, undo, label: `${STRATEGY_LABEL[strategy]} applied`, assignments: changes })
      : toast.add({ title: "Nothing changed." }),
    onError: (error) => toast.add({ title: error instanceof Error ? error.message : "Could not assign. Try again.", type: "error" }),
  });

  return (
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
              const delta = entry?.deltaCents ?? null;
              const changed = entry && ((entry.changedCount ?? entry.changes?.length ?? 0) > 0 || entry.deltaCents !== 0);
              return (
                <DropdownMenuItem key={strategy} disabled={!changed} onClick={() => run(strategy)}>
                  <span className="flex-1">{STRATEGY_LABEL[strategy]}</span>
                  <span className="text-muted-foreground tabular-nums">{delta === null ? "…" : fmtCentsSigned(delta)}</span>
                </DropdownMenuItem>
              );
            })}
          </DropdownMenuGroup>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
