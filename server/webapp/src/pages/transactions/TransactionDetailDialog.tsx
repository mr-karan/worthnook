import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronDown, CircleAlert, Trash2 } from "lucide-react";

import { useAuthStatus } from "@/api/auth";
import { usePayees } from "@/api/payees";
import { type DueAgain, useAddedBy, useDeletePreview, useDeleteTransaction, useUpdateTransaction, type TransactionUpdate } from "@/api/transactions";
import { useBootstrap } from "@/api/ledger";
import { currencyMinorDigits, fmtExact, formatMajorUnits, majorUnitErrorText, parseMajorUnits, readMajorUnits } from "@/lib/money";
import { fullDate } from "@/lib/dates";
import { changedElsewhere, changesText, clashes, conflictTitle } from "@/lib/conflict";
import { draftTags, tagDraft } from "@/lib/tags";
import { ConflictDialog } from "@/components/ConflictDialog";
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

import { momentDate, timestampLabel, useHouseholdTimeZone } from "./registerFormat";
import { buildCategoryGroups, formatRegisterDate, STATUS_LABELS } from "./filters";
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
  // For imports, connected apps, and entries from before the server kept who logged them.
  manual: "Typed in, imported or added by a connected app.",
  transfer: "The other side of a transfer.",
  recurrence: "Booked from a bill.",
};

function SourceDetails({ transaction }: { transaction: Transaction }) {
  const timeZone = useHouseholdTimeZone();
  const [open, setOpen] = useState(false);
  const added = useAddedBy(transaction.id, open);
  const { data: status } = useAuthStatus();
  const manual = transaction.origin === "manual";
  const person = added.data?.createdByUserId ? `Logged by ${added.data.createdByUserId === status?.user?.id ? "you" : added.data.createdByName ?? "someone who has left the household"}.` : null;
  const source = !added.data ? (added.isError ? "Could not load this." : "Loading…")
    : [...(manual && (person || added.data.addedBy) ? [] : [ORIGIN_COPY[transaction.origin]]), person ?? (added.data.addedBy ? `Added by ${added.data.addedBy}.` : null)].filter(Boolean).join(" ");
  return (
    <Collapsible data-slot="txn-facts" className="text-sm" open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger
        render={<Button variant="quiet" size="sm" className="group/details -ms-2.5" />}
      >
        Details
        <ChevronDown data-icon="inline-end" aria-hidden="true" className="transition-transform group-data-[panel-open]/details:rotate-180" />
      </CollapsibleTrigger>
      <CollapsibleContent className="flex flex-col gap-3 pt-2">
        <dl className="flex flex-col gap-2">
          <DetailFact label="Source">{source}</DetailFact>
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

export const dueAgainText = ({ name, dueDate }: DueAgain, verb: "is" | "will be") => `${name} ${verb} due again on ${fullDate(dueDate)}.`;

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
  const { data: dueAgain = [] } = useDeletePreview(transaction?.id ?? "", open && !!transaction?.recurrenceId);
  const { data } = useBootstrap();
  const { trackChange, trackTxnEdit } = useUndo();
  const householdTimeZone = useHouseholdTimeZone();
  const [date, setDate] = useState("");
  const [payeeName, setPayeeName] = useState("");
  const [accountId, setAccountId] = useState("");
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [notes, setNotes] = useState("");
  const [tags, setTags] = useState(tagDraft);
  const [amount, setAmount] = useState("");
  const [direction, setDirection] = useState<Direction>("out");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [baseline, setBaseline] = useState<Transaction | null>(null);
  const [conflict, setConflict] = useState<{ now: Transaction; title: string } | null>(null);
  const payees = usePayees(open);
  const displayedTransactionId = useRef<string | null>(null);
  const show = (transaction: Transaction, unsaved?: UnsavedRowEdits | null) => {
    setDate(unsaved?.date ?? transaction.date);
    setPayeeName(unsaved?.payeeName ?? transaction.payeeName ?? "");
    setAccountId(transaction.accountId);
    setCategoryId(unsaved?.categoryId !== undefined ? unsaved.categoryId : transaction.categoryId);
    setNotes(unsaved?.notes ?? transaction.notes ?? "");
    setTags(tagDraft(transaction.tags));
    setAmount(unsaved?.amount ?? amountDraft(transaction.amountCents));
    setDirection(unsaved?.direction ?? directionOf(transaction.amountCents));
    setBaseline(transaction);
    setSaveError(null);
    setConflict(null);
    setDeleteOpen(false);
    setDeleteError(null);
  };
  useEffect(() => {
    displayedTransactionId.current = open && transaction ? transaction.id : null;
    if (open && transaction) show(transaction, unsaved);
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
  const flow = rowFlow(committed);
  const counterpartName = committed.transferAccountId ? accountName(committed.transferAccountId) : "";
  const fromAccount = committed.amountCents < 0 ? accountName(committed.accountId) : counterpartName;
  const toAccount = committed.amountCents < 0 ? counterpartName : accountName(committed.accountId);
  const summaryParts = [
    formatRegisterDate(committed.date, { day: "numeric", month: "short", year: "numeric" }),
    accountName(committed.accountId) || "Unknown account",
    committed.cleared ? STATUS_LABELS.cleared : STATUS_LABELS.uncleared,
    ...(committed.reconciledAt ? [`Balance checked on ${momentDate(committed.reconciledAt, householdTimeZone)}`] : []),
  ];

  const draftPatch = (): TransactionUpdate | null => {
    const unsignedCents = parseMajorUnits(amount);
    return rowPatch(committed, {
      date, payeeName, accountId, categoryId, notes, tags: draftTags(tags),
      amountCents: unsignedCents === null ? null : direction === "out" ? -unsignedCents : unsignedCents,
    });
  };
  const draft = draftPatch();
  const dirty = draft === null || Object.keys(draft).length > 0;

  const changed = () => {
    setSaveError(null);
  };

  /** `over` is the version to replace, when someone else changed the entry meanwhile. */
  const save = (over?: Transaction) => {
    if (mutating) return;
    if (!date) {
      setSaveError("Choose a date.");
      document.getElementById("transaction-date")?.focus();
      return;
    }
    if (!accountId) {
      setSaveError("Choose an account.");
      document.getElementById("transaction-account")?.focus();
      return;
    }
    const patch = draftPatch();
    if (patch === null) {
      const reading = readMajorUnits(amount);
      if (!reading.ok) setSaveError(majorUnitErrorText(reading.error, currencyMinorDigits()));
      document.getElementById("transaction-amount")?.focus();
      return;
    }
    if (Object.keys(patch).length === 0) return;

    const previousPatch = inversePatch(over ?? committed, patch);

    setSaveError(null);
    update.mutate(
      { id: transaction.id, patch, base: over ?? committed },
      {
        onSuccess: ({ confirmed, changeId }, vars) => {
          if (displayedTransactionId.current !== vars.id) return;

          // The change itself brings back the balance check's mark too.
          if (confirmed && changeId) trackChange({ changeId, label: "Changes saved" });
          else trackTxnEdit({
            transactionId: vars.id,
            previousPatch,
            label: "Changes saved",
          });

          onOpenChange(false);
        },
        onError: (error, vars) => {
          if (displayedTransactionId.current !== vars.id) return;
          const changed = changedElsewhere(error);
          if (changed) {
            const now = changed.transaction;
            const names = { category: (id: string) => categories.find((category) => category.id === id)?.name ?? null, account: accountName };
            return setConflict({ now, title: conflictTitle(changed.changedBy, changesText(clashes(patch, over ?? committed, now), now, names)) });
          }
          setConflict(null);
          setSaveError(error instanceof Error ? error.message : "Could not save. Try again.");
        },
      },
    );
  };

  // The bank's timing, not a verdict: one field, saved at once.
  const toggleCleared = () => {
    if (mutating) return;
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
    if (mutating) return;
    setDeleteError(null);
    del.mutate(transaction.id, {
      onSuccess: ({ changeId, dueAgain = [] }) => {
        onDeleted();
        setDeleteOpen(false);
        onOpenChange(false);
        if (changeId) trackChange({ changeId, label: "Transaction deleted",
          ...dueAgain.length && { title: ["Transaction deleted.", ...dueAgain.map(row => dueAgainText(row, "is"))].join(" ") } });
      },
      onError: (error) =>
        setDeleteError(error instanceof Error ? error.message : "Could not delete. Try again."),
    });
  };

  return (
    <>
      <Dialog
        open={open}
        unsaved={dirty}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !del.isPending && !update.isPending) {
            setDeleteOpen(false);
            onOpenChange(false);
          }
        }}
      >
        <DialogContent
          data-changed={unsaved && Object.keys(unsaved).length > 0 ? "" : undefined}
          aria-labelledby="txn-dialog-title"
          aria-describedby="txn-dialog-summary"
          className="flex max-h-[min(44rem,calc(100dvh-2rem))] flex-col gap-0 overflow-hidden p-0 sm:max-w-[32rem]"
        >
          <DialogHeader className="gap-3 border-b py-5 pe-14 ps-6">
            <div className="flex min-w-0 flex-col gap-1.5">
                <DialogTitle id="txn-dialog-title" className="line-clamp-2 break-words">{title}</DialogTitle>
                <RowAmount cents={committed.amountCents} flow={flow} className="self-start text-2xl leading-tight" />
                <DialogDescription
                  id="txn-dialog-summary"
                  className="overflow-hidden tabular-nums"
                >
                  <span className="-ms-4 flex flex-wrap items-center text-xs">
                    {summaryParts.map((part) => (
                      <span key={part} className="inline-flex items-center gap-1 whitespace-nowrap before:w-3 before:text-center before:content-['·']">
                        {part}
                      </span>
                    ))}
                  </span>
                </DialogDescription>
                <Button type="button" variant="quiet" size="xs" className="-ms-2 self-start"
                  disabled={update.isPending} onClick={toggleCleared}>
                  {committed.cleared ? "Mark pending" : "Mark cleared"}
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
            <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto overscroll-contain px-6 py-5">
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
                  categoryGroups: buildCategoryGroups(categories, data?.categoryGroups ?? []),
                  accountId,
                  onAccountChange: (id) => { changed(); if (id) setAccountId(id); },
                  accounts: accountOptions,
                }}
                notes={notes}
                onNotesChange={(value) => { changed(); setNotes(value); }}
                tags={tags}
                onTagsChange={(value) => { changed(); setTags(value); }}
              />

              {saveError ? (
                <p role="alert" className="flex items-center gap-2 text-sm text-destructive">
                  <CircleAlert className="size-4" aria-hidden="true" />
                  {saveError}
                </p>
              ) : null}
              <div className="flex flex-col gap-2">
                <Separator />
                <SourceDetails transaction={committed} />
              </div>
            </div>
            <DialogFooter variant="split" className="gap-y-1 border-t px-6 py-3">
              <div className="flex items-center gap-1">
                <Button
                  type="button"
                  variant="danger"
                  disabled={mutating}
                  onClick={() => {
                    setDeleteError(null);
                    setDeleteOpen(true);
                  }}
                >
                  <Trash2 data-icon="inline-start" aria-hidden="true" /> Delete
                </Button>
              </div>
              <div className="ms-auto flex items-center gap-2">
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

      {conflict ? (
        <ConflictDialog title={conflict.title} busy={update.isPending} onClose={() => setConflict(null)}
          onTheirs={() => show(conflict.now)} onMine={() => save(conflict.now)} />
      ) : null}

      <AlertDialog
        open={deleteOpen}
        onOpenChange={(nextOpen) => {
          if (!del.isPending) setDeleteOpen(nextOpen);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="wrap-anywhere">Delete {isTransfer ? "this transfer" : title} (<span className="whitespace-nowrap">{fmtExact(Math.abs(committed.amountCents))}</span>)?</AlertDialogTitle>
            <AlertDialogDescription>
              {isTransfer && `It is removed from both ${fromAccount} and ${toAccount}. `}{dueAgain.map(row => `${dueAgainText(row, "will be")} `)}You can undo this right away, or later in History.
            </AlertDialogDescription>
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
