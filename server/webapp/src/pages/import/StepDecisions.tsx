import { useState } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { fmtExact } from "@/lib/money";
import { cn } from "cn";
import { formatEntryDate } from "./detect";
import { ExpandableList } from "./ExpandableList";
import type { ImportEntry, ImportPreviewReport, MixedCategory, PendingEntry, RefusedCode, RefusedIssue } from "./types";

export interface ExistingCategoryOption {
  id: string;
  name: string;
  groupName: string;
  isIncome: boolean;
}

/** A category the file names. `key` is how its entries name it, with the group in front if the file has groups. */
export interface FileCategoryOption {
  key: string;
  name: string;
  isIncome: boolean;
  /** Set when it goes into a category the ledger already has. */
  categoryId?: string;
}

export type CategoryDecision =
  | { mode: "existing"; categoryId: string }
  | { mode: "new_expense" }
  | { mode: "new_refund" }
  | { mode: "new_income" }
  | { mode: "undecided" };

export interface InflowDecision {
  kind: "" | "income" | "refund";
  categoryMode: "existing" | "file" | "new";
  categoryId: string;
  /** The key of a category this import makes. */
  fileCategory?: string;
  newCategoryName: string;
}

export function inflowComplete(decision: InflowDecision | undefined): boolean {
  if (!decision || !decision.kind) return false;
  if (decision.categoryMode === "file") return Boolean(decision.fileCategory);
  return decision.categoryMode === "existing"
    ? decision.categoryId !== ""
    : decision.newCategoryName.trim() !== "";
}

const HAS_CONTROL = new Set<RefusedCode>(["bad_row", "possible_transfer", "inflow_needs_category", "inflow_category_kind", "invalid_category"]);

export function normalizeName(name: string): string {
  return name.trim().toLowerCase();
}

export function StepDecisions({
  headingRef,
  duplicatesRef,
  sourceCategories,
  existingCategories,
  fileCategories,
  matchesFor,
  categoryDecisions,
  inflowOnlyCategories,
  mixedCategories,
  onCategoryChange,
  inflowEntries,
  inflowDecisions,
  onInflowsChange,
  transferEntries,
  pairs,
  ordinary,
  onTransfersChange,
  badRows,
  leaveOut,
  onLeaveOutChange,
  duplicateRows,
  keepDuplicates,
  onKeepDuplicatesChange,
  deletedRows,
  restoreDeleted,
  onRestoreDeletedChange,
  preview,
  previewBusy,
  onBack,
  onBackToFile,
  onContinue,
  canContinue,
}: {
  headingRef: React.RefObject<HTMLHeadingElement | null>;
  duplicatesRef: React.RefObject<HTMLElement | null>;
  sourceCategories: string[];
  existingCategories: ExistingCategoryOption[];
  fileCategories: FileCategoryOption[];
  matchesFor: (name: string) => ExistingCategoryOption[];
  categoryDecisions: Record<string, CategoryDecision>;
  inflowOnlyCategories: Map<string, number>;
  mixedCategories: Map<string, MixedCategory>;
  onCategoryChange: (name: string, next: CategoryDecision) => void;
  inflowEntries: ImportEntry[];
  inflowDecisions: Record<number, InflowDecision>;
  onInflowsChange: (updates: Record<number, InflowDecision>) => void;
  transferEntries: ImportEntry[];
  pairs: [number, number][];
  ordinary: number[];
  onTransfersChange: (nextPairs: [number, number][], nextOrdinary: number[]) => void;
  badRows: RefusedIssue[];
  leaveOut: number[];
  onLeaveOutChange: (next: number[]) => void;
  duplicateRows: (PendingEntry & { matchId: string })[];
  keepDuplicates: number[];
  onKeepDuplicatesChange: (next: number[]) => void;
  deletedRows: PendingEntry[];
  restoreDeleted: number[];
  onRestoreDeletedChange: (next: number[]) => void;
  preview: ImportPreviewReport | null;
  previewBusy: boolean;
  onBack: () => void;
  onBackToFile: () => void;
  onContinue: () => void;
  canContinue: boolean;
}) {
  const existingByGroup = new Map<string, ExistingCategoryOption[]>();
  const duplicateNames = new Set<string>();
  const seenNames = new Set<string>();
  for (const cat of existingCategories) {
    const key = normalizeName(cat.name);
    if (seenNames.has(key)) duplicateNames.add(key);
    seenNames.add(key);
    const list = existingByGroup.get(cat.groupName) ?? [];
    list.push(cat);
    existingByGroup.set(cat.groupName, list);
  }

  const inflowOptions = (isIncome: boolean): InflowOptions => ({
    // One that goes into a category of the ledger is in that list already.
    file: fileCategories.filter(c => c.isIncome === isIncome && !c.categoryId),
    ledger: existingCategories.filter(c => c.isIncome === isIncome)
      .map(c => ({ id: c.id, label: duplicateNames.has(normalizeName(c.name)) ? `${c.groupName} · ${c.name}` : c.name })),
  });
  const incomeOptions = inflowOptions(true);
  const refundOptions = inflowOptions(false);

  const asks = (name: string) => mixedCategories.has(name) || inflowOnlyCategories.has(name);
  // Questions come first and are never behind "Show all". Those without a suggestion lead, then suggested income, because spending with refunds is common.
  const urgency = (name: string) => [undefined, null, true, false].indexOf(mixedCategories.get(name)?.income);
  const asked = sourceCategories.filter(asks).sort((a, b) => urgency(a) - urgency(b));
  const orderedCategories = [...asked, ...sourceCategories.filter(name => !asks(name))];
  // A category that goes into one the ledger already has takes its kind from there.
  const mixedCount = asked.filter(name => mixedCategories.has(name) && categoryDecisions[name]?.mode !== "existing").length;

  const leaveSet = new Set(leaveOut);
  const keepSet = new Set(keepDuplicates);
  const restoreSet = new Set(restoreDeleted);

  const badByReason = new Map<string, RefusedIssue[]>();
  for (const item of badRows) {
    const list = badByReason.get(item.reason);
    if (list) list.push(item);
    else badByReason.set(item.reason, [item]);
  }

  // Everything else has its own control below.
  const others = (preview?.refused ?? []).filter(r => !HAS_CONTROL.has(r.code));
  const invalidCategoryIssues = (preview?.refused ?? []).filter(r => r.code === "invalid_category");

  // Group inflows by payee name so 40 salaries from one employer are one choice.
  const inflowsByPayee = new Map<string, { label: string; rows: ImportEntry[] }>();
  for (const entry of inflowEntries) {
    const key = normalizeName(entry.payeeName ?? "");
    const existing = inflowsByPayee.get(key);
    if (existing) existing.rows.push(entry);
    else inflowsByPayee.set(key, { label: entry.payeeName?.trim() || "No payee", rows: [entry] });
  }

  // Group possible transfers by date + absolute amount.
  const transferGroups = new Map<string, ImportEntry[]>();
  for (const entry of transferEntries) {
    const key = `${entry.date}:${Math.abs(entry.amountCents)}`;
    const list = transferGroups.get(key) ?? [];
    list.push(entry);
    transferGroups.set(key, list);
  }

  const leftOutDuplicates = duplicateRows.filter(r => !keepSet.has(r.row));
  const leftOutDuplicatesTotal = leftOutDuplicates.reduce((sum, r) => sum + Math.abs(r.amountCents), 0);

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2 ref={headingRef} tabIndex={-1} className="focus-ring rounded-sm">
            Decisions
          </h2>
        </CardTitle>
        <CardDescription>Review what needs a choice before the final preview.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-6">
        {others.length > 0 && (
          <Alert variant="destructive">
            <AlertTitle>Change these before you import</AlertTitle>
            <AlertDescription>
              <ExpandableList items={others} limit={5} keyOf={(_, i) => i} renderItem={item => <>Row {item.row}: {item.reason}</>} />
            </AlertDescription>
          </Alert>
        )}
        {sourceCategories.length > 0 && (
          <section aria-labelledby="dec-categories-heading" className="flex flex-col gap-3">
            <h3 id="dec-categories-heading" className="text-sm font-semibold">Categories in the file</h3>
            {invalidCategoryIssues.length > 0 && (
              <Alert variant="destructive">
                <AlertTitle>{invalidCategoryIssues[0]!.reason}</AlertTitle>
              </Alert>
            )}
            {mixedCount > 0 && (
              <p className="text-sm text-muted-foreground">
                {mixedCount === 1 ? "One category has" : `${mixedCount.toLocaleString()} categories have`} money both in and out. Check whether {mixedCount === 1 ? "it is" : "each is"} income or spending.
              </p>
            )}
            <ExpandableList
              items={orderedCategories}
              limit={Math.max(10, asked.length)}
              keyOf={name => name}
              renderItem={(name, idx) => {
                const decision = categoryDecisions[name] ?? { mode: "undecided" };
                const mixed = mixedCategories.get(name);
                const inflowCount = mixed ? undefined : inflowOnlyCategories.get(name);
                const matches = matchesFor(name);
                const ambiguousExisting = matches.length > 1;
                const value = decision.mode === "existing"
                  ? `cat:${decision.categoryId}`
                  : decision.mode === "undecided"
                    ? ""
                    : decision.mode;
                const selectId = `dec-cat-${idx}`;

                return (
                  <div className="flex flex-col gap-2 rounded-xl border p-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <label htmlFor={selectId} className="font-medium wrap-anywhere">{name}</label>
                        {inflowCount !== undefined && (
                          <Badge variant="secondary">
                            {inflowCount.toLocaleString()} {inflowCount === 1 ? "entry" : "entries"} · money in only
                          </Badge>
                        )}
                      </div>
                      {mixed && (
                        <p className="text-xs text-muted-foreground tabular-nums">
                          {fmtExact(mixed.inCents)} in ({mixed.inCount.toLocaleString()}) · {fmtExact(mixed.outCents)} out ({mixed.outCount.toLocaleString()})
                        </p>
                      )}
                      {ambiguousExisting && decision.mode === "undecided" && (
                        <p className="text-xs text-destructive">
                          {matches.length} categories are named “{matches[0]!.name}”. Choose which one to use, or make a new one.
                        </p>
                      )}
                      {(mixed || inflowCount !== undefined) && decision.mode === "undecided" && !ambiguousExisting && (
                        <p className="text-xs text-muted-foreground">Choose whether this is income or {mixed ? "spending" : "refunds"}.</p>
                      )}
                    </div>
                    <NativeSelect
                      id={selectId}
                      className="sm:w-64"
                      value={value}
                      aria-invalid={decision.mode === "undecided" || undefined}
                      onChange={event => {
                        const next = event.target.value;
                        if (next === "") onCategoryChange(name, { mode: "undecided" });
                        else if (next === "new_income") onCategoryChange(name, { mode: "new_income" });
                        else if (next === "new_refund") onCategoryChange(name, { mode: "new_refund" });
                        else if (next === "new_expense") onCategoryChange(name, { mode: "new_expense" });
                        else if (next.startsWith("cat:")) onCategoryChange(name, { mode: "existing", categoryId: next.slice(4) });
                      }}
                    >
                      {decision.mode === "undecided" && <NativeSelectOption value="">Choose…</NativeSelectOption>}
                      <optgroup label="Create new">
                        {mixed || inflowCount !== undefined || decision.mode === "new_income" || decision.mode === "new_refund" ? (
                          <>
                            <NativeSelectOption value="new_income">Make new income category</NativeSelectOption>
                            <NativeSelectOption value="new_refund">Make new expense category{mixed ? "" : " (refunds)"}</NativeSelectOption>
                          </>
                        ) : (
                          <NativeSelectOption value="new_expense">Make new category</NativeSelectOption>
                        )}
                      </optgroup>
                      {[...existingByGroup.entries()].map(([groupName, cats]) => (
                        <optgroup key={groupName} label={groupName}>
                          {cats.map(cat => (
                            <NativeSelectOption key={cat.id} value={`cat:${cat.id}`}>
                              {duplicateNames.has(normalizeName(cat.name)) ? `${cat.groupName} · ${cat.name}` : cat.name}
                            </NativeSelectOption>
                          ))}
                        </optgroup>
                      ))}
                    </NativeSelect>
                  </div>
                );
              }}
            />
          </section>
        )}

        {inflowEntries.length > 0 && (
          <section aria-labelledby="dec-inflows-heading" className="flex flex-col gap-3 border-t pt-4 first:border-t-0 first:pt-0">
            <h3 id="dec-inflows-heading" className="text-sm font-semibold">
              Money in without a category ({inflowEntries.length.toLocaleString()})
            </h3>
            {inflowEntries.length > 1 && (
              <InflowBulkBar
                label={`Apply to all ${inflowEntries.length.toLocaleString()} entries`}
                incomeOptions={incomeOptions}
                refundOptions={refundOptions}
                onApply={decision => {
                  const updates: Record<number, InflowDecision> = {};
                  for (const row of inflowEntries) updates[row.row] = decision;
                  onInflowsChange(updates);
                }}
              />
            )}
            <ExpandableList
              items={[...inflowsByPayee.entries()]}
              limit={10}
              keyOf={([key]) => key}
              renderItem={([, group], idx) => (
                <InflowPayeeGroup
                  idBase={`inflow-group-${idx}`}
                  label={group.label}
                  rows={group.rows}
                  decisions={inflowDecisions}
                  incomeOptions={incomeOptions}
                  refundOptions={refundOptions}
                  onUpdate={onInflowsChange}
                />
              )}
            />
          </section>
        )}

        {transferEntries.length > 0 && (
          <section aria-labelledby="dec-transfers-heading" className="flex flex-col gap-3 border-t pt-4 first:border-t-0 first:pt-0">
            <h3 id="dec-transfers-heading" className="text-sm font-semibold">Possible transfers</h3>
            <ExpandableList
              items={[...transferGroups.entries()]}
              limit={5}
              keyOf={([key]) => key}
              renderItem={([key, groupRows], idx) => (
                <TransferGroupCard
                  idBase={`transfer-group-${idx}-${key}`}
                  rows={groupRows}
                  pairs={pairs}
                  ordinary={ordinary}
                  onChange={onTransfersChange}
                />
              )}
            />
          </section>
        )}

        {badRows.length > 0 && (
          <section aria-labelledby="dec-bad-rows-heading" className="flex flex-col gap-3 border-t pt-4 first:border-t-0 first:pt-0">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 id="dec-bad-rows-heading" className="text-sm font-semibold">
                Rows that can’t be read ({badRows.length.toLocaleString()})
              </h3>
              <Button type="button" variant="link" size="inline" onClick={onBackToFile}>
                Change file settings
              </Button>
            </div>
            <div className="flex flex-col gap-3">
              {[...badByReason].map(([reason, issues], idx) => {
                const rows = issues.map(issue => issue.row);
                const allLeft = rows.every(r => leaveSet.has(r));
                const checkId = `leave-out-group-${idx}`;
                return (
                  <div key={reason} className="flex flex-col gap-2 rounded-xl border p-3 text-sm">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <p className="font-medium wrap-anywhere">{reason}</p>
                      <Badge variant="secondary">{rows.length.toLocaleString()} {rows.length === 1 ? "row" : "rows"}</Badge>
                    </div>
                    <ExpandableList
                      items={issues}
                      limit={5}
                      className="flex flex-col gap-1 text-xs text-muted-foreground wrap-anywhere"
                      keyOf={issue => issue.row}
                      renderItem={issue => <>Row {issue.row}{issue.text && `: ${issue.text}`}</>}
                    />
                    <div className="flex items-center gap-2 pt-1">
                      <Checkbox
                        id={checkId}
                        checked={allLeft}
                        onCheckedChange={checked => {
                          const next = new Set(leaveSet);
                          for (const r of rows) {
                            if (checked) next.add(r);
                            else next.delete(r);
                          }
                          onLeaveOutChange([...next].sort((a, b) => a - b));
                        }}
                      />
                      <label htmlFor={checkId} className="cursor-pointer font-medium">
                        {rows.length === 1 ? `Leave out row ${rows[0]}` : `Leave out these ${rows.length.toLocaleString()} rows`}
                      </label>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {duplicateRows.length > 0 && (
          <section ref={duplicatesRef} tabIndex={-1} aria-labelledby="dec-dups-heading" className="flex flex-col gap-3 border-t pt-4 outline-none first:border-t-0 first:pt-0">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 id="dec-dups-heading" className="text-sm font-semibold">Likely duplicates</h3>
              <span className="text-xs text-muted-foreground tabular-nums">
                {leftOutDuplicates.length.toLocaleString()} left out · {fmtExact(leftOutDuplicatesTotal)}
              </span>
            </div>
            <p className="text-sm text-muted-foreground">Left out unless you choose to keep them.</p>
            <ExpandableList
              items={duplicateRows}
              limit={5}
              keyOf={r => r.row}
              renderItem={row => {
                const kept = keepSet.has(row.row);
                const id = `dup-${row.row}`;
                return (
                  <div className="flex items-center justify-between gap-3 rounded-lg border p-3 text-sm">
                    <div className="flex min-w-0 items-start gap-2.5">
                      <Checkbox
                        id={id}
                        checked={kept}
                        className="mt-0.5"
                        onCheckedChange={checked => {
                          const next = new Set(keepSet);
                          if (checked) next.add(row.row);
                          else next.delete(row.row);
                          onKeepDuplicatesChange([...next].sort((a, b) => a - b));
                        }}
                      />
                      <label htmlFor={id} className="flex min-w-0 cursor-pointer flex-col gap-0.5">
                        <span className="font-medium wrap-anywhere">
                          {formatEntryDate(row.date)} · {row.payeeName || "No payee"}
                        </span>
                        <span className="text-xs text-muted-foreground wrap-anywhere">
                          Row {row.row} · {row.account} · {kept ? "Kept" : "Left out"}
                        </span>
                      </label>
                    </div>
                    <span className={cn("font-semibold whitespace-nowrap tabular-nums", row.amountCents > 0 && "text-money-in")}>
                      {fmtExact(row.amountCents)}
                    </span>
                  </div>
                );
              }}
            />
          </section>
        )}

        {deletedRows.length > 0 && (
          <section aria-labelledby="dec-deleted-heading" className="flex flex-col gap-3 border-t pt-4 first:border-t-0 first:pt-0">
            <h3 id="dec-deleted-heading" className="text-sm font-semibold">
              Deleted since the last import ({deletedRows.length.toLocaleString()})
            </h3>
            <p className="text-sm text-muted-foreground">Left out unless you bring them back.</p>
            <ExpandableList
              items={deletedRows}
              limit={5}
              keyOf={r => r.row}
              renderItem={row => {
                const restored = restoreSet.has(row.row);
                const id = `del-${row.row}`;
                return (
                  <div className="flex items-center justify-between gap-3 rounded-lg border p-3 text-sm">
                    <div className="flex min-w-0 items-start gap-2.5">
                      <Checkbox
                        id={id}
                        checked={restored}
                        className="mt-0.5"
                        onCheckedChange={checked => {
                          const next = new Set(restoreSet);
                          if (checked) next.add(row.row);
                          else next.delete(row.row);
                          onRestoreDeletedChange([...next].sort((a, b) => a - b));
                        }}
                      />
                      <label htmlFor={id} className="flex min-w-0 cursor-pointer flex-col gap-0.5">
                        <span className="font-medium wrap-anywhere">
                          {formatEntryDate(row.date)} · {row.payeeName || "No payee"}
                        </span>
                        <span className="text-xs text-muted-foreground wrap-anywhere">
                          Row {row.row} · {row.account} · {restored ? "Bring back" : "Left out"}
                        </span>
                      </label>
                    </div>
                    <span className={cn("font-semibold whitespace-nowrap tabular-nums", row.amountCents > 0 && "text-money-in")}>
                      {fmtExact(row.amountCents)}
                    </span>
                  </div>
                );
              }}
            />
          </section>
        )}

        {previewBusy && <p role="status" className="text-sm text-muted-foreground">Updating preview…</p>}
      </CardContent>
      <CardFooter className="flex-wrap justify-between gap-2 border-t">
        <Button type="button" variant="ghost" onClick={onBack}>Back</Button>
        <Button type="button" disabled={!canContinue || previewBusy} onClick={onContinue}>
          Continue to preview
        </Button>
      </CardFooter>
    </Card>
  );
}

interface InflowOptions {
  file: FileCategoryOption[];
  ledger: { id: string; label: string }[];
}

function InflowControlFields({
  idBase,
  value,
  incomeOptions,
  refundOptions,
  onChange,
}: {
  idBase: string;
  value: InflowDecision;
  incomeOptions: InflowOptions;
  refundOptions: InflowOptions;
  onChange: (next: InflowDecision) => void;
}) {
  const { file, ledger } = value.kind === "income" ? incomeOptions : refundOptions;
  const selectVal = value.categoryMode === "new" ? "__new__"
    : value.categoryMode === "file" ? `file:${value.fileCategory}`
      : value.categoryId ? `cat:${value.categoryId}` : "";

  return (
    <div className="grid gap-2 sm:grid-cols-3">
      <Field>
        <NativeSelect
          id={`${idBase}-kind`}
          aria-label="Income or refund"
         
          value={value.kind}
          onChange={event => {
            const kind = event.target.value as "" | "income" | "refund";
            if (!kind) {
              onChange({ kind: "", categoryMode: "existing", categoryId: "", newCategoryName: "" });
              return;
            }
            const options = kind === "income" ? incomeOptions : refundOptions;
            const any = options.file.length + options.ledger.length;
            onChange({ kind, categoryMode: any ? "existing" : "new", categoryId: "", newCategoryName: any ? "" : value.newCategoryName });
          }}
        >
          <NativeSelectOption value="">Income or refund…</NativeSelectOption>
          <NativeSelectOption value="income">Income</NativeSelectOption>
          <NativeSelectOption value="refund">Refund</NativeSelectOption>
        </NativeSelect>
      </Field>
      <Field>
        <NativeSelect
          id={`${idBase}-cat`}
          aria-label="Category"
         
          disabled={!value.kind}
          value={selectVal}
          onChange={event => {
            const raw = event.target.value;
            if (raw === "") {
              onChange({ ...value, categoryMode: "existing", categoryId: "" });
            } else if (raw === "__new__") {
              onChange({ ...value, categoryMode: "new", categoryId: "" });
            } else if (raw.startsWith("file:")) {
              onChange({ ...value, categoryMode: "file", fileCategory: raw.slice(5), categoryId: "", newCategoryName: "" });
            } else {
              onChange({ ...value, categoryMode: "existing", categoryId: raw.slice(4), newCategoryName: "" });
            }
          }}
        >
          <NativeSelectOption value="">Choose category…</NativeSelectOption>
          {value.kind && file.length > 0 && (
            <optgroup label="From this file">
              {file.map(cat => <NativeSelectOption key={cat.key} value={`file:${cat.key}`}>{cat.key}</NativeSelectOption>)}
            </optgroup>
          )}
          {value.kind && ledger.length > 0 && (
            <optgroup label="Already in Worthnook">
              {ledger.map(cat => <NativeSelectOption key={cat.id} value={`cat:${cat.id}`}>{cat.label}</NativeSelectOption>)}
            </optgroup>
          )}
          <NativeSelectOption value="__new__">New category…</NativeSelectOption>
        </NativeSelect>
      </Field>
      {value.kind && value.categoryMode === "new" && (
        <Field>
          <Input
            id={`${idBase}-new-name`}
            aria-label="New category name"
            placeholder={value.kind === "income" ? "Salary" : "Category name"}
            maxLength={200}
            value={value.newCategoryName}
            onChange={event => onChange({ ...value, newCategoryName: event.target.value })}
          />
        </Field>
      )}
    </div>
  );
}

const EMPTY_INFLOW: InflowDecision = { kind: "", categoryMode: "existing", categoryId: "", newCategoryName: "" };

function InflowBulkBar({
  label,
  incomeOptions,
  refundOptions,
  onApply,
}: {
  label: string;
  incomeOptions: InflowOptions;
  refundOptions: InflowOptions;
  onApply: (decision: InflowDecision) => void;
}) {
  const [draft, setDraft] = useState<InflowDecision>(EMPTY_INFLOW);
  return (
    <div className="flex flex-col gap-3 rounded-xl bg-muted/40 p-3">
      <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{label}</p>
      <InflowControlFields
        idBase="inflow-all"
        value={draft}
        incomeOptions={incomeOptions}
        refundOptions={refundOptions}
        onChange={setDraft}
      />
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="self-start"
        disabled={!inflowComplete(draft)}
        onClick={() => onApply(draft)}
      >
        Apply to all
      </Button>
    </div>
  );
}

function InflowPayeeGroup({
  idBase,
  label,
  rows,
  decisions,
  incomeOptions,
  refundOptions,
  onUpdate,
}: {
  idBase: string;
  label: string;
  rows: ImportEntry[];
  decisions: Record<number, InflowDecision>;
  incomeOptions: InflowOptions;
  refundOptions: InflowOptions;
  onUpdate: (updates: Record<number, InflowDecision>) => void;
}) {
  const [showRows, setShowRows] = useState(false);
  const totalCents = rows.reduce((sum, r) => sum + r.amountCents, 0);
  const firstDec = decisions[rows[0]!.row] ?? EMPTY_INFLOW;
  const allDecided = rows.every(r => inflowComplete(decisions[r.row]));

  const applyGroup = (next: InflowDecision) => {
    const updates: Record<number, InflowDecision> = {};
    for (const row of rows) updates[row.row] = next;
    onUpdate(updates);
  };

  return (
    <section aria-label={label} className="flex flex-col gap-3 rounded-xl border p-3 text-sm">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <strong className="wrap-anywhere">{label}</strong>
          <span className="text-xs text-muted-foreground">
            {rows.length.toLocaleString()} {rows.length === 1 ? "entry" : "entries"}
          </span>
          {allDecided ? <Badge variant="secondary">Set</Badge> : <Badge variant="outline">Needs choice</Badge>}
        </div>
        <span className="font-semibold text-money-in whitespace-nowrap tabular-nums">{fmtExact(totalCents)}</span>
      </div>

      <InflowControlFields
        idBase={idBase}
        value={firstDec}
        incomeOptions={incomeOptions}
        refundOptions={refundOptions}
        onChange={applyGroup}
      />

      {rows.length > 1 && (
        <div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-expanded={showRows}
            onClick={() => setShowRows(v => !v)}
          >
            {showRows ? "Hide individual rows" : `Change individual rows (${rows.length.toLocaleString()})`}
          </Button>
          {showRows && (
            <div className="mt-2 border-t pt-2">
              <ExpandableList
                items={rows}
                limit={5}
                keyOf={r => r.row}
                renderItem={row => {
                  const rowDec = decisions[row.row] ?? EMPTY_INFLOW;
                  return (
                    <div className="flex flex-col gap-2 rounded-lg bg-muted/30 p-2.5">
                      <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
                        <span>Row {row.row} · {formatEntryDate(row.date)} · {row.account}{row.notes ? ` · ${row.notes}` : ""}</span>
                        <span className="font-semibold text-money-in tabular-nums">{fmtExact(row.amountCents)}</span>
                      </div>
                      <InflowControlFields
                        idBase={`${idBase}-r${row.row}`}
                        value={rowDec}
                        incomeOptions={incomeOptions}
                        refundOptions={refundOptions}
                        onChange={next => onUpdate({ [row.row]: next })}
                      />
                    </div>
                  );
                }}
              />
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function TransferGroupCard({
  idBase,
  rows,
  pairs,
  ordinary,
  onChange,
}: {
  idBase: string;
  rows: ImportEntry[];
  pairs: [number, number][];
  ordinary: number[];
  onChange: (nextPairs: [number, number][], nextOrdinary: number[]) => void;
}) {
  const ordinarySet = new Set(ordinary);
  const partnerOf = (row: number): number | null => {
    for (const [a, b] of pairs) {
      if (a === row) return b;
      if (b === row) return a;
    }
    return null;
  };

  const setPair = (rowA: number, rowB: number) => {
    const cleaned = pairs.filter(([a, b]) => a !== rowA && b !== rowA && a !== rowB && b !== rowB);
    cleaned.push([rowA, rowB]);
    const nextOrd = ordinary.filter(r => r !== rowA && r !== rowB);
    onChange(cleaned, nextOrd);
  };

  const setSeparate = (targetRows: number[]) => {
    const targets = new Set(targetRows);
    const cleaned = pairs.filter(([a, b]) => !targets.has(a) && !targets.has(b));
    const nextOrd = [...new Set([...ordinary, ...targetRows])].sort((a, b) => a - b);
    onChange(cleaned, nextOrd);
  };

  const clearRow = (row: number) => {
    const cleaned = pairs.filter(([a, b]) => a !== row && b !== row);
    const nextOrd = ordinary.filter(r => r !== row);
    onChange(cleaned, nextOrd);
  };

  // Common 2-row opposite pair across two accounts.
  if (rows.length === 2 && rows[0]!.amountCents === -rows[1]!.amountCents && rows[0]!.account !== rows[1]!.account) {
    const [out, into] = rows[0]!.amountCents < 0 ? [rows[0]!, rows[1]!] : [rows[1]!, rows[0]!];
    const isPaired = partnerOf(out.row) === into.row;
    const isSeparate = ordinarySet.has(out.row) && ordinarySet.has(into.row);
    return (
      <div className="flex flex-col gap-3 rounded-xl border p-3 text-sm">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <span className="font-medium">
            {formatEntryDate(out.date)} · {out.account} → {into.account}
          </span>
          <span className="font-semibold whitespace-nowrap tabular-nums">{fmtExact(Math.abs(out.amountCents))}</span>
        </div>
        <p className="text-xs text-muted-foreground wrap-anywhere">
          Row {out.row}: {[out.payeeName, out.notes].filter(Boolean).join(" · ") || "No details"}
          {" · "}
          Row {into.row}: {[into.payeeName, into.notes].filter(Boolean).join(" · ") || "No details"}
        </p>
        <fieldset className="flex flex-wrap gap-4">
          <legend className="sr-only">Transfer choice for rows {out.row} and {into.row}</legend>
          <label className="flex cursor-pointer items-center gap-2">
            <input
              type="radio"
              className="accent-primary"
              name={idBase}
              checked={isPaired}
              onChange={() => setPair(out.row, into.row)}
            />
            <span>Pair as transfer</span>
          </label>
          <label className="flex cursor-pointer items-center gap-2">
            <input
              type="radio"
              className="accent-primary"
              name={idBase}
              checked={isSeparate}
              onChange={() => setSeparate([out.row, into.row])}
            />
            <span>Keep as separate entries</span>
          </label>
        </fieldset>
      </div>
    );
  }

  // Multi-row or unmatched transfer candidates.
  return (
    <div className="flex flex-col gap-3 rounded-xl border p-3 text-sm">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="font-medium">{formatEntryDate(rows[0]!.date)}</span>
        <span className="font-semibold tabular-nums">{fmtExact(Math.abs(rows[0]!.amountCents))}</span>
      </div>
      <ul className="flex flex-col gap-2">
        {rows.map(row => {
          const partner = partnerOf(row.row);
          const isSep = ordinarySet.has(row.row);
          const compatible = rows.filter(other => other.row !== row.row && other.amountCents === -row.amountCents && other.account !== row.account);
          const val = partner !== null ? `pair:${partner}` : isSep ? "separate" : "";
          const selectId = `${idBase}-r${row.row}`;
          return (
            <li key={row.row} className="flex flex-col gap-2 rounded-lg bg-muted/30 p-2.5 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0 flex-1">
                <label htmlFor={selectId} className="font-medium wrap-anywhere">
                  Row {row.row} · {row.account} ({fmtExact(row.amountCents)})
                </label>
                {(row.payeeName || row.notes) && (
                  <p className="text-xs text-muted-foreground wrap-anywhere">
                    {[row.payeeName, row.notes].filter(Boolean).join(" · ")}
                  </p>
                )}
              </div>
              <NativeSelect
                id={selectId}
                className="sm:w-60"
                value={val}
                onChange={event => {
                  const chosen = event.target.value;
                  if (chosen === "") clearRow(row.row);
                  else if (chosen === "separate") setSeparate([row.row]);
                  else if (chosen.startsWith("pair:")) setPair(row.row, Number(chosen.slice(5)));
                }}
              >
                <NativeSelectOption value="">Choose…</NativeSelectOption>
                {compatible.map(other => (
                  <NativeSelectOption key={other.row} value={`pair:${other.row}`}>
                    Pair with row {other.row} ({other.account})
                  </NativeSelectOption>
                ))}
                <NativeSelectOption value="separate">Keep as separate entry</NativeSelectOption>
              </NativeSelect>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
