import { Fragment, memo, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { CircleAlert, PanelRightOpen } from "lucide-react";

import { ConflictDialog } from "@/components/ConflictDialog";
import { AmountPreview } from "@/components/AmountPreview";
import { MoneyColumns } from "@/components/Figure";
import { useBootstrap } from "@/api/ledger";
import { usePayees } from "@/api/payees";
import { useUpdateTransaction } from "@/api/transactions";
import { accountLogo, BrandLogo, payeeLogo } from "@/components/BrandLogo";
import { CategoryMark } from "@/components/CategoryMark";
import { CategoryPicker } from "@/components/CategoryPicker";
import { DateField } from "@/components/DateField";
import { PayeeCombobox } from "@/components/TransactionFields";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { api, ApiError } from "@/lib/api";
import { changedElsewhere, changesText, clashes, conflictTitle } from "@/lib/conflict";
import { currencyMinorDigits, formatMajorUnits, majorUnitErrorText, moneyColumn, parseMajorUnits, readMajorUnits } from "@/lib/money";
import type { Transaction } from "@/lib/types";
import { cn } from "cn";
import { useUndo } from "@/undo/UndoProvider";

import { CategoryCell } from "./CategoryCell";
import { formatRegisterDate, type CatGroup, type RegisterBlock } from "./filters";
import {
  ABOVE_ROW,
  PeriodHeading,
  RowAmount,
  RowState,
  rowDescription,
  RowTags,
  rowFlow,
  rowTitle,
  type SelectionApi,
} from "./RegisterList";
import { editableFields, inversePatch, rowPatch } from "./rowPatch";
import type { UnsavedRowEdits } from "./TransactionDetailDialog";

type Column = "date" | "payee" | "category" | "notes" | "account" | "amount";
const COLUMN_ORDER: readonly Column[] = ["date", "payee", "category", "notes", "account", "amount"];

const CELL = "flex min-w-0 items-center px-2";
const MONEY_CELL = "justify-end gap-1.5 text-end tabular-nums";
const ROW = "col-span-full grid grid-cols-subgrid";

function registerDate(date: string, thisYear: string | null): string {
  return formatRegisterDate(date, { day: "numeric", month: "short", year: thisYear && date.startsWith(thisYear) ? undefined : "numeric" });
}

function gridTemplate(showAccount: boolean): string {
  return showAccount
    ? "grid-cols-[2.5rem_9rem_minmax(8rem,1.45fr)_minmax(7rem,1.15fr)_minmax(0,1fr)_minmax(7rem,1fr)_minmax(9rem,max-content)]"
    : "grid-cols-[2.5rem_9rem_minmax(8rem,1.45fr)_minmax(7rem,1.15fr)_minmax(0,1fr)_minmax(9rem,max-content)]";
}

export function RegisterTable({
  blocks,
  categoryGroups,
  categoryName,
  accountName,
  showAccount,
  entryCount,
  selection,
  onTransactionDetails,
}: {
  blocks: RegisterBlock[];
  categoryGroups: CatGroup[];
  categoryName: (id: string | null) => string | null;
  accountName: (id: string) => string;
  showAccount: boolean;
  entryCount: number;
  selection: SelectionApi;
  onTransactionDetails: (transaction: Transaction, unsaved?: UnsavedRowEdits) => void;
}) {
  const thisYear = useBootstrap().data?.today?.slice(0, 4) ?? null;
  type Editor = { id: string; focus: Column };
  const [editing, setEditing] = useState<Editor | null>(null);
  const active = useRef<Editor | null>(null);
  const tableRef = useRef<HTMLDivElement>(null);

  const rows = blocks.flatMap((b) => (b.kind === "day" ? b.group.rows : []));
  const amount = moneyColumn(rows.map(row => row.amountCents));
  const columns = useMemo(() => ({ amount }), [amount]);
  const selectableIds = rows.filter((r) => !r.transferGroupId).map((r) => r.id);
  const allSelected = selectableIds.length > 0 && selectableIds.every((id) => selection.isSelected(id));

  const startEdit = useCallback((id: string, focus: Column) => {
    active.current = { id, focus };
    setEditing(active.current);
  }, []);
  const stopEdit = useCallback((editor: Editor) => {
    if (active.current !== editor) return;
    active.current = null;
    setEditing(null);
    requestAnimationFrame(() => {
      if (active.current) return;
      const { id } = editor;
      tableRef.current?.querySelector<HTMLElement>(`[data-row-id="${CSS.escape(id)}"] [data-row-open]`)?.focus();
    });
  }, []);

  // The row being edited can be deleted elsewhere, and its editor goes with it.
  useEffect(() => {
    if (!editing || rows.some((row) => row.id === editing.id)) return;
    active.current = null;
    setEditing(null);
    api.get(`/api/v1/transactions/${encodeURIComponent(editing.id)}`).catch((error: unknown) => {
      if (error instanceof ApiError && error.status === 404) toast.add({ title: error.message, type: "error" });
    });
  }, [editing, rows]);

  return (
    <MoneyColumns value={columns}>
    <p className="sr-only" role="status">{entryCount} {entryCount === 1 ? "transaction" : "transactions"}</p>
    <div ref={tableRef} role="table" aria-label="Register"
      className={cn("grid w-full min-w-0 overflow-clip surface px-2 pb-1 text-sm shadow-xs dark:shadow-none", gridTemplate(showAccount))}>
      <div role="row" className={cn(ROW, "h-11 items-center border-b")}>
        <span role="columnheader" className={cn(CELL, "justify-center")}>
          {selectableIds.length > 0 ? <Checkbox checked={allSelected}
            onCheckedChange={() => selection.setMany(selectableIds, !allSelected)}
            aria-label="Select all" /> : <span className="sr-only">Select</span>}
        </span>
        <span role="columnheader" className={cn(CELL, "column-head")}>Date</span>
        <span role="columnheader" className={cn(CELL, "column-head")}>Payee</span>
        <span role="columnheader" className={cn(CELL, "column-head")}>Category</span>
        <span role="columnheader" className={cn(CELL, "column-head")}>Notes</span>
        {showAccount ? <span role="columnheader" className={cn(CELL, "column-head")}>Account</span> : null}
        <span role="columnheader" className={cn(CELL, "column-head", "justify-end pe-7.5")}>Amount</span>
      </div>

      {blocks.map((b) => b.kind === "day" ? (
        <Fragment key={b.group.date}>
          {b.group.rows.map((r) => editing?.id === r.id ? (
            <RowEditor key={r.id} row={r} thisYear={thisYear} focus={editing.focus}
              categoryGroups={categoryGroups} categoryName={categoryName} accountName={accountName}
              showAccount={showAccount}
              onDone={() => stopEdit(editing)} onDetails={(unsaved) => { active.current = null; setEditing(null); onTransactionDetails(r, unsaved); }} />
          ) : (
            <TableRow key={r.id} row={r} thisYear={thisYear}
              categoryGroups={categoryGroups} categoryName={categoryName} accountName={accountName}
              showAccount={showAccount}
              selected={selection.isSelected(r.id)} onToggle={selection.toggle}
              onEdit={startEdit} />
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
    </MoneyColumns>
  );
}

type TableRowProps = {
  row: Transaction;
  thisYear: string | null;
  categoryGroups: CatGroup[];
  categoryName: (id: string | null) => string | null;
  accountName: (id: string) => string;
  showAccount: boolean;
  selected: boolean;
  onToggle: (id: string) => void;
  onEdit: (id: string, focus: Column) => void;
};

/** React bubbles portal events through the row, so a click on a control, or in a popover the row opened, belongs to that control. */
function columnUnder(event: MouseEvent<HTMLElement>): Column | null {
  const target = event.target as HTMLElement;
  if (!event.currentTarget.contains(target)) return null;
  if (target.closest("button, a, input, [role=checkbox], [role=combobox]") && !target.closest("[data-row-open]")) return null;
  const column = target.closest<HTMLElement>("[data-col]")?.dataset.col;
  return COLUMN_ORDER.find((name) => name === column) ?? "payee";
}

/** A letter stands in for a logo, so the names line up. */
function PayeeMark({ name, logo }: { name: string; logo: string | null }) {
  if (logo) return <BrandLogo id={logo} className="size-6 rounded-md" />;
  return (
    <span aria-hidden="true" className="grid size-6 shrink-0 place-items-center rounded-md bg-muted text-xs font-semibold text-muted-foreground">
      {/\p{L}|\p{N}/u.exec(name)?.[0].toUpperCase()}
    </span>
  );
}

const TableRow = memo(function TableRow({
  row: txn, thisYear, categoryGroups, categoryName, accountName, showAccount, selected, onToggle, onEdit,
}: TableRowProps) {
  const title = rowTitle(txn, accountName);
  const entry = `${title}, ${rowDescription(txn)}`;
  const isTransfer = !!txn.transferGroupId;
  return (
    <div role="row" data-row-id={txn.id} data-selected={selected || undefined}
      onClick={(event) => { const column = columnUnder(event); if (column) onEdit(txn.id, column); }}
      className={cn(ROW, "group/row min-h-11 cursor-default items-center border-b border-border py-0.5 hover:bg-muted/50",
        selected && "bg-accent/60 hover:bg-accent/60")}>
      <span role="cell" className={cn(CELL, "justify-center")}>
        {!isTransfer && <Checkbox checked={selected} onCheckedChange={() => onToggle(txn.id)} aria-label={`Select ${entry}`} />}
      </span>
      <span role="cell" data-col="date" className={cn(CELL, "tabular-nums text-muted-foreground")}>
        <time dateTime={txn.date}>{registerDate(txn.date, thisYear)}</time>
      </span>
      <span role="cell" data-col="payee" className={cn(CELL, "gap-2")}>
        <PayeeMark name={title} logo={isTransfer ? txn.transferAccountId && accountLogo(accountName(txn.transferAccountId)) : payeeLogo(txn.payeeName)} />
        <button type="button" data-row-open aria-label={`Edit ${entry}`}
          onClick={(event) => { event.stopPropagation(); onEdit(txn.id, "payee"); }}
          className="min-h-6 min-w-6 truncate rounded-sm text-start font-semibold focus-ring">
          {title}
        </button>
      </span>
      <span role="cell" data-col="category" className={cn(CELL, "gap-2 [&_button]:text-sm")}>
        <CategoryMark name={isTransfer ? "Transfer" : categoryName(txn.categoryId) ?? "Uncategorised"} className="text-primary" />
        {isTransfer ? <span className="text-muted-foreground">Transfer</span> : (
          <span className={cn(ABOVE_ROW, "min-w-0")}>
            <CategoryCell transactionId={txn.id} entry={entry} categoryId={txn.categoryId}
              categoryName={categoryName(txn.categoryId)} groups={categoryGroups} />
          </span>
        )}
      </span>
      <span role="cell" data-col="notes" className={cn(CELL, "flex-wrap gap-x-1.5 gap-y-0.5 overflow-hidden text-xs text-muted-foreground [&_[role=group]]:flex-nowrap")}>
        {txn.tags.length ? <RowTags tags={txn.tags} /> : null}
        {txn.notes ? <span className="min-w-16 flex-1 truncate text-sm" title={txn.notes}>{txn.notes}</span> : null}
      </span>
      {showAccount ? <span role="cell" data-col="account" className={cn(CELL, "text-muted-foreground")}>
        <span className="wrap-anywhere">{accountName(txn.accountId)}</span>
      </span> : null}
      <span role="cell" data-col="amount" className={cn(CELL, MONEY_CELL)}>
        <RowAmount cents={txn.amountCents} flow={rowFlow(txn)} className="font-medium" />
        <RowState transaction={txn} title={title} />
      </span>
    </div>
  );
});

type Sign = "out" | "in";

function SignToggle({ sign, onSignChange }: { sign: Sign; onSignChange: (sign: Sign) => void }) {
  return (
    <ToggleGroup aria-label="Direction" variant="segment" size="xs" spacing={0} value={[sign]} className="w-full"
      onValueChange={(next) => { if (next[0] === "out" || next[0] === "in") onSignChange(next[0]); }}>
      {(["out", "in"] as const).map((item) => (
        <ToggleGroupItem key={item} value={item} aria-pressed={sign === item} className="flex-1">
          {item === "out" ? "Out" : "In"}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

function RowEditor({ row: committed, thisYear, focus, categoryGroups, categoryName, accountName, showAccount, onDone, onDetails }: {
  row: Transaction;
  thisYear: string | null;
  focus: Column;
  categoryGroups: CatGroup[];
  categoryName: (id: string | null) => string | null;
  accountName: (id: string) => string;
  showAccount: boolean;
  onDone: () => void;
  onDetails: (unsaved: UnsavedRowEdits) => void;
}) {
  const isTransfer = Boolean(committed.transferGroupId);
  const editable = editableFields(committed);
  const canEdit: Record<Column, boolean> = {
    date: editable.has("date"),
    payee: editable.has("payeeName"),
    category: editable.has("categoryId"),
    notes: editable.has("notes"),
    account: false,
    amount: editable.has("amountCents"),
  };
  const update = useUpdateTransaction();
  const busy = update.isPending;
  const payees = usePayees(canEdit.payee);
  const { trackChange, trackTxnEdit } = useUndo();
  const formRef = useRef<HTMLFormElement>(null);

  // The row can change on another device while this editor is open, so send only what differs from the row it opened on.
  const [opened, setOpened] = useState(committed);
  const [conflict, setConflict] = useState<{ now: Transaction; title: string } | null>(null);
  const [date, setDate] = useState(committed.date);
  const [payeeName, setPayeeName] = useState(committed.payeeName ?? "");
  const [categoryId, setCategoryId] = useState(committed.categoryId);
  const [notes, setNotes] = useState(committed.notes ?? "");
  const [sign, setSign] = useState<Sign>(committed.amountCents > 0 ? "in" : "out");
  const [initialAmount, setInitialAmount] = useState(
    committed.amountCents === 0 ? "" : formatMajorUnits(Math.abs(committed.amountCents)),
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
    const unsigned = parseMajorUnits(amount);
    return unsigned === null ? null : sign === "out" ? -unsigned : unsigned;
  };

  const takeTheirs = (now: Transaction) => {
    const text = now.amountCents === 0 ? "" : formatMajorUnits(Math.abs(now.amountCents));
    setOpened(now);
    setDate(now.date);
    setPayeeName(now.payeeName ?? "");
    setCategoryId(now.categoryId);
    setNotes(now.notes ?? "");
    setSign(now.amountCents > 0 ? "in" : "out");
    setInitialAmount(text);
    setAmount(text);
    setConflict(null);
  };

  /** `over` is the version to replace, when someone else changed the entry meanwhile. */
  const save = async (over?: Transaction) => {
    if (busy) return;
    if (!date) {
      formRef.current?.querySelector<HTMLElement>('[data-edit="date"] input')?.focus();
      return setError("Choose a date.");
    }
    const patch = rowPatch(opened, { date, payeeName, accountId: opened.accountId, categoryId, notes, amountCents: signedAmount() });
    if (patch === null) {
      formRef.current?.querySelector<HTMLElement>('[data-edit="amount"] input')?.focus();
      const reading = readMajorUnits(amount);
      return reading.ok ? undefined : setError(majorUnitErrorText(reading.error, currencyMinorDigits()));
    }
    if (Object.keys(patch).length === 0) return onDone();
    setError(null);
    try {
      const { confirmed, changeId } = await update.mutateAsync({ id: committed.id, patch, base: over ?? opened });
      if (confirmed && changeId) trackChange({ changeId, label: "Changes saved" });
      else trackTxnEdit({ transactionId: committed.id, previousPatch: inversePatch(over ?? opened, patch), label: "Changes saved" });
      onDone();
    } catch (err) {
      const changed = changedElsewhere(err);
      if (changed) {
        const now = changed.transaction;
        return setConflict({ now, title: conflictTitle(changed.changedBy,
          changesText(clashes(patch, over ?? opened, now), now, { category: categoryName, account: accountName })) });
      }
      setConflict(null);
      setError(err instanceof Error ? err.message : "Could not save. Try again.");
    }
  };

  const unsavedEdits = (): UnsavedRowEdits => ({
    ...(date !== opened.date ? { date } : {}),
    ...(payeeName !== (opened.payeeName ?? "") ? { payeeName } : {}),
    ...(categoryId !== opened.categoryId ? { categoryId } : {}),
    ...(notes !== (opened.notes ?? "") ? { notes } : {}),
    ...(amount !== initialAmount || sign !== (opened.amountCents > 0 ? "in" : "out") ? { amount, direction: sign } : {}),
  });

  const onKeyDown = (event: KeyboardEvent<HTMLFormElement>) => {
    if (busy || event.key !== "Escape") return;
    const target = event.target as HTMLElement;
    if (!formRef.current?.contains(target) || target.getAttribute("aria-expanded") === "true") return;
    event.preventDefault();
    onDone();
  };

  const title = rowTitle(committed, accountName);
  const lockedText = (content: ReactNode) => (
    <span className="flex min-w-0 items-center gap-1 truncate text-muted-foreground">{content}</span>
  );

  return (
    <form ref={formRef} role="row" aria-busy={busy} data-row-id={committed.id} data-editing aria-label={`Editing ${title}`}
      onKeyDown={onKeyDown} onSubmit={(event) => { event.preventDefault(); void save(); }}
      className={cn(ROW, "border-b border-border bg-primary/5")}>
      {conflict ? (
        <ConflictDialog title={conflict.title} busy={busy} onClose={() => setConflict(null)}
          onTheirs={() => takeTheirs(conflict.now)} onMine={() => void save(conflict.now)} />
      ) : null}
      <div className={cn(ROW, "items-center py-1.5")}>
        <span role="cell" className={cn(CELL, "justify-center")} />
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
            <CategoryPicker value={categoryId} groups={categoryGroups} label={categoryName(categoryId) ?? undefined}
              onChange={(id) => { setError(null); setCategoryId(id); }}
              trigger={<Button type="button" variant="field" size="sm" aria-label={`Category, ${categoryName(categoryId) ?? "Uncategorised"}`}
                className="w-full justify-start truncate" />} />
          )}
        </span>
        <span role="cell" data-edit="notes" className={CELL}>
          {!canEdit.notes ? lockedText(committed.notes ?? "") : (
            <Input aria-label="Notes" value={notes} placeholder="Notes"
              onChange={(event) => { setError(null); setNotes(event.target.value); }} />
          )}
        </span>
        {showAccount ? <span role="cell" className={CELL}>{lockedText(accountName(committed.accountId))}</span> : null}
        <span role="cell" data-edit="amount" className={cn(CELL, "justify-end")}>
          {!canEdit.amount ? (
            <RowAmount cents={committed.amountCents} flow={rowFlow(committed)}
              className="font-medium text-muted-foreground" />
          ) : (
            <span className="flex w-32 flex-col gap-1">
              <Input aria-label="Amount" inputMode="decimal" value={amount} className="text-end tabular-nums"
                onFocus={(event) => event.currentTarget.select()}
                onChange={(event) => { setError(null); setAmount(event.target.value); }} />
              <AmountPreview value={amount} className="text-end" />
              <SignToggle sign={sign} onSignChange={(next) => { setError(null); setSign(next); }} />
            </span>
          )}
        </span>
      </div>
      <div className="col-span-full flex flex-wrap items-center justify-between gap-2 px-2 pb-2">
        <div className="flex min-w-0 items-center gap-3 ps-10 text-xs text-muted-foreground">
          <Button type="button" variant="ghost" size="xs" onClick={() => onDetails(unsavedEdits())} disabled={busy}>
            <PanelRightOpen data-icon="inline-start" aria-hidden="true" />
            Details
          </Button>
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
