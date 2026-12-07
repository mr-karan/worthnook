import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronDown, CircleAlert, CircleCheck, Trash2 } from "lucide-react";
import { toast } from "@/components/ui/toast";

import { usePayees } from "@/api/payees";
import { useDeleteTransaction, useUpdateTransaction, type TransactionUpdate } from "@/api/transactions";
import { useCategoryGroups } from "@/api/categories";
import { formatMajorUnits, parseMajorUnits } from "@/lib/money";
import { TransactionFields, type Direction } from "@/components/TransactionFields";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Separator } from "@/components/ui/separator";
import type { Account, Category, Transaction } from "@/lib/types";
import { useUndo } from "@/undo/UndoProvider";

import { timestampLabel, useHouseholdTimeZone } from "./registerFormat";
import { buildCategoryGroups, formatRegisterDate } from "./filters";
import { RowAmount, rowFlow, rowTitle } from "./RegisterList";
import { inversePatch, rowPatch } from "./rowPatch";

// A stored row keeps its kind: a transfer leg cannot become a flow here.
const DIRECTIONS: readonly Direction[] = ["out", "in"];

function amountDraft(amountCents: number): string {
  return formatMajorUnits(Math.abs(amountCents));
}

function directionOf(amountCents: number): Direction {
  return amountCents >= 0 ? "in" : "out";
}

function deleteCopy(transaction: Transaction): string {
  if (transaction.transferGroupId) {
    return "Deletes both sides of the transfer. You cannot undo this.";
  }
  return "Deletes this transaction. You cannot undo this.";
}

function totalsCopy(transaction: Transaction): string {
  if (transaction.transferAccountId) return "Counts in account balances, not in income or spending.";
  return "Counts in income or spending totals.";
}

function DetailFact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[8rem_1fr] gap-3">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="break-words">{children}</dd>
    </div>
  );
}

const ORIGIN_COPY: Record<Transaction["origin"], string> = {
  manual: "Logged by you.",
  transfer: "The other side of a transfer.",
  recurrence: "Booked from a bill.",
};

function SourceDetails({ transaction }: { transaction: Transaction }) {
  const timeZone = useHouseholdTimeZone();
  return (
    <Collapsible data-slot="txn-facts" className="text-sm">
      <CollapsibleTrigger
        render={<Button variant="ghost" size="sm" className="group/details -ml-2.5 text-muted-foreground" />}
      >
        Details
        <ChevronDown data-icon="inline-end" aria-hidden="true" className="transition-transform group-data-[panel-open]/details:rotate-180" />
      </CollapsibleTrigger>
      <CollapsibleContent className="flex flex-col gap-3 pt-2">
        <dl className="flex flex-col gap-2">
          <DetailFact label="Source">{ORIGIN_COPY[transaction.origin]}</DetailFact>
          {transaction.occurredAt != null ? (
            <DetailFact label="Time">{timestampLabel(transaction.occurredAt, timeZone)}</DetailFact>
          ) : null}
          <DetailFact label="Totals">{totalsCopy(transaction)}</DetailFact>
          <DetailFact label="Created">{timestampLabel(transaction.createdAt, timeZone)}</DetailFact>
          <DetailFact label="Updated">{timestampLabel(transaction.updatedAt, timeZone)}</DetailFact>
        </dl>
      </CollapsibleContent>
    </Collapsible>
  );
}

export interface UnsavedRowEdits {
  date?: string;
  payeeName?: string;
  categoryId?: string | null;
  notes?: string;
  amount?: string;
  direction?: Direction;
}

export function TransactionDetailDialog({
  transaction,
  unsaved,
  accounts,
  categories,
  open,
  onOpenChange,
  onDeleted,
}: {
  transaction: Transaction | null;
  unsaved?: UnsavedRowEdits | null;
  accounts: Account[];
  categories: Category[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDeleted: () => void;
}) {
  const update = useUpdateTransaction();
  const del = useDeleteTransaction();
  const categoryGroups = useCategoryGroups();
  const { trackTxnEdit } = useUndo();
  const [date, setDate] = useState("");
  const [payeeName, setPayeeName] = useState("");
  const [accountId, setAccountId] = useState("");
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [notes, setNotes] = useState("");
  const [amount, setAmount] = useState("");
  const [direction, setDirection] = useState<Direction>("out");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [baseline, setBaseline] = useState<Transaction | null>(null);
  const payees = usePayees(open);
  const displayedTransactionId = useRef<string | null>(null);
  useEffect(() => {
    displayedTransactionId.current = open && transaction ? transaction.id : null;
    if (!open || !transaction) return;

    setDate(unsaved?.date ?? transaction.date);
    setPayeeName(unsaved?.payeeName ?? transaction.payeeName ?? "");
    setAccountId(transaction.accountId);
    setCategoryId(unsaved?.categoryId !== undefined ? unsaved.categoryId : transaction.categoryId);
    setNotes(unsaved?.notes ?? transaction.notes ?? "");
    setAmount(unsaved?.amount ?? amountDraft(transaction.amountCents));
    setDirection(unsaved?.direction ?? directionOf(transaction.amountCents));
    setBaseline(transaction);
    setSaveError(null);
    setSaved(false);
    setDeleteOpen(false);
    setDeleteError(null);
  }, [open, transaction, unsaved]);

  const availableAccounts = useMemo(
    () =>
      accounts
        .filter((account) => !account.archived || account.id === transaction?.accountId)
        .slice()
        .sort((a, b) => a.sortOrder - b.sortOrder),
    [accounts, transaction?.accountId],
  );
  const accountOptions = useMemo(
    () => availableAccounts.map((account) => ({
      id: account.id,
      label: `${account.name}${account.archived ? " (archived)" : ""}`,
    })),
    [availableAccounts],
  );

  if (!transaction) return null;

  const committed = baseline ?? transaction;
  const accountName = (id: string) => accounts.find((account) => account.id === id)?.name ?? "";
  const isTransfer = Boolean(committed.transferGroupId);
  const mutating = update.isPending || del.isPending;
  const title = rowTitle(committed, accountName);
  const flow = rowFlow(committed, committed.amountCents);
  const counterpartName = committed.transferAccountId ? accountName(committed.transferAccountId) : "";
  const fromAccount = committed.amountCents < 0 ? accountName(committed.accountId) : counterpartName;
  const toAccount = committed.amountCents < 0 ? counterpartName : accountName(committed.accountId);
  const summaryParts = [
    formatRegisterDate(committed.date, { day: "numeric", month: "short", year: "numeric" }),
    accountName(committed.accountId) || "Unknown account",
    committed.cleared ? "Cleared" : "Uncleared",
  ];

  const draftPatch = (): TransactionUpdate | null => {
    const unsignedCents = parseMajorUnits(amount);
    return rowPatch(committed, {
      date, payeeName, accountId, categoryId, notes,
      amountCents: unsignedCents === null ? null : direction === "out" ? -unsignedCents : unsignedCents,
    });
  };
  const draft = draftPatch();
  const dirty = draft === null || Object.keys(draft).length > 0;

  const changed = () => {
    setSaveError(null);
    setSaved(false);
  };

  const save = () => {
    if (update.isPending) return;
    if (!date) {
      setSaveError("Choose a date.");
      return;
    }
    if (!accountId) {
      setSaveError("Choose an account.");
      return;
    }
    const patch = draftPatch();
    if (patch === null) {
      setSaveError("Enter an amount other than zero.");
      return;
    }
    if (Object.keys(patch).length === 0) return;

    const previousPatch = inversePatch(committed, patch);

    setSaveError(null);
    update.mutate(
      { id: transaction.id, patch },
      {
        onSuccess: (result, vars) => {
          if (displayedTransactionId.current !== vars.id) return;

          trackTxnEdit({
            transactionId: vars.id,
            previousPatch,
            label: "Changes saved",
          });

          const next = result.transaction;
          setDate(next.date);
          setPayeeName(next.payeeName ?? "");
          setAccountId(next.accountId);
          setCategoryId(next.categoryId);
          setNotes(next.notes ?? "");
          setAmount(amountDraft(next.amountCents));
          setDirection(directionOf(next.amountCents));
          setBaseline(next);
          setSaveError(null);
          setSaved(true);
          onOpenChange(false);
        },
        onError: (error, vars) => {
          if (displayedTransactionId.current !== vars.id) return;
          setSaveError(error instanceof Error ? error.message : "Could not save. Try again.");
        },
      },
    );
  };

  // The bank's timing, not a verdict: one field, saved at once.
  const toggleCleared = () => {
    if (update.isPending) return;
    setSaveError(null);
    update.mutate(
      { id: transaction.id, patch: { cleared: !committed.cleared } },
      {
        onSuccess: (result, vars) => {
          if (displayedTransactionId.current !== vars.id) return;
          setBaseline(result.transaction);
        },
        onError: (error, vars) => {
          if (displayedTransactionId.current !== vars.id) return;
          setSaveError(error instanceof Error ? error.message : "Could not save. Try again.");
        },
      },
    );
  };

  const confirmDelete = () => {
    setDeleteError(null);
    del.mutate(transaction.id, {
      onSuccess: () => {
        onDeleted();
        setDeleteOpen(false);
        onOpenChange(false);
        toast.add({ title: "Transaction deleted.", type: "success" });
      },
      onError: (error) =>
        setDeleteError(error instanceof Error ? error.message : "Could not delete. Try again."),
    });
  };

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !del.isPending && !update.isPending) {
            setDeleteOpen(false);
            onOpenChange(false);
          }
        }}
      >
        <DialogContent
          aria-labelledby="txn-dialog-title"
          aria-describedby="txn-dialog-summary"
          className="flex max-h-[min(44rem,calc(100dvh-2rem))] flex-col gap-0 overflow-hidden p-0 sm:max-w-[32rem]"
        >
          <DialogHeader className="gap-3 border-b py-5 pr-14 pl-6">
            <div className="flex min-w-0 flex-col gap-1.5">
                <DialogTitle id="txn-dialog-title" className="line-clamp-2 leading-snug break-words">{title}</DialogTitle>
                <RowAmount cents={committed.amountCents} flow={flow} className="self-start text-2xl leading-tight" />
                <DialogDescription
                  id="txn-dialog-summary"
                  className="overflow-hidden text-xs tabular-nums"
                >
                  <span className="-ml-4 flex flex-wrap items-center">
                    {summaryParts.map((part) => (
                      <span key={part} className="inline-flex items-center gap-1 whitespace-nowrap before:w-3 before:text-center before:content-['·']">
                        {part}
                      </span>
                    ))}
                  </span>
                </DialogDescription>
                <Button type="button" variant="ghost" size="xs" className="-ml-2 self-start text-muted-foreground"
                  disabled={update.isPending} onClick={toggleCleared}>
                  {committed.cleared ? "Mark uncleared" : "Mark cleared"}
                </Button>
            </div>
          </DialogHeader>

          <form
            className="flex min-h-0 flex-1 flex-col"
            onSubmit={(event) => {
              event.preventDefault();
              save();
            }}
          >
            <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-6 py-5">
              <TransactionFields
                idPrefix="transaction"
                disabled={mutating}
                amount={amount}
                onAmountChange={(value) => { changed(); setAmount(value); }}
                direction={direction}
                onDirectionChange={(value) => { changed(); setDirection(value); }}
                directions={DIRECTIONS}
                date={date}
                onDateChange={(value) => { changed(); setDate(value); }}
                shape={isTransfer ? {
                  kind: "fixedTransfer",
                  from: fromAccount || "Unknown account",
                  to: toAccount || "Unknown account",
                } : {
                  kind: "flow",
                  payee: payeeName,
                  onPayeeChange: (value) => { changed(); setPayeeName(value); },
                  payeeOptions: (payees.data ?? []).map((payee) => payee.name),
                  categoryId,
                  onCategoryChange: (id) => { changed(); setCategoryId(id); },
                  categories,
                  categoryGroups: buildCategoryGroups(categories, categoryGroups.data ?? []),
                  accountId,
                  onAccountChange: (id) => { changed(); if (id) setAccountId(id); },
                  accounts: accountOptions,
                }}
                notes={notes}
                onNotesChange={(value) => { changed(); setNotes(value); }}
              />

              {saveError ? (
                <p role="alert" className="flex items-center gap-2 text-sm text-destructive">
                  <CircleAlert className="size-4" aria-hidden="true" />
                  {saveError}
                </p>
              ) : null}
              {saved ? (
                <p role="status" className="flex items-center gap-2 text-sm text-positive">
                  <CircleCheck className="size-4" aria-hidden="true" />
                  Changes saved.
                </p>
              ) : null}

              <div className="flex flex-col gap-2">
                <Separator />
                <SourceDetails transaction={committed} />
              </div>
            </div>
            <DialogFooter className="flex-row flex-wrap items-center justify-between gap-y-1 border-t px-6 py-3 sm:justify-between">
              <div className="flex items-center gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  className="text-destructive"
                  disabled={mutating}
                  onClick={() => {
                    setDeleteError(null);
                    setDeleteOpen(true);
                  }}
                >
                  <Trash2 data-icon="inline-start" aria-hidden="true" /> Delete
                </Button>
              </div>
              <div className="ml-auto flex items-center gap-2">
                <Button type="button" variant="ghost" disabled={mutating} onClick={() => onOpenChange(false)}>
                  Cancel
                </Button>
                <Button type="submit" disabled={mutating || !dirty}>
                  {update.isPending ? "Saving…" : "Save"}
                </Button>
              </div>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={deleteOpen}
        onOpenChange={(nextOpen) => {
          if (!del.isPending) setDeleteOpen(nextOpen);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete transaction?</AlertDialogTitle>
            <AlertDialogDescription>{deleteCopy(transaction)}</AlertDialogDescription>
          </AlertDialogHeader>
          {deleteError ? (
            <p role="alert" className="flex items-center gap-2 text-sm text-destructive">
              <CircleAlert className="size-4" aria-hidden="true" />
              {deleteError}
            </p>
          ) : null}
          <AlertDialogFooter>
            <Button
              type="button"
              variant="ghost"
              disabled={del.isPending}
              onClick={() => setDeleteOpen(false)}
            >
              Cancel
            </Button>
            <Button type="button" variant="destructive" disabled={del.isPending} onClick={confirmDelete}>
              {del.isPending ? "Deleting…" : "Delete"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
