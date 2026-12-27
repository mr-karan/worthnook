import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { FieldError } from "@/components/ui/field";
import { toast } from "@/components/ui/toast";
import { shortDate } from "@/lib/dates";
import { fmtExact } from "@/lib/money";
import { useReachable } from "@/lib/reach";
import { dropWaiting, keepExpense, sendWaiting, unlockWaiting, useWaiting, type Waiting } from "@/lib/waiting";
import { useAction } from "./useAction";

export function WaitingDialog({ onClose }: { onClose: () => void }) {
  const client = useQueryClient();
  const reachable = useReachable();
  const { ids, open } = useWaiting();
  const [shown, setShown] = useState(true);
  const { busy, error, run } = useAction();
  const remove = (expense: Waiting) => run(async () => {
    await dropWaiting(expense.id);
    toast.add({ title: "Expense deleted.", actionProps: { children: "Undo", onClick: () => void keepExpense(expense) } });
  });
  return <Dialog open={shown && ids.length > 0} onOpenChange={setShown} onOpenChangeComplete={(open) => { if (!open) onClose(); }}>
    <DialogContent className="flex flex-col gap-4 sm:max-w-md">
      <DialogHeader>
        <DialogTitle>Waiting to be sent</DialogTitle>
        <DialogDescription>These are only on this device, and your figures don’t include them.</DialogDescription>
      </DialogHeader>
      <ul className="flex flex-col divide-y">
        {open.map((expense) => <li key={expense.id} className="flex items-center gap-3 py-2">
          <div className="min-w-0 flex-1">
            <p className="flex justify-between gap-3 font-semibold"><span className="min-w-0 wrap-anywhere">{expense.payeeName ?? "Expense"}</span><span className="tabular-nums">{fmtExact(-expense.amountCents)}</span></p>
            <p className="text-muted-foreground">{shortDate(expense.date)}{expense.notes ? ` · ${expense.notes}` : ""}</p>
            {expense.problem && <p className="text-destructive">{expense.problem}</p>}
          </div>
          <Button variant="ghost" size="sm" disabled={busy} aria-label={`Delete ${expense.payeeName ?? "expense"}`} onClick={() => remove(expense)}>Delete</Button>
        </li>)}
      </ul>
      {error && <FieldError role="alert">{error}</FieldError>}
      {ids.length > open.length ? <Button disabled={busy} onClick={() => run(unlockWaiting)}>Open {ids.length - open.length} with your passkey</Button>
        : reachable && <Button disabled={busy} onClick={() => run(() => sendWaiting(client, true))}>Send again</Button>}
    </DialogContent>
  </Dialog>;
}
