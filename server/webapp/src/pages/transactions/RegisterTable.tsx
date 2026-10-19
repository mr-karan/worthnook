import { Fragment, memo, useCallback, useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { CircleAlert, Lock, PanelRightOpen } from "lucide-react";

import { useHouseholdToday } from "@/api/householdToday";
import { usePayees } from "@/api/payees";
import { recurrenceCadenceLabel } from "@/api/recurrences";
import type { UpcomingOccurrence } from "@/api/reports_recurring";
import { useCreateTag, useTags } from "@/api/tags";
import { transactionQuery, useSetTransactionTags, useUpdateTransaction } from "@/api/transactions";
import { CategoryPicker } from "@/components/CategoryPicker";
import { DateField } from "@/components/DateField";
import { PayeeCombobox, TagPicker } from "@/components/TransactionFields";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { fmtOther, formatMajorUnitsIn, parseMajorUnitsIn } from "@/lib/money";
import type { Transaction, TransactionTag } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useUndo } from "@/undo/UndoProvider";

import { CategoryCell } from "./CategoryCell";
import { formatRegisterDate, type CatGroup, type DisplayRow, type RegisterBlock } from "./filters";
import { splitNoteTags } from "./noteTags";
import {
  ABOVE_ROW,
  PeriodHeading,
  RowAmount,
  RowFlags,
  RowState,
  TransactionTagChips,
  UpcomingToggle,
  rowFlow,
  rowTitle,
  type SelectionApi,
} from "./RegisterList";
import { inversePatch, rowPatch } from "./rowPatch";
import type { UnsavedRowEdits } from "./TransactionDetailDialog";

// Wide-screen register with fixed columns, edited in place. Phones use RegisterList.

/** The columns in order. One grid template on the table sizes them, and every
 *  row is a subgrid of it, so the Amount column fits its widest figure. */
type Column = "date" | "payee" | "category" | "notes" | "account" | "amount";
const COLUMN_ORDER: readonly Column[] = ["date", "payee", "category", "notes", "account", "amount"];

const HEAD = "text-xs font-semibold uppercase tracking-[0.06em] text-muted-foreground";
const CELL = "flex min-w-0 items-center px-2";
const MONEY_CELL = "justify-end gap-1.5 text-right tabular-nums";
/** A row spans the table and takes its columns from it. */
const ROW = "col-span-full grid grid-cols-subgrid";

/** "16 Oct", with the year only outside the household's current year. */
function registerDate(date: string, thisYear: string | null): string {
  return formatRegisterDate(date, { day: "numeric", month: "short", year: thisYear && date.startsWith(thisYear) ? undefined : "numeric" });
}

function gridTemplate(showAccount: boolean): string {
  return showAccount
    ? "grid-cols-[2.5rem_9.5rem_minmax(8rem,1.2fr)_minmax(7rem,1fr)_minmax(0,2fr)_minmax(5rem,0.8fr)_minmax(9rem,max-content)]"
    : "grid-cols-[2.5rem_9.5rem_minmax(8rem,1.2fr)_minmax(7rem,1fr)_minmax(0,2fr)_minmax(9rem,max-content)]";
}

export function RegisterTable({
  blocks,
  categoryGroups,
  categoryName,
  accountName,
  accountCurrency,
  showAccount,
  entryCount,
  upcoming,
  selection,
  onTransactionDetails,
  onUpcomingDetails,
  onTagFilter,
}: {
  blocks: RegisterBlock[];
  categoryGroups: CatGroup[];
  categoryName: (id: string | null) => string | null;
  accountName: (id: string) => string;
  /** The account's currency code, or null before accounts load (the plan currency is shown). */
  accountCurrency: (id: string) => string | null;
  /** False when Activity shows one account: every row would repeat its name. */
  showAccount: boolean;
  entryCount: number;
  upcoming?: UpcomingOccurrence[];
  selection: SelectionApi;
  onTransactionDetails: (transaction: Transaction, unsaved?: UnsavedRowEdits) => void;
  onUpcomingDetails?: (recurrenceId: string) => void;
  /** Filters Activity by a tag; without it tag chips are plain labels. */
  onTagFilter?: (tag: TransactionTag) => void;
}) {
  const thisYear = useHouseholdToday().today?.slice(0, 4) ?? null;
  const [editing, setEditing] = useState<{ id: string; focus: Column } | null>(null);
  const [upcomingOpen, setUpcomingOpen] = useState(false);
  const tableRef = useRef<HTMLDivElement>(null);

  const rows = blocks.flatMap((b) => (b.kind === "day" ? b.group.rows : []));
  const selectableIds = rows.map((r) => r.txn.id);
  const allSelected = selectableIds.length > 0 && selectableIds.every((id) => selection.isSelected(id));
  const hasUpcoming = !!upcoming && upcoming.length > 0;

  const startEdit = useCallback((id: string, focus: Column) => setEditing({ id, focus }), []);
  // Return focus to the edited row so a keyboard user carries on from there.
  const stopEdit = useCallback((id: string) => {
    setEditing(null);
    requestAnimationFrame(() => {
      tableRef.current?.querySelector<HTMLElement>(`[data-row-id="${CSS.escape(id)}"] [data-row-open]`)?.focus();
    });
  }, []);

  return (
    <div ref={tableRef} role="table" aria-label="Register"
      className={cn("grid w-full min-w-0 text-sm", gridTemplate(showAccount))}>
      {/* A filled header band instead of a heavy rule. */}
      <div role="row" className={cn(ROW, "h-8 items-center rounded-md bg-muted")}>
        <span role="columnheader" className={cn(CELL, "justify-center")}>
          {selectableIds.length > 0 ? <Checkbox checked={allSelected}
            onCheckedChange={() => selection.setMany(selectableIds, !allSelected)}
            aria-label={allSelected ? "Clear all" : "Select all"} /> : <span className="sr-only">Select</span>}
        </span>
        <span role="columnheader" className={cn(CELL, HEAD)}>Date</span>
        <span role="columnheader" className={cn(CELL, HEAD)}>Payee</span>
        <span role="columnheader" className={cn(CELL, HEAD)}>Category</span>
        <span role="columnheader" className={cn(CELL, HEAD)}>Notes</span>
        {showAccount ? <span role="columnheader" className={cn(CELL, HEAD)}>Account</span> : null}
        <span role="columnheader" className={cn(CELL, HEAD, "justify-end")}>Amount</span>
      </div>
      <p className="sr-only col-span-full" role="status">{entryCount} {entryCount === 1 ? "transaction" : "transactions"}</p>

      {hasUpcoming ? (
        <div role="rowgroup" aria-label="Upcoming" className={ROW}>
          <div role="row" className="col-span-full border-b px-2 py-1.5">
            <span role="cell"><UpcomingToggle count={upcoming.length} open={upcomingOpen} onToggle={() => setUpcomingOpen((open) => !open)} /></span>
          </div>
          {upcomingOpen ? upcoming.map((o) => (
            <UpcomingTableRow key={`up-${o.recurrenceId}-${o.date}`} occurrence={o} thisYear={thisYear}
              categoryName={categoryName} accountName={accountName} accountCurrency={accountCurrency}
              showAccount={showAccount} onOpen={onUpcomingDetails} />
          )) : null}
        </div>
      ) : null}

      {blocks.map((b) => b.kind === "day" ? (
        <Fragment key={b.group.date}>
          {b.group.rows.map((r) => editing?.id === r.txn.id ? (
            <RowEditor key={r.txn.id} row={r} thisYear={thisYear} focus={editing.focus}
              categoryGroups={categoryGroups} categoryName={categoryName} accountName={accountName}
              accountCurrency={accountCurrency} showAccount={showAccount}
              onDone={() => stopEdit(r.txn.id)} onDetails={(unsaved) => { setEditing(null); onTransactionDetails(r.txn, unsaved); }} />
          ) : (
            <TableRow key={r.txn.id} row={r} thisYear={thisYear}
              categoryGroups={categoryGroups} categoryName={categoryName} accountName={accountName}
              accountCurrency={accountCurrency} showAccount={showAccount}
              selected={selection.isSelected(r.txn.id)} onToggle={selection.toggle}
              onEdit={startEdit} onTagFilter={onTagFilter} />
          ))}
        </Fragment>
      ) : (
        <div key={`${b.kind}-${b.key}`} role="row" className="col-span-full">
          <span role="cell" className="block">
            <PeriodHeading kind={b.kind} periodKey={b.key} netCents={b.netCents} level={b.kind === "month" && blocks.some((x) => x.kind === "year") ? 4 : 3} />
          </span>
        </div>
      ))}
    </div>
  );
}

type TableRowProps = {
  row: DisplayRow;
  thisYear: string | null;
  categoryGroups: CatGroup[];
  categoryName: (id: string | null) => string | null;
  accountName: (id: string) => string;
  accountCurrency: (id: string) => string | null;
  showAccount: boolean;
  selected: boolean;
  onToggle: (id: string) => void;
  onEdit: (id: string, focus: Column) => void;
  onTagFilter?: (tag: TransactionTag) => void;
};

/** A click on the row's own text starts the edit in the column under the
 *  pointer. A click on a control, or inside a popover the row opened, belongs
 *  to that control: React bubbles portal events through the row. */
function columnUnder(event: MouseEvent<HTMLElement>): Column | null {
  const target = event.target as HTMLElement;
  if (!event.currentTarget.contains(target)) return null;
  if (target.closest("button, a, input, [role=checkbox], [role=combobox]") && !target.closest("[data-row-open]")) return null;
  const column = target.closest<HTMLElement>("[data-col]")?.dataset.col;
  return COLUMN_ORDER.find((name) => name === column) ?? "payee";
}

const TableRow = memo(function TableRow({
  row, thisYear, categoryGroups, categoryName, accountName, accountCurrency, showAccount, selected, onToggle, onEdit,
  onTagFilter,
}: TableRowProps) {
  const txn = row.txn;
  const title = rowTitle(txn, accountName);
  const isTransfer = !!txn.transferGroupId;
  return (
    <div role="row" data-row-id={txn.id} data-selected={selected || undefined}
      onClick={(event) => { const column = columnUnder(event); if (column) onEdit(txn.id, column); }}
      className={cn(ROW, "group/row min-h-9 cursor-default items-center border-b border-border py-0.5 hover:bg-muted/50",
        selected && "bg-accent/60 hover:bg-accent/60")}>
      <span role="cell" className={cn(CELL, "justify-center")}>
        <Checkbox checked={selected} onCheckedChange={() => onToggle(txn.id)} aria-label={`Select ${title}`} />
      </span>
      <span role="cell" data-col="date" className={cn(CELL, "tabular-nums text-muted-foreground")}>
        <time dateTime={txn.date}>{registerDate(txn.date, thisYear)}</time>
      </span>
      <span role="cell" data-col="payee" className={cn(CELL, "gap-1.5")}>
        {/* The row's keyboard way in. Enter or a click opens the edit here. */}
        <button type="button" data-row-open aria-label={`Edit ${title}`}
          onClick={(event) => { event.stopPropagation(); onEdit(txn.id, "payee"); }}
          className="min-w-0 truncate rounded-sm text-left font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring">
          {title}
        </button>
        <RowFlags row={row} showReconciled={false} />
      </span>
      <span role="cell" data-col="category" className={cn(CELL, "[&_button]:text-sm")}>
        {isTransfer ? <span className="text-muted-foreground" title="Transfer between your accounts. Not spending or income.">Transfer</span> : (
          <span className={cn(ABOVE_ROW, "max-w-full")}>
            <CategoryCell transactionId={txn.id} categoryId={txn.categoryId}
              categoryName={categoryName(txn.categoryId)} groups={categoryGroups} />
          </span>
        )}
      </span>
      <span role="cell" data-col="notes" className={cn(CELL, "gap-1.5 overflow-hidden text-xs text-muted-foreground [&_[role=group]]:flex-nowrap")}>
        {txn.notes ? <span className="truncate text-sm" title={txn.notes}>{txn.notes}</span> : null}
        {txn.originalCurrency && typeof txn.originalAmountCents === "number"
          ? <span className="shrink-0 tabular-nums">{fmtOther(txn.originalAmountCents, txn.originalCurrency)}</span> : null}
        <TransactionTagChips tags={txn.tags} onTagFilter={onTagFilter} />
        <RowTagAdder transaction={txn} title={title} />
      </span>
      {showAccount ? <span role="cell" data-col="account" className={cn(CELL, "text-muted-foreground")}>
        <span className="truncate">{accountName(txn.accountId)}</span>
      </span> : null}
      <span role="cell" data-col="amount" className={cn(CELL, MONEY_CELL)}>
        <RowAmount cents={row.displayCents} flow={rowFlow(txn, row.displayCents)} currency={accountCurrency(txn.accountId)}
          className="font-medium" />
        <RowState transaction={txn} />
      </span>
    </div>
  );
});

/** "+ tag" on row hover or focus. It reads the row's revision when it opens
 *  and writes the whole tag set with it, so a change made meanwhile is refused. */
function RowTagAdder({ transaction, title }: { transaction: Transaction; title: string }) {
  const [open, setOpen] = useState(false);
  const tags = useTags(open);
  const detail = useQuery({ ...transactionQuery(transaction.id, open), retry: false });
  const setTags = useSetTransactionTags();
  const createTag = useCreateTag();
  const current = detail.data?.transaction.tags ?? transaction.tags ?? [];
  const selectedIds = current.map((tag) => tag.id);
  const available = [...(tags.data ?? [])];
  for (const tag of current) if (!available.some((item) => item.id === tag.id)) available.push(tag);

  const fail = (error: unknown, fallback: string) =>
    toast.add({ title: error instanceof Error ? error.message : fallback, type: "error" });

  const onChange = (tagIds: string[]) => {
    const revision = detail.data?.revision;
    if (revision === undefined) return fail(null, "Still reading this transaction. Try again.");
    setTags.mutate({ id: transaction.id, tagIds, revision }, { onError: (error) => fail(error, "Could not update tags. Try again.") });
  };
  const onCreate = async (name: string): Promise<TransactionTag | null> => {
    try {
      return (await createTag.mutateAsync({ name })).tag;
    } catch (error) {
      fail(error, "Could not create the tag. Try again.");
      return null;
    }
  };

  return (
    <span className={cn(ABOVE_ROW, "shrink-0")}>
      <TagPicker control={{ available, selectedIds, onChange, onCreate, busy: setTags.isPending || createTag.isPending }}
        label="tag" ariaLabel={`Add tag to ${title}`} onOpenChange={setOpen}
        triggerClassName={cn("h-5 border-dashed px-1.5 text-xs font-normal text-muted-foreground",
          "opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100 focus-visible:opacity-100",
          open && "opacity-100")} />
    </span>
  );
}

type Sign = "out" | "in";

/** Outflow or Inflow, so a person never types a minus sign. */
function SignToggle({ sign, onSignChange }: { sign: Sign; onSignChange: (sign: Sign) => void }) {
  return (
    <ToggleGroup aria-label="Direction" size="sm" spacing={0} value={[sign]} className="w-full"
      onValueChange={(next) => { if (next[0] === "out" || next[0] === "in") onSignChange(next[0]); }}>
      {(["out", "in"] as const).map((item) => (
        <ToggleGroupItem key={item} value={item} aria-pressed={sign === item}
          className="h-6 flex-1 px-1 text-xs text-muted-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs">
          {item === "out" ? "Outflow" : "Inflow"}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

/** Saves with the row's revision as If-Match, so a row changed since the edit
 *  opened is refused instead of overwritten. */
function RowEditor({ row, thisYear, focus, categoryGroups, categoryName, accountName, accountCurrency, showAccount, onDone, onDetails }: {
  row: DisplayRow;
  thisYear: string | null;
  focus: Column;
  categoryGroups: CatGroup[];
  categoryName: (id: string | null) => string | null;
  accountName: (id: string) => string;
  accountCurrency: (id: string) => string | null;
  showAccount: boolean;
  onDone: () => void;
  onDetails: (unsaved: UnsavedRowEdits) => void;
}) {
  const committed = row.txn;
  const locked = Boolean(committed.reconciled);
  const isTransfer = Boolean(committed.transferGroupId);
  const currency = accountCurrency(committed.accountId);
  const editable = new Set(committed.editableFields);
  const canEdit: Record<Column, boolean> = {
    date: editable.has("date"),
    payee: editable.has("payeeName"),
    category: editable.has("categoryId"),
    notes: editable.has("notes"),
    account: false,
    amount: editable.has("amountCents"),
  };
  const update = useUpdateTransaction();
  const setTags = useSetTransactionTags();
  const createTag = useCreateTag();
  const tags = useTags(canEdit.notes);
  const [busy, setBusy] = useState(false);
  const detail = useQuery({ ...transactionQuery(committed.id), retry: false });
  const payees = usePayees(canEdit.payee);
  const { trackTxnEdit } = useUndo();
  const formRef = useRef<HTMLFormElement>(null);

  const [date, setDate] = useState(committed.date);
  const [payeeName, setPayeeName] = useState(committed.payeeName ?? "");
  const [categoryId, setCategoryId] = useState(committed.categoryId);
  const [notes, setNotes] = useState(committed.notes ?? "");
  const [sign, setSign] = useState<Sign>(committed.amountCents > 0 ? "in" : "out");
  const [initialAmount] = useState(
    committed.amountCents === 0 || currency === null ? "" : formatMajorUnitsIn(Math.abs(committed.amountCents), currency),
  );
  const [amount, setAmount] = useState(initialAmount);
  const [error, setError] = useState<string | null>(null);

  const focusField = canEdit[focus] ? focus : COLUMN_ORDER.find((column) => canEdit[column]);
  useEffect(() => {
    const root = formRef.current;
    const target = root?.querySelector<HTMLElement>(`[data-edit="${focusField}"] input, [data-edit="${focusField}"] button`)
      ?? root?.querySelector<HTMLElement>("input");
    target?.focus();
  }, [focusField]);

  const signedAmount = (): number | null => {
    const unsigned = currency === null ? null : parseMajorUnitsIn(amount, currency);
    return unsigned === null ? null : sign === "out" ? -unsigned : unsigned;
  };

  /** Existing tags by name, ignoring case; the server answers a create of a known name with that tag. */
  const resolveTagIds = async (names: string[]): Promise<string[]> => {
    const ids: string[] = [];
    for (const name of names) {
      const known = (tags.data ?? []).find((tag) => tag.name.toLowerCase() === name.toLowerCase());
      ids.push(known ? known.id : (await createTag.mutateAsync({ name })).tag.id);
    }
    return ids;
  };

  const save = async () => {
    if (busy) return;
    if (!date) return setError("Choose a date.");
    if (canEdit.amount && currency === null) return setError("Still reading the account. Try again.");
    const parsed = canEdit.notes ? splitNoteTags(notes) : { notes, tagNames: [] };
    const patch = rowPatch(committed, { date, payeeName, accountId: committed.accountId, categoryId, notes: parsed.notes, amountCents: signedAmount() });
    if (patch === null) return setError("Enter an amount.");
    if (Object.keys(patch).length === 0 && parsed.tagNames.length === 0) return onDone();
    let revision = detail.data?.revision;
    if (revision === undefined) return setError("Still reading this transaction. Try again.");
    setError(null);
    setBusy(true);
    try {
      if (parsed.tagNames.length > 0) {
        const currentIds = (detail.data?.transaction.tags ?? []).map((tag) => tag.id);
        const nextIds = [...new Set([...currentIds, ...await resolveTagIds(parsed.tagNames)])];
        if (nextIds.length !== currentIds.length) {
          revision = (await setTags.mutateAsync({ id: committed.id, tagIds: nextIds, revision })).revision;
        }
      }
      if (Object.keys(patch).length > 0) {
        await update.mutateAsync({ id: committed.id, patch, revision });
        trackTxnEdit({ transactionId: committed.id, previousPatch: inversePatch(committed, patch), label: "Changes saved" });
      }
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save. Try again.");
    } finally {
      setBusy(false);
    }
  };

  /** Only what the person changed, so Details reads every other value from the stored row. */
  const unsavedEdits = (): UnsavedRowEdits => ({
    ...(date !== committed.date ? { date } : {}),
    ...(payeeName !== (committed.payeeName ?? "") ? { payeeName } : {}),
    ...(categoryId !== committed.categoryId ? { categoryId } : {}),
    ...(notes !== (committed.notes ?? "") ? { notes } : {}),
    ...(amount !== initialAmount || sign !== (committed.amountCents > 0 ? "in" : "out") ? { amount, direction: sign } : {}),
  });

  const onKeyDown = (event: KeyboardEvent<HTMLFormElement>) => {
    if (event.key !== "Escape") return;
    const target = event.target as HTMLElement;
    // An open list inside the row takes Escape first, and a popover that is
    // portaled out of the row is not the row's to close.
    if (!formRef.current?.contains(target) || target.getAttribute("aria-expanded") === "true") return;
    event.preventDefault();
    onDone();
  };

  const title = rowTitle(committed, accountName);
  const lockedText = (content: ReactNode) => (
    <span className="flex min-w-0 items-center gap-1 truncate text-muted-foreground">{content}</span>
  );

  return (
    <form ref={formRef} role="row" data-row-id={committed.id} data-editing aria-label={`Editing ${title}`}
      onKeyDown={onKeyDown} onSubmit={(event) => { event.preventDefault(); void save(); }}
      className={cn(ROW, "border-b border-border bg-primary/5")}>
      <div className={cn(ROW, "items-center py-1.5")}>
        <span role="cell" className={cn(CELL, "justify-center")}>
          {locked ? <Lock className="size-3.5 text-muted-foreground" aria-hidden="true" /> : null}
        </span>
        <span role="cell" data-edit="date" className={CELL}>
          {!canEdit.date ? lockedText(<time className="tabular-nums" dateTime={committed.date}>{registerDate(committed.date, thisYear)}</time>) : (
            <DateField id={`edit-${committed.id}-date`} aria-label="Date" value={date} required
              onValueChange={(value) => { setError(null); setDate(value); }} />
          )}
        </span>
        <span role="cell" data-edit="payee" className={CELL}>
          {!canEdit.payee ? lockedText(title) : (
            <span className="w-full">
              <label htmlFor={`edit-${committed.id}-payee`} className="sr-only">Payee</label>
              <PayeeCombobox id={`edit-${committed.id}-payee`} value={payeeName}
                onChange={(value) => { setError(null); setPayeeName(value); }}
                options={(payees.data ?? []).map((payee) => payee.name)} />
            </span>
          )}
        </span>
        <span role="cell" data-edit="category" className={CELL}>
          {isTransfer ? lockedText("Transfer") : !canEdit.category ? lockedText(categoryName(committed.categoryId) ?? "Uncategorised") : (
            <CategoryPicker value={categoryId} groups={categoryGroups}
              onChange={(id) => { setError(null); setCategoryId(id); }}
              trigger={<Button type="button" variant="outline" size="sm" aria-label={`Category, ${categoryName(categoryId) ?? "Uncategorised"}`}
                className="w-full justify-start truncate border-control-border bg-card font-normal" />} />
          )}
        </span>
        <span role="cell" data-edit="notes" className={CELL}>
          {!canEdit.notes ? lockedText(committed.notes ?? "") : (
            <Input aria-label="Notes" value={notes} placeholder="Notes. Type #name to add a tag"
              onChange={(event) => { setError(null); setNotes(event.target.value); }} />
          )}
        </span>
        {showAccount ? <span role="cell" className={CELL}>{lockedText(accountName(committed.accountId))}</span> : null}
        <span role="cell" data-edit="amount" className={cn(CELL, "justify-end")}>
          {!canEdit.amount ? (
            <RowAmount cents={committed.amountCents} flow={rowFlow(committed, committed.amountCents)} currency={currency}
              className="font-medium text-muted-foreground" />
          ) : (
            <span className="flex w-32 flex-col gap-1">
              <Input aria-label="Amount" inputMode="decimal" value={amount} className="text-right tabular-nums"
                onFocus={(event) => event.currentTarget.select()}
                onChange={(event) => { setError(null); setAmount(event.target.value); }} />
              <SignToggle sign={sign} onSignChange={(next) => { setError(null); setSign(next); }} />
            </span>
          )}
        </span>
      </div>
      <div className="col-span-full flex flex-wrap items-center justify-between gap-2 px-2 pb-2">
        <div className="flex min-w-0 items-center gap-3 pl-[2.5rem] text-xs text-muted-foreground">
          <Button type="button" variant="ghost" size="xs" onClick={() => onDetails(unsavedEdits())} disabled={busy}>
            <PanelRightOpen data-icon="inline-start" aria-hidden="true" />
            Details
          </Button>
          {locked ? <span className="flex items-center gap-1"><Lock className="size-3" aria-hidden="true" />Reconciled. You can change the notes only.</span> : null}
          {error ? (
            <span role="alert" className="flex items-center gap-1 text-destructive">
              <CircleAlert className="size-3.5" aria-hidden="true" />{error}
            </span>
          ) : null}
        </div>
        <div className="flex items-center gap-2">
          <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={onDone}>Cancel</Button>
          <Button type="submit" size="sm" disabled={busy}>{busy ? "Saving…" : "Save"}</Button>
        </div>
      </div>
    </form>
  );
}

/** A projected recurrence posting: muted, never a transaction. Opening it edits the schedule. */
function UpcomingTableRow({ occurrence, thisYear, categoryName, accountName, accountCurrency, showAccount, onOpen }: {
  occurrence: UpcomingOccurrence;
  thisYear: string | null;
  categoryName: (id: string | null) => string | null;
  accountName: (id: string) => string;
  accountCurrency: (id: string) => string | null;
  showAccount: boolean;
  onOpen?: (recurrenceId: string) => void;
}) {
  const payee = occurrence.payeeName || "Unknown";
  return (
    <div role="row" aria-label={`Scheduled · posts on ${occurrence.date}`}
      className={cn(ROW, "min-h-9 items-center border-b border-border py-0.5 text-muted-foreground")}>
      <span role="cell" />
      <span role="cell" className={cn(CELL, "tabular-nums")}>
        <time dateTime={occurrence.date}>{registerDate(occurrence.date, thisYear)}</time>
      </span>
      <span role="cell" className={cn(CELL, "gap-2")}>
        {onOpen ? (
          <button type="button" aria-label={`Edit schedule for ${payee}`} onClick={() => onOpen(occurrence.recurrenceId)}
            className="min-w-0 truncate rounded-sm text-left outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
            {payee}
          </button>
        ) : <span className="truncate">{payee}</span>}
        <Badge variant="outline">Scheduled</Badge>
      </span>
      <span role="cell" className={CELL}><span className="truncate">{categoryName(occurrence.categoryId) ?? "Uncategorised"}</span></span>
      <span role="cell" className={cn(CELL, "gap-1.5")}>
        <span className="shrink-0">{recurrenceCadenceLabel(occurrence)}</span>
        {occurrence.notes ? <span className="truncate">{occurrence.notes}</span> : null}
      </span>
      {showAccount ? <span role="cell" className={CELL}><span className="truncate">{accountName(occurrence.accountId)}</span></span> : null}
      <span role="cell" className={cn(CELL, MONEY_CELL)}>
        <RowAmount cents={occurrence.amountCents} flow={occurrence.amountCents > 0 ? "in" : "out"}
          currency={accountCurrency(occurrence.accountId)} className="font-normal text-muted-foreground" />
      </span>
    </div>
  );
}
