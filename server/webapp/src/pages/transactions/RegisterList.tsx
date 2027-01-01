import { Fragment, useContext, useMemo, memo, type ReactNode } from "react";

import { useBootstrap } from "@/api/ledger";
import { ArrowLeftRight, Clock, Lock } from "lucide-react";

import { BrandLogo, payeeLogo } from "@/components/BrandLogo";
import { CategoryMark } from "@/components/CategoryMark";
import { useUpdateTransaction } from "@/api/transactions";
import { cn } from "cn";
import { MoneyColumns } from "@/components/Figure";
import { currencyMinorDigits, fmtCents, moneyColumn } from "@/lib/money";
import type { Transaction } from "@/lib/types";
import { Panel } from "@/components/Panel";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { toast } from "@/components/ui/toast";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Item, ItemActions, ItemContent, ItemGroup, ItemMedia, ItemTitle } from "@/components/ui/item";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

import { CategoryCell } from "./CategoryCell";
import { formatRegisterDate, monthHeaderLabel, type CatGroup, type RegisterBlock } from "./filters";
import {
  dayHeading,
  formatTimeOfDay,
  momentDate,
  splitMinorDigits,
  useHouseholdTimeZone,
} from "./registerFormat";

export type RowFlow = "in" | "out" | "transfer";

export function rowFlow(txn: Transaction): RowFlow {
  if (txn.transferGroupId) return "transfer";
  return txn.amountCents > 0 ? "in" : "out";
}

const FLOW_TONE: Record<RowFlow, string> = {
  in: "text-positive",
  out: "text-foreground",
  transfer: "text-muted-foreground",
};

export function Money({ cents, className, signed = true }: { cents: number; className?: string; signed?: boolean }) {
  const sign = !signed ? "" : cents < 0 ? "-" : cents > 0 ? "+" : "";
  const format = useContext(MoneyColumns).amount ?? fmtCents;
  const { whole, fraction } = splitMinorDigits(format(Math.abs(cents)), currencyMinorDigits());
  return (
    <span className={cn("whitespace-nowrap tabular-nums", className)}>
      {sign}{whole}
      {fraction ? <span className="text-[0.8em] font-normal text-muted-foreground">{fraction}</span> : null}
    </span>
  );
}

const MINUS = "\u2212";

/** One signed figure: the sign is the sign of amountCents as the server sent it. */
export function RowAmount({ cents, flow, className }: { cents: number; flow: RowFlow; className?: string }) {
  return (
    <span data-flow={flow} data-cents={cents}
      className={cn("inline-flex items-center gap-1 whitespace-nowrap text-sm font-semibold tabular-nums", FLOW_TONE[flow], className)}>
      {flow === "transfer" ? <ArrowLeftRight className="size-3" aria-hidden="true" /> : null}
      {cents < 0 ? MINUS : cents > 0 ? "+" : ""}
      <Money cents={cents} signed={false} />
    </span>
  );
}

export const PENDING_HINT = "Your bank has not posted this yet. Click when it shows in your bank.";

/** A clock until the bank posts the row, a lock once a balance check counted it, and otherwise empty. */
export function RowState({ transaction, title }: { transaction: Transaction; title: string }) {
  if (transaction.reconciledAt) return <CheckedState at={transaction.reconciledAt} />;
  if (transaction.cleared) return <span data-row-state="cleared" aria-hidden="true" className="inline-block size-4 shrink-0" />;
  return <PendingState id={transaction.id} title={title} details={rowDescription(transaction)} />;
}

function CheckedState({ at }: { at: number }) {
  const label = `Balance checked on ${momentDate(at, useHouseholdTimeZone())}`;
  return (
    <span role="img" data-row-state="reconciled" aria-label={label} title={label}
      className={cn(ABOVE_ROW, "inline-flex size-4 shrink-0 items-center justify-center text-muted-foreground")}>
      <Lock className="size-3.5" aria-hidden="true" />
    </span>
  );
}

function PendingState({ id, title, details }: { id: string; title: string; details: string }) {
  const update = useUpdateTransaction();
  return (
    <Tooltip>
      <TooltipTrigger
        render={<button type="button" data-row-state="pending" aria-label={`Mark ${title} cleared, ${details}`} aria-disabled={update.isPending || undefined}
          onClick={(event) => {
            event.stopPropagation();
            if (update.isPending) return;
            update.mutate({ id, patch: { cleared: true } }, {
              onError: (error) => toast.add({ title: error.message, type: "error" }),
            });
          }}
          className={cn(ABOVE_ROW, "inline-flex size-4 shrink-0 items-center justify-center rounded-sm text-muted-foreground focus-ring after:absolute after:-inset-1 hover:text-foreground aria-disabled:opacity-50")} />}>
        <Clock className="size-3.5" aria-hidden="true" />
      </TooltipTrigger>
      <TooltipContent>Pending. {PENDING_HINT}</TooltipContent>
    </Tooltip>
  );
}

export function rowTitle(txn: Transaction, accountName: (id: string) => string): string {
  if (txn.payeeName) return txn.payeeName;
  if (!txn.transferGroupId) return "Unknown";
  const counterpart = txn.transferAccountId ? accountName(txn.transferAccountId) : "";
  if (!counterpart) return "Transfer";
  return txn.amountCents > 0 ? `Transfer from ${counterpart}` : `Transfer to ${counterpart}`;
}

/** Ends the name of each button in a row, because rows share payees and a list of buttons leaves out descriptions. */
export function rowDescription(txn: Transaction): string {
  const sign = txn.amountCents < 0 ? MINUS : txn.amountCents > 0 ? "+" : "";
  return `${formatRegisterDate(txn.date, { day: "numeric", month: "long", year: "numeric" })}, ${sign}${fmtCents(Math.abs(txn.amountCents))}`;
}

function RowMark({ txn, categoryLabel, className }: {
  txn: Transaction; categoryLabel: string; className?: string;
}) {
  const kind = txn.transferGroupId ? "transfer" : txn.categoryId ? "category" : "none";
  const logo = kind === "transfer" ? null : payeeLogo(txn.payeeName);
  return (
    <span aria-hidden="true" data-avatar={kind} className={cn("flex size-8 items-center justify-center", className)}>
      {logo ? <BrandLogo id={logo} className="size-8" />
        : <CategoryMark name={kind === "transfer" ? "Transfer" : kind === "none" ? "Uncategorised" : categoryLabel} />}
    </span>
  );
}

export interface SelectionApi {
  isSelected: (id: string) => boolean;
  toggle: (id: string) => void;
  setMany: (ids: string[], selected: boolean) => void;
}

export const ABOVE_ROW = "relative z-raised";

export function RegisterList({
  title,
  compact = false,
  blocks,
  categoryGroups,
  categoryName,
  accountName,
  showAccount,
  entryCount,
  selection,
  onTransactionDetails,
}: {
  title?: string;
  compact?: boolean;
  blocks: RegisterBlock[];
  categoryGroups: CatGroup[];
  categoryName: (id: string | null) => string | null;
  accountName: (id: string) => string;
  showAccount: boolean;
  /** Leave out when the list is only the latest few. */
  entryCount?: number;
  selection?: SelectionApi;
  onTransactionDetails: (transaction: Transaction) => void;
}) {
  const timeZone = useHouseholdTimeZone();
  const today = useBootstrap().data?.today ?? null;
  const categoryColumn = useMediaQuery(CATEGORY_COLUMN_QUERY) && !compact;
  const count = entryCount === undefined ? null : `${entryCount} ${entryCount === 1 ? "transaction" : "transactions"}`;

  const amount = moneyColumn(blocks.flatMap(b => b.kind === "day" ? [b.group.netCents ?? 0, ...b.group.rows.map(r => r.amountCents)] : []));
  const columns = useMemo(() => ({ amount }), [amount]);
  const selectableIds = blocks.flatMap((b) => (b.kind === "day" ? b.group.rows.filter((r) => !r.transferGroupId).map((r) => r.id) : []));
  const hasYears = blocks.some((b) => b.kind === "year");
  const dayLevel = hasYears ? 5 : blocks.some((b) => b.kind === "month") ? 4 : 3;
  const allSelected =
    !!selection && selectableIds.length > 0 && selectableIds.every((id) => selection.isSelected(id));
  const selecting = !!selection && selectableIds.some((id) => selection.isSelected(id));

  return (
    // An inline-size container collapses to zero in a shrink-to-fit parent, such as Overview's Recent activity.
    <div className="w-full min-w-0">
    <MoneyColumns value={columns}>
    <Panel
      className="@container/register w-full"
      flush
      title={title}
      right={compact && <span className="text-xs text-muted-foreground tabular-nums">{count}</span>}
    >
      {title ? null : <h2 className="sr-only">Transactions</h2>}
      <div data-selecting={selecting || undefined} className={cn("group/register flex flex-col [--register-media-width:2rem]",
        selection && "[@media(hover:none)]:[--register-media-width:3.75rem]")}>
        {!compact && <div className={cn("eyebrow flex items-center gap-3 border-b px-4 py-2.5",
          categoryColumn && REGISTER_GRID)}>
          <span className="flex items-center justify-center">
            {selection && selectableIds.length > 0 ? <Checkbox checked={allSelected}
              onCheckedChange={() => selection.setMany(selectableIds, !allSelected)}
              aria-label="Select all" /> : null}
          </span>
          {categoryColumn ? <>
            <span className="min-w-0">Payee</span>
            <span>Category</span>
          </> : null}
          <span className="ms-auto flex items-center justify-end gap-3 tabular-nums">
            <span>{count}</span>
            {categoryColumn ? <span>Amount</span> : null}
          </span>
        </div>}
        {blocks.map((b) => b.kind === "day" ? (
          <Fragment key={b.group.date}>
            <DayHeading today={today} date={b.group.date} netCents={b.group.netCents} level={dayLevel} />
            <ItemGroup className="gap-0">
              {b.group.rows.map((r) => (
                <Row
                  key={r.id}
                  row={r}
                  categoryColumn={categoryColumn}
                  categoryGroups={categoryGroups}
                  categoryName={categoryName}
                  accountName={accountName}
                  showAccount={showAccount}
                  selection={selection}
                  onTransactionDetails={onTransactionDetails}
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
    </MoneyColumns>
    </div>
  );
}

function netTone(cents: number): string {
  return cents > 0 ? "text-positive" : "text-muted-foreground";
}

const HEADING_TAG = { 3: "h3", 4: "h4", 5: "h5" } as const;

/** The net is the server's. */
function DayHeading({ date, today, netCents, level }: { date: string; today: string | null; netCents: number | null; level: 3 | 4 | 5 }) {
  const Heading = HEADING_TAG[level];
  return (
    <div className="sticky top-0 z-heading flex h-10 items-center justify-between gap-3 border-b bg-background px-4 text-sm">
      <Heading data-register-day tabIndex={-1} className="rounded-sm font-bold focus-ring">{dayHeading(date, today)}</Heading>
      {netCents === null ? null : <Money cents={netCents} className={cn("font-medium", netTone(netCents))} />}
    </div>
  );
}

/** The net is left out when the server figures cannot give it whole. */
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

function TransactionNote({ notes }: { notes: string }) {
  return (
    <span className="flex min-w-0 items-baseline gap-1">
      <span className="sr-only">Note</span>
      <span className="max-w-64 truncate" title={notes}>{notes}</span>
    </span>
  );
}

export function RowTags({ tags }: { tags: string[] }) {
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-1">
      <span className="sr-only">Tags</span>
      {tags.map((tag) => <Badge key={tag} variant="secondary" className="h-5 max-w-40 px-2 font-medium"><span className="truncate" title={tag}>{tag}</span></Badge>)}
    </span>
  );
}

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
  row: Transaction;
  categoryColumn: boolean;
  categoryGroups: CatGroup[];
  categoryName: (id: string | null) => string | null;
  accountName: (id: string) => string;
  showAccount: boolean;
  selection?: SelectionApi;
  onTransactionDetails: (transaction: Transaction) => void;
  timeZone: string | null;
};

function sameRowProps(a: RegisterRowProps, b: RegisterRowProps): boolean {
  return a.row === b.row &&
    a.categoryColumn === b.categoryColumn &&
    a.categoryGroups === b.categoryGroups &&
    a.categoryName === b.categoryName &&
    a.accountName === b.accountName &&
    a.showAccount === b.showAccount &&
    a.onTransactionDetails === b.onTransactionDetails &&
    a.timeZone === b.timeZone &&
    a.selection?.toggle === b.selection?.toggle &&
    !!a.selection === !!b.selection &&
    a.selection?.isSelected(a.row.id) === b.selection?.isSelected(b.row.id);
}

const CHECKBOX_SLOT =
  "flex items-center justify-center [@media(hover:hover)]:absolute [@media(hover:hover)]:inset-0 [@media(hover:hover)]:z-raised [@media(hover:hover)]:rounded-full [@media(hover:hover)]:border [@media(hover:hover)]:border-input [@media(hover:hover)]:bg-background [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/media:opacity-100 [@media(hover:hover)]:group-focus-within/media:opacity-100 [@media(hover:hover)]:group-data-[selecting=true]/register:opacity-100";
const AVATAR_UNDER_CHECKBOX =
  "transition-opacity [@media(hover:hover)]:group-hover/media:opacity-0 [@media(hover:hover)]:group-focus-within/media:opacity-0 [@media(hover:hover)]:group-data-[selecting=true]/register:opacity-0";

const REGISTER_GRID = "grid grid-cols-[var(--register-media-width)_minmax(0,1fr)_11rem_minmax(8rem,1fr)]";
const PAYEE_COLUMN = "min-w-0 gap-0.5";
const CATEGORY_COLUMN = "flex min-w-0 items-center text-sm text-muted-foreground";
const CATEGORY_COLUMN_QUERY = "(min-width: 40rem)";

const Row = memo(function Row({
  row: txn,
  categoryColumn,
  categoryGroups,
  categoryName,
  accountName,
  showAccount,
  selection,
  onTransactionDetails,
  timeZone,
}: RegisterRowProps) {
  const isTransfer = !!txn.transferGroupId;
  const isRowSelected = !!selection?.isSelected(txn.id);
  const title = rowTitle(txn, accountName);
  const entry = `${title}, ${rowDescription(txn)}`;

  const category = isTransfer ? (
    <span>Transfer</span>
  ) : (
    <span className={cn(ABOVE_ROW, "max-w-full")}>
      <CategoryCell
        transactionId={txn.id}
        entry={entry}
        categoryId={txn.categoryId}
        categoryName={categoryName(txn.categoryId)}
        groups={categoryGroups}
      />
    </span>
  );
  const details: ReactNode[] = categoryColumn ? [] : [category];
  if (showAccount) details.push(<span className="wrap-anywhere">{accountName(txn.accountId)}</span>);
  if (categoryColumn && txn.occurredAt != null && timeZone) {
    details.push(<span className="tabular-nums">{formatTimeOfDay(txn.occurredAt, timeZone)}</span>);
  }
  if (txn.notes) details.push(<TransactionNote notes={txn.notes} />);

  return (
    <Item
      role="listitem"
      data-selected={isRowSelected || undefined}
      className={cn(
        "group/row relative flex-nowrap gap-3 max-sm:gap-2 max-sm:px-3 max-sm:py-1 rounded-none border-0 border-b border-border px-4 py-2 hover:bg-muted/50",
        isRowSelected && "bg-accent/60 hover:bg-accent/60",
        categoryColumn && REGISTER_GRID,
      )}
    >
      <ItemMedia className="group/media relative gap-3">
        {selection && !isTransfer ? (
          <span className={CHECKBOX_SLOT}>
            <Checkbox
              className={ABOVE_ROW}
              checked={isRowSelected}
              onCheckedChange={() => selection.toggle(txn.id)}
              aria-label={`Select ${entry}`}
            />
          </span>
        ) : null}
        <RowMark txn={txn} categoryLabel={categoryName(txn.categoryId) ?? ""} className={selection && !isTransfer ? AVATAR_UNDER_CHECKBOX + " max-sm:hidden" : undefined} />
      </ItemMedia>

      <ItemContent className={PAYEE_COLUMN}>
        <ItemTitle className="max-w-full">
          <button
            type="button"
            data-row-open
            className="line-clamp-2 min-w-0 wrap-anywhere text-start after:absolute after:inset-0 outline-hidden focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-ring"
            aria-label={`Transaction details for ${entry}`}
            onClick={() => onTransactionDetails(txn)}
          >
            {title}
          </button>
        </ItemTitle>
        <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted-foreground">
          <DotList items={details} />
          {txn.tags.length ? <RowTags tags={txn.tags} /> : null}
        </div>
      </ItemContent>

      {categoryColumn ? <div data-slot="register-category" className={CATEGORY_COLUMN}>{category}</div> : null}

      <ItemActions className="ms-auto shrink-0 gap-1.5">
        <RowAmount cents={txn.amountCents} flow={rowFlow(txn)} />
        <RowState transaction={txn} title={title} />
      </ItemActions>
    </Item>
  );
}, sameRowProps);
