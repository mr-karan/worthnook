import { useLayoutEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";

import type { BudgetGroupPlan } from "@/api/budget";
import { useMoveInPlan } from "@/api/categories";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useUndo } from "@/undo/UndoProvider";

interface Item { id: string; name: string }

/** Moves one group or category at a time. Each move is saved, and can be undone, on its own. */
export function ArrangePlan({ groups, onClose }: { groups: BudgetGroupPlan[]; onClose: () => void }) {
  const move = useMoveInPlan();
  const { trackChange } = useUndo();
  // A second press can come before the page has drawn the first, and would move by the old order.
  const busy = useRef(false);
  const [spoken, setSpoken] = useState("");
  // Moving a row takes it off the page for a moment, and the focus with it.
  const focused = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => { if (document.activeElement === document.body) focused.current?.focus(); }, [groups]);

  const buttons = (kind: "category" | "group", items: Item[], index: number, within?: string) => {
    const { id, name } = items[index]!;
    return [-1, 1].map((step) => {
      const to = index + step;
      const word = step < 0 ? "up" : "down";
      const stuck = to < 0 || to >= items.length;
      return (
        <Button key={word} type="button" variant="quiet" size="icon-sm" aria-label={`Move ${name} ${word}`} aria-disabled={stuck || undefined}
          className="aria-disabled:opacity-30"
          onClick={() => {
            if (stuck || busy.current) return;
            busy.current = true;
            setSpoken("");
            move.mutate({ kind, id, beforeId: items[step < 0 ? to : to + 1]?.id ?? null }, {
              onSuccess: ({ changeId }) => {
                setSpoken(`${name} is now ${to + 1} of ${items.length}${within ? ` in ${within}` : ""}.`);
                if (changeId !== null) trackChange({ changeId, label: `Moved ${name} ${word}` });
              },
              onSettled: () => { busy.current = false; },
            });
          }}>
          {step < 0 ? <ArrowUp aria-hidden="true" /> : <ArrowDown aria-hidden="true" />}
        </Button>
      );
    });
  };

  const order = groups.map(({ groupId, groupName }) => ({ id: groupId, name: groupName }));
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto overscroll-contain sm:max-w-md">
        <DialogHeader><DialogTitle>Change order</DialogTitle></DialogHeader>
        {move.isError && <Alert variant="destructive"><AlertDescription>{move.error.message}</AlertDescription></Alert>}
        <p role="status" className="sr-only">{spoken}</p>
        <ol className="grid gap-4" onFocus={(event) => { focused.current = event.target; }}>
          {groups.map((group, index) => {
            const items = group.categories.map(({ categoryId, categoryName }) => ({ id: categoryId, name: categoryName }));
            return (
              <li key={group.groupId}>
                <div className="flex items-center gap-1 border-b pb-1 font-semibold">
                  <span className="min-w-0 flex-1 wrap-anywhere">{group.groupName}</span>{buttons("group", order, index)}
                </div>
                <ol>
                  {items.map((item, at) => <li key={item.id} className="flex items-center gap-1 ps-4 text-sm">
                    <span className="min-w-0 flex-1 wrap-anywhere">{item.name}</span>{buttons("category", items, at, group.groupName)}
                  </li>)}
                </ol>
              </li>
            );
          })}
        </ol>
      </DialogContent>
    </Dialog>
  );
}
