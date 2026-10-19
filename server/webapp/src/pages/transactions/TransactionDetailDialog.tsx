import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, CircleAlert, CircleCheck, Lock, Repeat, Trash2 } from "lucide-react";
import { toast } from "@/components/ui/toast";

import { usePayees } from "@/api/payees";
import { transactionQuery, useDeleteTransaction, useSetTransactionTags, useUpdateTransaction, type TransactionUpdate } from "@/api/transactions";
import { useRecategorise } from "@/api/rules";
import { useCreateTag } from "@/api/tags";
import { useCategoryGroups } from "@/api/categories";
import { api } from "@/lib/api";
import { fmtCentsSigned, formatMajorUnitsIn, parseMajorUnitsIn } from "@/lib/money";
import { ReadOnlyFact, TransactionFields, type Direction } from "@/components/TransactionFields";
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
import type { Account, Category, Transaction, TransactionTag } from "@/lib/types";
import { useUndo } from "@/undo/UndoProvider";

import { timestampLabel, useHouseholdTimeZone } from "./registerFormat";
import { buildCategoryGroups, formatRegisterDate } from "./filters";
import { BOOKKEEPING_COPY, bookkeepingState, transactionSource } from "./provenance";
import { OriginalPrice } from "./OriginalPrice";
import { CardPaymentAction } from "./CardPaymentAction";
import { RowAmount, rowFlow, rowTitle } from "./RegisterList";
import { inversePatch, rowPatch } from "./rowPatch";

// A stored row keeps its kind: a transfer leg cannot become a flow here.
const DIRECTIONS: readonly Direction[] = ["out", "in"];

/** Amounts are in the account's own currency, so they read and print at its scale. */
function amountDraft(amountCents: number, currencyCode: string | undefined): string {
  return currencyCode ? formatMajorUnitsIn(Math.abs(amountCents), currencyCode) : "";
}

function directionOf(amountCents: number): Direction {
  return amountCents >= 0 ? "in" : "out";
}

/** Reconciliation freezes what the bank said, not what the payment was for,
 *  so notes and tags stay writable. */
export const RECONCILED_LOCK_COPY = "Reconciled. You can change notes and tags only.";

/** The server refuses a leg's patch when the OTHER leg is reconciled, which the
 *  register payload cannot show, so warn rather than promise the edit. */
const RECONCILED_TRANSFER_LEG_COPY = " If the other side is reconciled, notes are locked too.";

function deleteCopy(transaction: Transaction): string {
  if (transaction.transferGroupId) {
    return "Deletes both sides of the transfer. You cannot undo this.";
  }
  return "Deletes this transaction. You cannot undo this.";
}

function totalsCopy(transaction: Transaction): string {
  if (transaction.transferAccountId) return "Counts in account balances, not in income or spending.";
  if (transaction.origin === "reconcile") return "Counts in the account balance only.";
  return "Counts in income or spending totals.";
}

function DetailFact({ label, children, mono = false }: { label: string; children: ReactNode; mono?: boolean }) {
  return (
    <div className="grid grid-cols-[8rem_1fr] gap-3">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className={mono ? "font-mono break-all tabular-nums" : "break-words"}>{children}</dd>
    </div>
  );
}

interface SmsEvidence {
  body: string;
  sender: string;
}

/** Read-only facts, collapsed below the form. Booking points never add to a
 *  cash figure. */
function SourceDetails({
  transaction,
  evidence,
}: {
  transaction: Transaction;
  evidence: SmsEvidence | undefined;
}) {
  const source = transactionSource(transaction);
  const timeZone = useHouseholdTimeZone();
  return (
    <Collapsible data-slot="txn-facts" className="text-sm">
      <CollapsibleTrigger
        render={<Button variant="ghost" size="sm" className="group/details -ml-2.5 text-muted-foreground" />}
      >
        Source and history
        <ChevronDown data-icon="inline-end" aria-hidden="true" className="transition-transform group-data-[panel-open]/details:rotate-180" />
      </CollapsibleTrigger>
      <CollapsibleContent className="flex flex-col gap-3 pt-2">
        <dl className="flex flex-col gap-2">
          <DetailFact label="Source">{source.description}</DetailFact>
          {transaction.originRef ? <DetailFact label="Source reference" mono>{transaction.originRef}</DetailFact> : null}
          {transaction.bookingReference ? <DetailFact label="Booking reference" mono>{transaction.bookingReference}</DetailFact> : null}
          {transaction.documentReference ? <DetailFact label="Source document" mono>{transaction.documentReference}</DetailFact> : null}
          {typeof transaction.rewardPointsUsed === "number" ? (
            <DetailFact label="Points used">{transaction.rewardPointsUsed.toLocaleString()}</DetailFact>
          ) : null}
          {transaction.occurredAt != null ? (
            <DetailFact label="Time">{timestampLabel(transaction.occurredAt, timeZone)}</DetailFact>
          ) : null}
          <DetailFact label="Totals">{totalsCopy(transaction)}</DetailFact>
          {transaction.createdAt != null ? <DetailFact label="Created">{timestampLabel(transaction.createdAt, timeZone)}</DetailFact> : null}
          {transaction.updatedAt != null ? <DetailFact label="Updated">{timestampLabel(transaction.updatedAt, timeZone)}</DetailFact> : null}
        </dl>
        {evidence ? (
          <section aria-label="Bank message evidence" className="rounded-lg bg-muted/50 p-3">
            <p className="text-xs text-muted-foreground">Bank message from {evidence.sender}</p>
            <p className="mt-1 whitespace-pre-wrap break-words">{evidence.body}</p>
          </section>
        ) : null}
      </CollapsibleContent>
    </Collapsible>
  );
}

/** Values a person typed in the row editor and did not save, carried into Details. */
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
  tags,
  open,
  onOpenChange,
  onDeleted,
  onRepeat,
}: {
  transaction: Transaction | null;
  /** Unsaved row-editor values that start the form, so opening Details loses no typing. */
  unsaved?: UnsavedRowEdits | null;
  accounts: Account[];
  categories: Category[];
  tags: TransactionTag[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDeleted: () => void;
  /** Starts a schedule from this row. Absent where schedules cannot be made. */
  onRepeat?: (transaction: Transaction) => void;
}) {
  const update = useUpdateTransaction();
  const del = useDeleteTransaction();
  const setTags = useSetTransactionTags();
  const createTag = useCreateTag();
  const recategorise = useRecategorise();
  const categoryGroups = useCategoryGroups();
  const { trackTxnEdit } = useUndo();
  const [date, setDate] = useState("");
  const [payeeName, setPayeeName] = useState("");
  const [accountId, setAccountId] = useState("");
  const currencyOf = (id: string) => accounts.find((account) => account.id === id)?.currencyCode;
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [notes, setNotes] = useState("");
  const [amount, setAmount] = useState("");
  const [direction, setDirection] = useState<Direction>("out");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [baseline, setBaseline] = useState<Transaction | null>(null);
  const [selectedTagIds, setSelectedTagIds] = useState<string[]>([]);
  const [createdTags, setCreatedTags] = useState<TransactionTag[]>([]);
  const payees = usePayees(open);
  const displayedTransactionId = useRef<string | null>(null);
  const capture = useQuery({
    queryKey: ["sms-capture", transaction?.id],
    enabled: open && transaction?.origin === "sms",
    queryFn: () => api.get<{ captures: SmsEvidence[] }>(
      `/api/v1/captures?transactionId=${encodeURIComponent(transaction?.id ?? "")}&status=confirmed&status=linked&limit=1`,
    ),
  });
  // Under the "transactions" prefix so any ledger write refreshes it.
  const detail = useQuery({ ...transactionQuery(transaction?.id ?? null, open), retry: false });
  const cardPayment = detail.data?.cardPayment ?? null;

  const openCurrency = transaction ? currencyOf(transaction.accountId) : undefined;
  // Each open starts from the selected row, including when the user moves from
  // one transaction to another without unmounting this dialog.
  useEffect(() => {
    displayedTransactionId.current = open && transaction ? transaction.id : null;
    if (!open || !transaction) return;

    setDate(unsaved?.date ?? transaction.date);
    setPayeeName(unsaved?.payeeName ?? transaction.payeeName ?? "");
    setAccountId(transaction.accountId);
    setCategoryId(unsaved?.categoryId !== undefined ? unsaved.categoryId : transaction.categoryId);
    setNotes(unsaved?.notes ?? transaction.notes ?? "");
    setAmount(unsaved?.amount ?? amountDraft(transaction.amountCents, openCurrency));
    setDirection(unsaved?.direction ?? directionOf(transaction.amountCents));
    setBaseline(transaction);
    setSelectedTagIds((transaction.tags ?? []).map((tag) => tag.id));
    setCreatedTags([]);
    setSaveError(null);
    setSaved(false);
    setDeleteOpen(false);
    setDeleteError(null);
  }, [open, transaction, unsaved, openCurrency]);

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
  const availableTags = useMemo(() => {
    const byId = new Map<string, TransactionTag>();
    for (const tag of tags) byId.set(tag.id, tag);
    for (const tag of transaction?.tags ?? []) byId.set(tag.id, tag);
    for (const tag of createdTags) byId.set(tag.id, tag);
    return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [createdTags, tags, transaction?.tags]);

  if (!transaction) return null;
  const tagsBusy = setTags.isPending || createTag.isPending;

  const committed = baseline ?? transaction;
  const accountName = (id: string) => accounts.find((account) => account.id === id)?.name ?? "";
  const categoryName = (id: string | null) =>
    id ? categories.find((category) => category.id === id)?.name ?? "Uncategorised" : "Uncategorised";
  const isReconciled = Boolean(committed.reconciled);
  const isTransfer = Boolean(committed.transferGroupId);
  const mutating = update.isPending || del.isPending;
  // Mirrors server ANNOTATION_FIELDS: financial fields freeze on reconcile;
  // notes and tags stay editable, without force.
  const financialFieldsLocked = isReconciled;
  const title = rowTitle(committed, accountName);
  const flow = rowFlow(committed, committed.amountCents);
  const counterpartName = committed.transferAccountId ? accountName(committed.transferAccountId) : "";
  const fromAccount = committed.amountCents < 0 ? accountName(committed.accountId) : counterpartName;
  const toAccount = committed.amountCents < 0 ? counterpartName : accountName(committed.accountId);
  const state = bookkeepingState(committed);
  const summaryParts = [
    formatRegisterDate(committed.date, { day: "numeric", month: "short", year: "numeric" }),
    accountName(committed.accountId) || "Unknown account",
    state === "uncleared" ? BOOKKEEPING_COPY.uncleared.label : BOOKKEEPING_COPY.cleared.label,
    ...(state === "reconciled" ? [BOOKKEEPING_COPY.reconciled.label] : []),
  ];

  const draftPatch = (): TransactionUpdate | null => {
    const currencyCode = currencyOf(accountId);
    const unsignedCents = currencyCode ? parseMajorUnitsIn(amount, currencyCode) : null;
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

  // An explicit correction with relearn repoints this payee's learned rule; a
  // hand-written user rule is never rewritten.
  const fixAndRelearn = () => {
    if (recategorise.isPending) return;
    if (!categoryId) {
      setSaveError("Choose a category first.");
      return;
    }
    setSaveError(null);
    recategorise.mutate(
      { id: transaction.id, categoryId, relearn: true },
      {
        onSuccess: (result) => {
          if (displayedTransactionId.current !== transaction.id) return;
          setBaseline(result.transaction as Transaction);
          setSaved(true);
          toast.add({
            title: result.transaction.payeeName !== null
              ? "Category fixed and relearned."
              : "Category fixed.",
            type: "success",
          });
        },
        onError: (error) =>
          setSaveError(error instanceof Error ? error.message : "Could not relearn. Try again."),
      },
    );
  };

  const saveTags = (nextIds: string[]) => {
    if (setTags.isPending) return;
    const previousIds = selectedTagIds;
    setSelectedTagIds(nextIds);
    setSaveError(null);
    setTags.mutate(
      { id: transaction.id, tagIds: nextIds },
      {
        onSuccess: (result, vars) => {
          if (displayedTransactionId.current !== vars.id) return;
          setSelectedTagIds((result.transaction.tags ?? []).map((tag) => tag.id));
          setBaseline(result.transaction);
          setSaved(true);
        },
        onError: (error, vars) => {
          if (displayedTransactionId.current !== vars.id) return;
          setSelectedTagIds(previousIds);
          setSaveError(error instanceof Error ? error.message : "Could not update tags. Try again.");
        },
      },
    );
  };

  const createTagNamed = async (name: string): Promise<TransactionTag | null> => {
    setSaveError(null);
    try {
      const { tag } = await createTag.mutateAsync({ name });
      setCreatedTags((current) => current.some((item) => item.id === tag.id) ? current : [...current, tag]);
      return tag;
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : "Could not create the tag. Try again.");
      return null;
    }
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

          // Register the undo only for the transaction still on screen, so a
          // stale undo never targets a row the user has moved off.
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
          setAmount(amountDraft(next.amountCents, currencyOf(next.accountId)));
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

  const transferFacts = (
    <>
      <ReadOnlyFact label="From">{fromAccount || "Unknown account"}</ReadOnlyFact>
      <ReadOnlyFact label="To">{toAccount || "Unknown account"}</ReadOnlyFact>
    </>
  );

  const lockedFacts = financialFieldsLocked ? (
    <div className="flex flex-col gap-3">
      <p data-slot="dialog-note" className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Lock className="size-3 shrink-0" aria-hidden="true" />
        {isTransfer ? RECONCILED_LOCK_COPY + RECONCILED_TRANSFER_LEG_COPY : RECONCILED_LOCK_COPY}
      </p>
      <dl data-slot="txn-locked" className="grid grid-cols-2 gap-x-4 gap-y-3">
        <ReadOnlyFact label="Amount"><span className="tabular-nums">{fmtCentsSigned(committed.amountCents)}</span></ReadOnlyFact>
        <ReadOnlyFact label="Date"><span className="tabular-nums">{committed.date}</span></ReadOnlyFact>
        {isTransfer ? transferFacts : (
          <>
            <ReadOnlyFact label="Payee">{committed.payeeName || "None"}</ReadOnlyFact>
            <ReadOnlyFact label="Category">{categoryName(committed.categoryId)}</ReadOnlyFact>
            <ReadOnlyFact label="Account">{accountName(committed.accountId) || "Unknown account"}</ReadOnlyFact>
          </>
        )}
      </dl>
    </div>
  ) : undefined;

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
            <div className="flex items-start justify-between gap-4">
              <div className="flex min-w-0 flex-col gap-1.5">
                <DialogTitle id="txn-dialog-title" className="line-clamp-2 leading-snug break-words">{title}</DialogTitle>
                <DialogDescription
                  id="txn-dialog-summary"
                  className="overflow-hidden text-xs tabular-nums"
                >
                  {/* Each part leads with "·" and the row is pulled left under a
                      clip, so a wrap never leaves a dangling separator. */}
                  <span className="-ml-4 flex flex-wrap items-center">
                    {summaryParts.map((part) => (
                      <span key={part} className="inline-flex items-center gap-1 whitespace-nowrap before:w-3 before:text-center before:content-['·']">
                        {part === BOOKKEEPING_COPY.reconciled.label ? <Lock className="size-3" aria-hidden="true" /> : null}
                        {part}
                      </span>
                    ))}
                  </span>
                </DialogDescription>
                {state === "reconciled" ? null : (
                  <Button type="button" variant="ghost" size="xs" className="-ml-2 self-start text-muted-foreground"
                    disabled={update.isPending} onClick={toggleCleared}>
                    {state === "cleared" ? "Mark uncleared" : "Mark cleared"}
                  </Button>
                )}
              </div>
              <RowAmount cents={committed.amountCents} flow={flow} className="shrink-0 text-xl leading-snug"
                currency={accounts.find((account) => account.id === committed.accountId)?.currencyCode} />
            </div>
            {cardPayment && !isTransfer && !isReconciled ? (
              <CardPaymentAction key={committed.id} transaction={committed} hint={cardPayment} accounts={accounts} onConverted={(next) => {
                if (displayedTransactionId.current !== next.id) return;
                setBaseline(next);
                toast.add({ title: "Changed to a transfer.", type: "success" });
              }} />
            ) : null}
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
                  remember: committed.payeeName
                    ? { payeeName: committed.payeeName, onClick: fixAndRelearn, disabled: recategorise.isPending }
                    : null,
                  accountId,
                  onAccountChange: (id) => { changed(); if (id) setAccountId(id); },
                  accounts: accountOptions,
                }}
                locked={lockedFacts}
                notes={notes}
                onNotesChange={(value) => { changed(); setNotes(value); }}
                // Tags are annotation, not money, so a reconciled row stays taggable.
                tags={{ available: availableTags, selectedIds: selectedTagIds, onChange: saveTags, onCreate: createTagNamed, busy: tagsBusy }}
              />

              {/* An annotation, so a reconciled row keeps it editable. */}
              <OriginalPrice transaction={committed} onSaved={(next) => setBaseline({ ...committed, ...next })} />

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
                <SourceDetails
                  transaction={committed}
                  evidence={transaction.origin === "sms" ? capture.data?.captures[0] : undefined}
                />
              </div>
            </div>
            <DialogFooter className="flex-row items-center justify-between border-t px-6 py-3 sm:justify-between">
              <div className="flex items-center gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  className="text-destructive"
                  disabled={isReconciled || mutating}
                  onClick={() => {
                    setDeleteError(null);
                    setDeleteOpen(true);
                  }}
                >
                  <Trash2 data-icon="inline-start" aria-hidden="true" /> Delete
                </Button>
                {onRepeat && !isTransfer ? (
                  <Button type="button" variant="ghost" disabled={mutating} onClick={() => onRepeat(committed)}>
                    <Repeat data-icon="inline-start" aria-hidden="true" /> Repeat
                  </Button>
                ) : null}
              </div>
              <div className="flex items-center gap-2">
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
