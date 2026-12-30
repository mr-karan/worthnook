import { useState } from "react";
import { ChevronDown } from "lucide-react";

import { usePayees } from "@/api/payees";
import { type BulkChange, useBulkChange } from "@/api/transactions";
import { AccountSelect, PayeeCombobox } from "@/components/TransactionFields";
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { toast } from "@/components/ui/toast";
import type { Account } from "@/lib/types";
import { useUndo } from "@/undo/UndoProvider";
import { dueAgainText } from "./TransactionDetailDialog";

const transactions = (count: number) => `${count} ${count === 1 ? "transaction" : "transactions"}`;

/** What a selection can do besides its category and tags. Each is one change that can be undone. */
export function BulkActions({ ids: selected, accounts, onDone }: { ids: string[]; accounts: Account[]; onDone: () => void }) {
  // Holds the entries that were selected when it opened, so one arriving meanwhile is never included.
  const [asking, setAsking] = useState<{ kind: "payee" | "account" | "delete"; ids: string[] } | null>(null);
  const [payeeName, setPayeeName] = useState("");
  const [accountId, setAccountId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const payees = usePayees(asking?.kind === "payee");
  const bulk = useBulkChange();
  const { trackChange } = useUndo();
  const count = asking?.ids.length ?? 0;

  const open = (kind: "payee" | "account" | "delete") => {
    setPayeeName("");
    setAccountId("");
    setError(null);
    setAsking({ kind, ids: selected });
  };
  const close = () => { if (!bulk.isPending) setAsking(null); };
  const run = (ids: string[], change: BulkChange, label: string) => {
    if (bulk.isPending) return;
    setError(null);
    bulk.mutate({ ids, change }, {
      onSuccess: ({ changeId, dueAgain = [] }) => {
        setAsking(null);
        onDone();
        if (!changeId) toast.add({ title: "Nothing to change", type: "success" });
        else trackChange({ changeId, label, ...dueAgain.length && { title: [`${label}.`, ...dueAgain.map((row) => dueAgainText(row, "is"))].join(" ") } });
      },
      onError: (reason) => {
        if (change === "delete" || !("cleared" in change)) setError(reason.message);
        else toast.add({ title: reason.message, type: "error" });
      },
    });
  };
  const mark = (cleared: boolean) => run(selected, { cleared }, `Marked ${transactions(selected.length)} ${cleared ? "cleared" : "pending"}`);
  const payee = payeeName.trim();
  const account = accounts.find((item) => item.id === accountId);

  return (
    <>
      <Button type="button" size="sm" variant="outline" disabled={bulk.isPending} onClick={() => mark(true)}>Mark cleared</Button>
      <DropdownMenu>
        <DropdownMenuTrigger disabled={bulk.isPending} render={<Button type="button" size="sm" variant="outline" />}>
          More… <ChevronDown data-icon="inline-end" aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onClick={() => mark(false)}>Mark pending</DropdownMenuItem>
          <DropdownMenuItem onClick={() => open("payee")}>Change payee</DropdownMenuItem>
          <DropdownMenuItem onClick={() => open("account")}>Move account</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onClick={() => open("delete")}>Delete selected</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog open={asking?.kind === "payee" || asking?.kind === "account"} onOpenChange={(next) => { if (!next) close(); }}>
        <DialogContent>
          {asking?.kind === "payee" ? (
            <form className="contents" onSubmit={(event) => {
              event.preventDefault();
              if (payee) run(asking.ids, { payeeName: payee }, `Changed the payee of ${transactions(count)} to ${payee}`);
            }}>
              <DialogHeader><DialogTitle>Change the payee of {transactions(count)}</DialogTitle></DialogHeader>
              <Field>
                <FieldLabel htmlFor="bulk-payee">Payee</FieldLabel>
                <PayeeCombobox id="bulk-payee" value={payeeName} onChange={setPayeeName} disabled={bulk.isPending}
                  options={(payees.data ?? []).map((item) => item.name)} />
                {error ? <FieldError>{error}</FieldError> : null}
              </Field>
              <DialogFooter>
                <Button type="button" variant="ghost" disabled={bulk.isPending} onClick={close}>Cancel</Button>
                <Button type="submit" disabled={!payee || bulk.isPending}>Change payee</Button>
              </DialogFooter>
            </form>
          ) : asking?.kind === "account" ? (
            <form className="contents" onSubmit={(event) => {
              event.preventDefault();
              if (account) run(asking.ids, { accountId: account.id }, `Moved ${transactions(count)} to ${account.name}`);
            }}>
              <DialogHeader><DialogTitle>Move {transactions(count)}</DialogTitle></DialogHeader>
              <div className="grid gap-2">
                <AccountSelect id="bulk-account" label="To account" value={accountId} onChange={setAccountId} disabled={bulk.isPending}
                  accounts={accounts.filter((item) => !item.archived).map((item) => ({ id: item.id, label: item.name }))} />
                {error ? <FieldError>{error}</FieldError> : null}
              </div>
              <DialogFooter>
                <Button type="button" variant="ghost" disabled={bulk.isPending} onClick={close}>Cancel</Button>
                <Button type="submit" disabled={!account || bulk.isPending}>Move</Button>
              </DialogFooter>
            </form>
          ) : null}
        </DialogContent>
      </Dialog>

      <AlertDialog open={asking?.kind === "delete"} onOpenChange={(next) => { if (!next) close(); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {count} selected {count === 1 ? "transaction" : "transactions"}?</AlertDialogTitle>
            <AlertDialogDescription>You can undo this in History.</AlertDialogDescription>
          </AlertDialogHeader>
          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
          <AlertDialogFooter>
            <AlertDialogCancel variant="ghost" disabled={bulk.isPending}>Cancel</AlertDialogCancel>
            <Button type="button" variant="destructive" disabled={bulk.isPending}
              onClick={() => { if (asking) run(asking.ids, "delete", `Deleted ${transactions(count)}`); }}>Delete</Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
