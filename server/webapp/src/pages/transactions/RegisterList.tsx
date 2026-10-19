import { Fragment, memo, useState, type ReactNode } from "react";

import { useHouseholdToday } from "@/api/householdToday";
import { recurrenceCadenceLabel } from "@/api/recurrences";
import type { UpcomingOccurrence } from "@/api/reports_recurring";
import { ArrowLeftRight, CalendarClock, ChevronDown, ChevronRight, Clock, Lock } from "lucide-react";

import { CategoryMark } from "@/components/CategoryMark";
import { useUpdateTransaction } from "@/api/transactions";
import { cn } from "@/lib/utils";
import { currencyDigitsIn, currencyMinorDigits, fmtCents, fmtCentsIn, fmtOther } from "@/lib/money";
import type { Transaction, TransactionTag } from "@/lib/types";
import { Panel } from "@/components/Panel";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Item, ItemActions, ItemContent, ItemGroup, ItemMedia, ItemTitle } from "@/components/ui/item";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

import { CategoryCell } from "./CategoryCell";
import { formatRegisterDate, monthHeaderLabel, type CatGroup, type DisplayRow, type RegisterBlock } from "./filters";
import {
  BOOKKEEPING_COPY,
  bookkeepingState,
  isNotableSource,
  rowProvenanceSummary,
  transactionSource,
} from "./provenance";
import {
  dayHeading,
  formatTimeOfDay,
  splitMinorDigits,
  useHouseholdTimeZone,
} from "./registerFormat";

/** Spending in ink, money in green with a plus, a transfer muted with its icon.
 *  Colour is never the only signal. */
export type RowFlow = "in" | "out" | "transfer";

export function rowFlow(txn: DisplayRow["txn"], cents: number): RowFlow {
  if (txn.transferGroupId) return "transfer";
  return cents > 0 ? "in" : "out";
}

const FLOW_TONE: Record<RowFlow, string> = {
  in: "text-positive",
  out: "text-foreground",
  transfer: "text-muted-foreground",
};

/** Minor digits render smaller and muted, never dropped. `currency` is the
 *  account's code for a row amount; without it the figure is in the plan currency. */
export function Money({ cents, className, signed = true, currency }: {
  cents: number; className?: string; signed?: boolean; currency?: string | null;
}) {
  const sign = !signed ? "" : cents < 0 ? "-" : cents > 0 ? "+" : "";
  const text = currency ? fmtCentsIn(Math.abs(cents), currency) : fmtCents(Math.abs(cents));
  const digits = currency ? currencyDigitsIn(currency) ?? 0 : currencyMinorDigits();
  const { whole, fraction } = splitMinorDigits(text, digits);
  return (
    <span className={cn("whitespace-nowrap tabular-nums", className)}>
      {sign}{whole}
      {fraction ? <span className="text-[0.8em] font-normal text-muted-foreground">{fraction}</span> : null}
    </span>
  );
}

/** The typographic minus, so a negative figure lines up with a plus. */
const MINUS = "\u2212";

/** One signed figure: the sign is the sign of amountCents as the server sent it. */
export function RowAmount({ cents, flow, currency, className }: {
  cents: number; flow: RowFlow; currency?: string | null; className?: string;
}) {
  return (
    <span data-flow={flow} data-cents={cents}
      className={cn("inline-flex items-center gap-1 whitespace-nowrap text-sm font-semibold tabular-nums", FLOW_TONE[flow], className)}>
      {flow === "transfer" ? <ArrowLeftRight className="size-3" aria-hidden="true" /> : null}
      {cents < 0 ? MINUS : cents > 0 ? "+" : ""}
      <Money cents={cents} signed={false} currency={currency} />
    </span>
  );
}

export const PENDING_HINT = "Your bank has not posted this yet. Click when it shows in your bank.";

/** A fixed slot after the amount, so figures line up: a clock until the bank
 *  posts the row, a lock once reconciled, empty when cleared. */
export function RowState({ transaction }: { transaction: Transaction }) {
  const update = useUpdateTransaction();
  const state = bookkeepingState(transaction);
  if (state === "cleared") return <span data-row-state="cleared" aria-hidden="true" className="inline-block size-4 shrink-0" />;
  if (state === "reconciled") {
    return (
      <span data-row-state="reconciled" title={BOOKKEEPING_COPY.reconciled.description} className="inline-flex size-4 shrink-0 items-center justify-center text-muted-foreground">
        <Lock className="size-3" aria-hidden="true" />
        <span className="sr-only">{BOOKKEEPING_COPY.reconciled.label}</span>
      </span>
    );
  }
  return (
    <Tooltip>
      <TooltipTrigger
        render={<button type="button" data-row-state="pending" aria-label="Pending. Mark cleared" disabled={update.isPending}
          onClick={(event) => { event.stopPropagation(); update.mutate({ id: transaction.id, patch: { cleared: true } }); }}
          className={cn(ABOVE_ROW, "inline-flex size-4 shrink-0 items-center justify-center rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50")} />}>
        <Clock className="size-3.5" aria-hidden="true" />
      </TooltipTrigger>
      <TooltipContent>Pending. {PENDING_HINT}</TooltipContent>
    </Tooltip>
  );
}

/** A transfer leg has no payee, so it names the counterpart account. An
 *  unnamed row reads "Unknown", an unresolved counterpart "Transfer". */
export function rowTitle(txn: DisplayRow["txn"], accountName: (id: string) => string): string {
  if (txn.payeeName) return txn.payeeName;
  if (!txn.transferGroupId) return "Unknown";
  const counterpart = txn.transferAccountId ? accountName(txn.transferAccountId) : "";
  if (!counterpart) return "Transfer";
  return txn.amountCents > 0 ? `Transfer from ${counterpart}` : `Transfer to ${counterpart}`;
}

/** The mark at the head of a row: one glyph in muted ink for the category, a
 *  transfer, or no category. Decorative: line 2 names the category in words. */
function RowMark({ txn, categoryLabel, className }: {
  txn: DisplayRow["txn"]; categoryLabel: string; className?: string;
}) {
  const kind = txn.transferGroupId ? "transfer" : txn.categoryId ? "category" : "none";
  return (
    <span aria-hidden="true" data-avatar={kind} className={cn("flex size-8 items-center justify-center", className)}>
      <CategoryMark name={kind === "transfer" ? "Transfer" : kind === "none" ? "Uncategorised" : categoryLabel} />
    </span>
  );
}

export interface SelectionApi {
  isSelected: (id: string) => boolean;
  toggle: (id: string) => void;
  /** Bulk set (used by the header select-all). */
  setMany: (ids: string[], selected: boolean) => void;
}

const FLAG = "inline-flex items-center gap-1 text-xs text-muted-foreground";
/** Interactive controls inside a row sit above the row's stretched open button. */
export const ABOVE_ROW = "relative z-10";

// Two-line rows at every width. The payee button's hit area stretches over the
// row to open the detail dialog.
export function RegisterList({
  title,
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
  title?: string;
  /** Day groups, with the year and month rows above them. */
  blocks: RegisterBlock[];
  categoryGroups: CatGroup[];
  categoryName: (id: string | null) => string | null;
  accountName: (id: string) => string;
  /** The account's currency code, or null before accounts load (the plan currency is shown). */
  accountCurrency: (id: string) => string | null;
  showAccount: boolean;
  entryCount: number;
  /** Projected recurrence postings. Never counted in totals or selection. */
  upcoming?: UpcomingOccurrence[];
  selection?: SelectionApi;
  onTransactionDetails: (transaction: DisplayRow["txn"]) => void;
  /** Opens the schedule behind a projected row. */
  onUpcomingDetails?: (recurrenceId: string) => void;
  /** Filters the register by a tag; without it tag chips are plain labels. */
  onTagFilter?: (tag: TransactionTag) => void;
}) {
  const timeZone = useHouseholdTimeZone();
  const { today } = useHouseholdToday();
  const categoryColumn = useMediaQuery(CATEGORY_COLUMN_QUERY);

  // Collapsed by default so projections cannot crowd out posted rows.
  const hasUpcoming = !!upcoming && upcoming.length > 0;
  const [upcomingOpen, setUpcomingOpen] = useState(false);

  const selectableIds = blocks.flatMap((b) => (b.kind === "day" ? b.group.rows.map((r) => r.txn.id) : []));
  const hasYears = blocks.some((b) => b.kind === "year");
  const dayLevel = hasYears ? 5 : blocks.some((b) => b.kind === "month") ? 4 : 3;
  const allSelected =
    !!selection && selectableIds.length > 0 && selectableIds.every((id) => selection.isSelected(id));
  const selecting = !!selection && selectableIds.some((id) => selection.isSelected(id));

  return (
    // Full width: an inline-size container collapses to zero in a shrink-to-fit
    // parent (Overview's Recent activity).
    <div className="w-full min-w-0">
    <Panel
      className="@container/register w-full"
      flush
      title={title}
    >
      <div data-selecting={selecting || undefined} className={cn("group/register flex flex-col [--register-media-width:2rem]",
        selection && "[@media(hover:none)]:[--register-media-width:3.75rem]")}>
        <div className={cn("eyebrow flex items-center gap-3 border-b border-foreground/70 px-4 py-2",
          categoryColumn && REGISTER_GRID)}>
          <span className="flex items-center justify-center">
            {selection && selectableIds.length > 0 ? <Checkbox checked={allSelected}
              onCheckedChange={() => selection.setMany(selectableIds, !allSelected)}
              aria-label={allSelected ? "Clear all" : "Select all"} /> : null}
          </span>
          {categoryColumn ? <>
            <span className="min-w-0">Payee</span>
            <span>Category</span>
          </> : null}
          <span className="ml-auto flex items-center justify-end gap-3 tabular-nums">
            <span>{entryCount} {entryCount === 1 ? "transaction" : "transactions"}</span>
            {categoryColumn ? <span>Amount</span> : null}
          </span>
        </div>
        {hasUpcoming ? (
          <section aria-label="Upcoming">
            <div className="border-b px-4 py-2">
              <UpcomingToggle count={upcoming.length} open={upcomingOpen}
                onToggle={() => setUpcomingOpen((open) => !open)} />
            </div>
            {upcomingOpen ? (
              <ItemGroup className="gap-0">
                {upcoming.map((o) => (
                  <UpcomingRow
                    key={`up-${o.recurrenceId}-${o.date}`}
                    occurrence={o}
                    categoryName={categoryName}
                    accountName={accountName}
                    accountCurrency={accountCurrency}
                    showAccount={showAccount}
                    onOpen={onUpcomingDetails}
                  />
                ))}
              </ItemGroup>
            ) : null}
          </section>
        ) : null}
        {blocks.map((b) => b.kind === "day" ? (
          <Fragment key={b.group.date}>
            <DayHeading today={today} date={b.group.date} netCents={b.group.netCents} level={dayLevel} />
            <ItemGroup className="gap-0">
              {b.group.rows.map((r) => (
                <Row
                  key={r.txn.id}
                  row={r}
                  categoryGroups={categoryGroups}
                  categoryName={categoryName}
                  accountName={accountName}
                  accountCurrency={accountCurrency}
                  showAccount={showAccount}
                  selection={selection}
                  onTransactionDetails={onTransactionDetails}
                  onTagFilter={onTagFilter}
                  timeZone={timeZone}
                />
              ))}
            </ItemGroup>
          </Fragment>
        ) : (
          <PeriodHeading key={`${b.kind}-${b.key}`} kind={b.kind} periodKey={b.key} netCents={b.netCents}
            level={b.kind === "month" && hasYears ? 4 : 3} />
        ))}
      </div>
    </Panel>
    </div>
  );
}

/** Green marks money in and nothing else, as on the rows. */
function netTone(cents: number): string {
  return cents > 0 ? "text-positive" : "text-muted-foreground";
}

const HEADING_TAG = { 3: "h3", 4: "h4", 5: "h5" } as const;

/** Opaque so scrolled rows never show through. The net is the server's. */
function DayHeading({ date, today, netCents, level }: { date: string; today: string | null; netCents: number | null; level: 3 | 4 | 5 }) {
  const Heading = HEADING_TAG[level];
  return (
    <div className="sticky top-0 z-20 flex h-9 items-center justify-between gap-3 border-b border-foreground/15 bg-background px-4 text-[13px]">
      <Heading data-register-day tabIndex={-1} className="font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring">{dayHeading(date, today)}</Heading>
      {netCents === null ? null : <Money cents={netCents} className={cn("font-medium", netTone(netCents))} />}
    </div>
  );
}

/** A year or month row above its first day. The net is left out when the
 *  server figures cannot give it whole. */
export function PeriodHeading({ kind, periodKey, netCents, level }: {
  kind: "year" | "month"; periodKey: string; netCents: number | null; level: 3 | 4;
}) {
  const Heading = HEADING_TAG[level];
  return (
    <div
      data-period={kind}
      className={cn(
        "flex items-center gap-1.5 border-b px-4 text-sm",
        kind === "year" ? "h-12 text-base" : "h-10",
      )}
    >
      <Heading className="font-semibold">{kind === "year" ? periodKey : monthHeaderLabel(periodKey)}</Heading>
      {netCents === null ? null : (
        <>
          <span aria-hidden="true" className="text-muted-foreground">·</span>
          <span className="text-muted-foreground">net</span>
          <Money cents={netCents} className={cn("font-medium", netTone(netCents))} />
        </>
      )}
    </div>
  );
}

/** Closed, it still states the count and that none has posted, so it never
 *  reads as part of the totals. */
export function UpcomingToggle({ count, open, onToggle }: { count: number; open: boolean; onToggle: () => void }) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="xs"
      className="-ml-2.5 font-semibold"
      aria-expanded={open}
      onClick={onToggle}
    >
      {open ? <ChevronDown className="size-4" aria-hidden /> : <ChevronRight className="size-4" aria-hidden />}
      <span>Upcoming ({count})</span>
      <span className="font-normal text-muted-foreground">projected · not posted</span>
    </Button>
  );
}

// Flags only for exceptions that change the next action; routine clearing and
// source stay in the summary, dialog and filters.
export function RowFlags({
  row,
  showReconciled = true,
}: {
  row: DisplayRow;
  /** The register table has a cleared column that already shows the lock. */
  showReconciled?: boolean;
}) {
  const txn = row.txn;
  const source = transactionSource(txn);
  const state = bookkeepingState(txn);
  return (
    <>
      <span className="sr-only">{rowProvenanceSummary(txn)}</span>
      {isNotableSource(source.kind) ? (
        <Badge variant="secondary" data-source={source.kind} title={source.description}>
          {source.label}
        </Badge>
      ) : null}
      {showReconciled && state === "reconciled" ? (
        <span className={FLAG} title={BOOKKEEPING_COPY.reconciled.description}>
          <Lock className="size-3" aria-hidden />Reconciled
        </span>
      ) : null}
    </>
  );
}

/** With `onTagFilter` each chip is a button that filters the register by its tag. */
export function TransactionTagChips({ tags, onTagFilter }: {
  tags: DisplayRow["txn"]["tags"]; onTagFilter?: (tag: TransactionTag) => void;
}) {
  if (!tags || tags.length === 0) return null;
  return (
    <span
      className="inline-flex flex-wrap items-center gap-1"
      role="group"
      aria-label={`Tags: ${tags.map((tag) => tag.name).join(", ")}`}
    >
      {tags.map((tag) => onTagFilter ? (
        <Badge key={tag.id} variant="outline"
          render={<button type="button" aria-label={`Show transactions tagged ${tag.name}`}
            onClick={(event) => { event.stopPropagation(); onTagFilter(tag); }} />}
          className={cn(ABOVE_ROW, "cursor-pointer hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring")}>
          {tag.name}
        </Badge>
      ) : (
        <Badge key={tag.id} variant="outline">
          {tag.name}
        </Badge>
      ))}
    </span>
  );
}

/** Notes and tags. The captions stay in the DOM for assistive technology but
 *  are not drawn: the value beside them already says which is which. */
function TransactionAnnotations({ transaction, onTagFilter }: {
  transaction: DisplayRow["txn"]; onTagFilter?: (tag: TransactionTag) => void;
}) {
  const hasTags = Boolean(transaction.tags && transaction.tags.length > 0);
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5" aria-label="Transaction annotations">
      {transaction.notes ? (
        <span className="flex min-w-0 items-baseline gap-1">
          <span className="sr-only">Note</span>
          <span className="max-w-64 truncate" title={transaction.notes}>{transaction.notes}</span>
        </span>
      ) : null}
      {hasTags ? (
        <span className="flex items-center gap-1">
          <span className="sr-only">Tags</span>
          <TransactionTagChips tags={transaction.tags} onTagFilter={onTagFilter} />
        </span>
      ) : null}
    </span>
  );
}

/** Line 2's plain facts, joined by a middle dot. */
function DotList({ items }: { items: ReactNode[] }) {
  return (
    <>
      {items.map((item, index) => (
        <Fragment key={index}>
          {index > 0 ? <span aria-hidden="true">·</span> : null}
          {item}
        </Fragment>
      ))}
    </>
  );
}

type RegisterRowProps = {
  row: DisplayRow;
  categoryGroups: CatGroup[];
  categoryName: (id: string | null) => string | null;
  accountName: (id: string) => string;
  accountCurrency: (id: string) => string | null;
  showAccount: boolean;
  selection?: SelectionApi;
  onTransactionDetails: (transaction: DisplayRow["txn"]) => void;
  onTagFilter?: (tag: TransactionTag) => void;
  timeZone: string | null;
};

function sameRowProps(a: RegisterRowProps, b: RegisterRowProps): boolean {
  return a.row === b.row &&
    a.categoryGroups === b.categoryGroups &&
    a.categoryName === b.categoryName &&
    a.accountName === b.accountName &&
    a.accountCurrency === b.accountCurrency &&
    a.onTagFilter === b.onTagFilter &&
    a.showAccount === b.showAccount &&
    a.onTransactionDetails === b.onTransactionDetails &&
    a.timeZone === b.timeZone &&
    a.selection?.toggle === b.selection?.toggle &&
    !!a.selection === !!b.selection &&
    a.selection?.isSelected(a.row.txn.id) === b.selection?.isSelected(b.row.txn.id);
}

// With hover, the checkbox covers the avatar only on avatar hover, focus or
// selection mode, so reading never swaps icons for boxes. Touch shows it beside.
const CHECKBOX_SLOT =
  "flex items-center justify-center [@media(hover:hover)]:absolute [@media(hover:hover)]:inset-0 [@media(hover:hover)]:z-10 [@media(hover:hover)]:rounded-full [@media(hover:hover)]:border [@media(hover:hover)]:border-input [@media(hover:hover)]:bg-background [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/media:opacity-100 [@media(hover:hover)]:group-focus-within/media:opacity-100 [@media(hover:hover)]:group-data-[selecting=true]/register:opacity-100";
const AVATAR_UNDER_CHECKBOX =
  "transition-opacity [@media(hover:hover)]:group-hover/media:opacity-0 [@media(hover:hover)]:group-focus-within/media:opacity-0 [@media(hover:hover)]:group-data-[selecting=true]/register:opacity-0";

const REGISTER_GRID = "grid grid-cols-[var(--register-media-width)_minmax(0,1fr)_11rem_minmax(8rem,1fr)]";
const PAYEE_COLUMN = "min-w-0 gap-0.5";
const CATEGORY_COLUMN = "flex min-w-0 items-center text-sm text-muted-foreground";
const CATEGORY_COLUMN_QUERY = "(min-width: 40rem)";

const Row = memo(function Row({
  row,
  categoryGroups,
  categoryName,
  accountName,
  accountCurrency,
  showAccount,
  selection,
  onTransactionDetails,
  onTagFilter,
  timeZone,
}: RegisterRowProps) {
  const txn = row.txn;
  const categoryColumn = useMediaQuery(CATEGORY_COLUMN_QUERY);
  // A transfer has no category, so the slot states what the row is and the
  // name carries the counterpart.
  const isTransfer = !!txn.transferGroupId;
  const isRowSelected = !!selection?.isSelected(txn.id);
  const title = rowTitle(txn, accountName);

  const category = isTransfer ? (
    <span title="Transfer between your accounts. Not spending or income.">Transfer</span>
  ) : (
    <span className={cn(ABOVE_ROW, "max-w-full")}>
      <CategoryCell
        transactionId={txn.id}
        categoryId={txn.categoryId}
        categoryName={categoryName(txn.categoryId)}
        groups={categoryGroups}
      />
    </span>
  );
  // Rendered once at every width so the picker has one accessible name per row.
  const details: ReactNode[] = categoryColumn ? [] : [category];
  if (showAccount) details.push(<span className="truncate">{accountName(txn.accountId)}</span>);
  if (categoryColumn && txn.occurredAt != null && timeZone) {
    details.push(<span className="tabular-nums">{formatTimeOfDay(txn.occurredAt, timeZone)}</span>);
  }
  if (txn.originalCurrency && typeof txn.originalAmountCents === "number") {
    details.push(<span className="tabular-nums">{fmtOther(txn.originalAmountCents, txn.originalCurrency)}</span>);
  }
  if (txn.notes || (txn.tags && txn.tags.length > 0)) details.push(<TransactionAnnotations transaction={txn} onTagFilter={onTagFilter} />);

  return (
    <Item
      role="listitem"
      data-selected={isRowSelected || undefined}
      className={cn(
        "group/row relative flex-nowrap gap-3 rounded-none border-0 border-b border-border px-4 py-2 hover:bg-muted/50",
        isRowSelected && "bg-accent/60 hover:bg-accent/60",
        categoryColumn && REGISTER_GRID,
      )}
    >
      <ItemMedia className="group/media relative gap-3">
        {selection ? (
          <span className={CHECKBOX_SLOT}>
            <Checkbox
              className={ABOVE_ROW}
              checked={isRowSelected}
              onCheckedChange={() => selection.toggle(txn.id)}
              aria-label={`Select ${title}`}
            />
          </span>
        ) : null}
        <RowMark txn={txn} categoryLabel={categoryName(txn.categoryId) ?? ""} className={selection ? AVATAR_UNDER_CHECKBOX : undefined} />
      </ItemMedia>

      <ItemContent className={PAYEE_COLUMN}>
        <ItemTitle className="max-w-full">
          {/* A raw button: Button's height, padding and focus ring fight the
              stretched hit area. */}
          <button
            type="button"
            className="min-w-0 truncate text-left after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-ring/50 focus-visible:after:ring-inset"
            aria-label={`Transaction details for ${title}`}
            onClick={() => onTransactionDetails(txn)}
          >
            {title}
          </button>
        </ItemTitle>
        <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted-foreground">
          <DotList items={details} />
          <RowFlags row={row} showReconciled={false} />
        </div>
      </ItemContent>

      {categoryColumn ? <div data-slot="register-category" className={CATEGORY_COLUMN}>{category}</div> : null}

      <ItemActions className="ml-auto shrink-0 gap-1.5">
        <RowAmount cents={row.displayCents} flow={rowFlow(txn, row.displayCents)} currency={accountCurrency(txn.accountId)} />
        <RowState transaction={txn} />
      </ItemActions>
    </Item>
  );
}, sameRowProps);

// Server projections, not transactions: no checkbox, no totals. Opening one edits its schedule.
function UpcomingRow({
  occurrence,
  categoryName,
  accountName,
  accountCurrency,
  showAccount,
  onOpen,
}: {
  occurrence: UpcomingOccurrence;
  categoryName: (id: string | null) => string | null;
  accountName: (id: string) => string;
  accountCurrency: (id: string) => string | null;
  showAccount: boolean;
  onOpen?: (recurrenceId: string) => void;
}) {
  const payee = occurrence.payeeName || "Unknown";
  const details: ReactNode[] = [
    <span className="truncate">{categoryName(occurrence.categoryId) ?? "Uncategorised"}</span>,
  ];
  if (showAccount) details.push(<span className="truncate">{accountName(occurrence.accountId)}</span>);
  details.push(<time className="tabular-nums" dateTime={occurrence.date}>{formatRegisterDate(occurrence.date)}</time>);
  details.push(<span>{recurrenceCadenceLabel(occurrence)}</span>);
  if (occurrence.notes) details.push(<span className="max-w-64 truncate">{occurrence.notes}</span>);

  return (
    <Item
      role="listitem"

      aria-label={`Scheduled · posts on ${occurrence.date}`}
      className="flex-nowrap gap-3 rounded-none border-0 border-b border-border px-4 py-2"
    >
      <ItemMedia>
        <span aria-hidden="true" className="flex size-8 items-center justify-center">
          <CalendarClock className="size-4 text-muted-foreground" strokeWidth={1.75} />
        </span>
      </ItemMedia>
      <ItemContent className="min-w-0 gap-0.5">
        <ItemTitle className="max-w-full font-normal text-muted-foreground">
          {onOpen ? (
            <button type="button" aria-label={`Edit schedule for ${payee}`} onClick={() => onOpen(occurrence.recurrenceId)}
              className="min-w-0 truncate rounded-sm text-left outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
              {payee}
            </button>
          ) : <span className="truncate">{payee}</span>}
          <Badge variant="outline">Scheduled</Badge>
        </ItemTitle>
        <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted-foreground">
          <DotList items={details} />
        </div>
      </ItemContent>
      <ItemActions className="shrink-0">
        <RowAmount cents={occurrence.amountCents} flow={occurrence.amountCents > 0 ? "in" : "out"}
          currency={accountCurrency(occurrence.accountId)} className="font-normal text-muted-foreground" />
      </ItemActions>
    </Item>
  );
}
