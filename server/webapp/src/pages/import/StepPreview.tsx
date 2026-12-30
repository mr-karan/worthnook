import { useState } from "react";
import { Link } from "react-router";
import { CheckCircle2 } from "lucide-react";

import { accountKindLabel } from "@/components/accounts/AccountDialog";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { momentText } from "@/lib/dates";
import { fmtExact } from "@/lib/money";
import type { Bootstrap } from "@/lib/types";
import { parseUndoRefusal, UndoRefusalLinks } from "@/undo/UndoRefusal";
import { PlanFigures } from "./BudgetFile";
import type { DescribedImportError } from "./errors";
import { ExpandableList } from "./ExpandableList";
import type { AccountBalancePreview, ImportPreviewReport, ImportSavedResult } from "./types";

export function StepPreview({
  headingRef,
  preview,
  fromYnab,
  previewBusy,
  canImport,
  saving,
  importError,
  staleNotice,
  onBack,
  onReviewDuplicates,
  onCheckAgain,
  onImport,
  accountNames,
}: {
  headingRef: React.RefObject<HTMLHeadingElement | null>;
  preview: ImportPreviewReport;
  fromYnab: boolean;
  previewBusy: boolean;
  canImport: boolean;
  saving: boolean;
  importError: DescribedImportError | null;
  staleNotice: string | null;
  onBack: () => void;
  onReviewDuplicates: () => void;
  onCheckAgain: () => void;
  onImport: () => void;
  /** Accounts already in the ledger, by ID. */
  accountNames: Map<string, string>;
}) {
  const [showLeftOut, setShowLeftOut] = useState(false);

  const skippedByReason = new Map<string, number[]>();
  for (const item of preview.skipped) {
    const list = skippedByReason.get(item.reason) ?? [];
    list.push(item.row);
    skippedByReason.set(item.reason, list);
  }

  const starting = preview.startingBalances?.taken ?? [];
  const nothingNew = preview.count === 0 && starting.length === 0;
  const buttonLabel = nothingNew
    ? "Nothing new to import"
    : preview.count === 0 ? "Import starting balances"
    : `Import ${preview.count.toLocaleString()} ${preview.count === 1 ? "entry" : "entries"}`;

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2 ref={headingRef} tabIndex={-1} className="focus-ring rounded-sm">
            Preview
          </h2>
        </CardTitle>
        <CardDescription>
          {preview.count === 0
            ? "No new entries will be added."
            : `${preview.count.toLocaleString()} ${preview.count === 1 ? "entry" : "entries"} ready to import${preview.transfers > 0 ? `, including ${preview.transfers.toLocaleString()} ${preview.transfers === 1 ? "transfer" : "transfers"}` : ""}.`}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        {staleNotice && (
          <Alert variant="warning">
            <AlertTitle>{staleNotice}</AlertTitle>
          </Alert>
        )}

        {fromYnab && (
          <Alert variant="warning">
            <AlertTitle>Compare these balances with YNAB</AlertTitle>
            <AlertDescription>
              This was not tested with a real YNAB export. {starting.length > 0 ? "Balance adjustments" : "Starting balances and balance adjustments"} come in as ordinary entries, so they can count as income or spending.
            </AlertDescription>
          </Alert>
        )}

        {importError && (
          <Alert variant={importError.kind === "connection_unknown" ? "warning" : "destructive"}>
            <AlertTitle>{importError.title}</AlertTitle>
            {importError.detail && <AlertDescription>{importError.detail}</AlertDescription>}
            {importError.kind === "connection_unknown" && (
              <div className="pt-2">
                <Button type="button" variant="outline" size="sm" disabled={previewBusy} onClick={onCheckAgain}>
                  {previewBusy ? "Checking…" : "Check again"}
                </Button>
              </div>
            )}
          </Alert>
        )}

        {preview.accounts.length > 0 && (
          <section aria-labelledby="preview-accounts-heading" className="flex flex-col gap-2">
            <h3 id="preview-accounts-heading" className="text-sm font-semibold">Account balances</h3>
            <ul className="divide-y rounded-xl border bg-card">
              {preview.accounts.map(account => {
                const existingName = accountNames.get(account.id);
                const isExisting = existingName !== undefined;
                const openingChanged = isExisting && account.oldOpeningBalanceCents !== account.openingBalanceCents;
                return (
                  <li key={account.id} className="flex flex-col gap-1 p-3 text-sm sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0">
                      <p className="font-medium wrap-anywhere">
                        {existingName ?? account.name}{" "}
                        <span className="text-xs font-normal text-muted-foreground">
                          · {isExisting ? accountKindLabel(account.kind) : `New ${accountKindLabel(account.kind).toLowerCase()}`}
                        </span>
                      </p>
                      {!isExisting && starting.some(row => row.account === account.name) && (
                        <p className="text-xs text-muted-foreground tabular-nums">Starting balance {fmtExact(account.openingBalanceCents)}</p>
                      )}
                      {openingChanged && (
                        <p className="text-xs text-muted-foreground tabular-nums">
                          Starting balance moves from {fmtExact(account.oldOpeningBalanceCents)} to {fmtExact(account.openingBalanceCents)}
                        </p>
                      )}
                    </div>
                    <div className="flex flex-wrap items-baseline gap-x-2 tabular-nums">
                      {isExisting ? (
                        <>
                          <span className="text-muted-foreground">{fmtExact(account.beforeCents)}</span>
                          <span aria-hidden="true" className="text-muted-foreground">→</span>
                          <strong>{fmtExact(account.afterCents)}</strong>
                        </>
                      ) : (
                        <strong>{fmtExact(account.afterCents)}</strong>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        {preview.comparison && <PlanFigures plan={preview.comparison} addedMonth={preview.addedMonth} />}

        {preview.skipped.length > 0 && (
          <section aria-labelledby="preview-skipped-heading" className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 id="preview-skipped-heading" className="text-sm font-semibold">
                Left out ({preview.skipped.length.toLocaleString()})
              </h3>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-expanded={showLeftOut}
                onClick={() => setShowLeftOut(v => !v)}
              >
                {showLeftOut ? "Hide rows" : "Show rows"}
              </Button>
            </div>
            <ul className="flex flex-col gap-1 text-sm text-muted-foreground">
              {[...skippedByReason.entries()].map(([reason, rows]) => (
                <li key={reason} className="flex flex-wrap items-baseline justify-between gap-2">
                  <span>{reason}</span>
                  <Badge variant="secondary" className="tabular-nums">
                    {rows.length.toLocaleString()} {rows.length === 1 ? "row" : "rows"}
                  </Badge>
                </li>
              ))}
            </ul>
            {showLeftOut && (
              <div className="rounded-xl border p-3">
                <ExpandableList
                  items={preview.skipped}
                  limit={5}
                  keyOf={item => `${item.row}-${item.reason}`}
                  renderItem={item => (
                    <span className="text-xs text-muted-foreground tabular-nums">
                      Row {item.row}: {item.reason}
                    </span>
                  )}
                />
              </div>
            )}
          </section>
        )}

        <div className="flex flex-col items-start gap-2 border-t pt-4">
          <Button
            type="button"
            disabled={saving || !canImport || nothingNew}
            onClick={onImport}
          >
            {saving ? "Importing…" : buttonLabel}
          </Button>
          {saving && (
            <p role="status" className="text-sm text-muted-foreground">
              Making a backup first, then saving. This can take several seconds on a slow disk.
            </p>
          )}
          {preview.likelyDuplicates.count > 0 && (
            <p className="text-sm text-muted-foreground tabular-nums">
              {preview.likelyDuplicates.count.toLocaleString()} likely{" "}
              {preview.likelyDuplicates.count === 1 ? "duplicate" : "duplicates"} left out,{" "}
              {fmtExact(preview.likelyDuplicates.totalCents)} in total.{" "}
              <Button type="button" variant="link" size="inline" onClick={onReviewDuplicates}>
                Review list
              </Button>
            </p>
          )}
          <p className="text-sm text-muted-foreground">A backup is made first.</p>
        </div>
      </CardContent>
      <CardFooter className="border-t">
        <Button type="button" variant="ghost" disabled={saving} onClick={onBack}>Back</Button>
      </CardFooter>
    </Card>
  );
}

export function ImportDoneCard({
  headingRef,
  result,
  accounts,
  bootstrap,
  undoing,
  undone,
  undoError,
  onUndo,
  onReset,
}: {
  headingRef: React.RefObject<HTMLHeadingElement | null>;
  result: ImportSavedResult;
  accounts: AccountBalancePreview[];
  bootstrap: Bootstrap | undefined;
  undoing: boolean;
  undone: boolean;
  undoError: unknown;
  onUndo: () => void;
  onReset: () => void;
}) {
  const refusal = undoError ? parseUndoRefusal(undoError, bootstrap) : null;
  const fallbackError = undoError instanceof Error ? undoError.message : undoError ? "Could not undo this import." : "";
  const entriesUrl = accounts.length === 1
    ? `/transactions?accounts=${encodeURIComponent(accounts[0]!.id)}&range=all`
    : "/transactions?range=all";

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-2">
          <CheckCircle2 className="size-5 text-positive" aria-hidden="true" />
          <CardTitle>
            <h2 ref={headingRef} tabIndex={-1} className="focus-ring rounded-sm">
              {undone ? "Import undone" : "Import complete"}
            </h2>
          </CardTitle>
        </div>
        <CardDescription>
          {undone
            ? "Everything from this import has been taken back."
            : `${result.count.toLocaleString()} ${result.count === 1 ? "entry" : "entries"} imported. Backup made ${momentText(result.backupAt)}.`}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {!undone && accounts.length > 0 && (
          <ul className="divide-y rounded-xl border bg-card">
            {accounts.map(account => (
              <li key={account.id} className="flex flex-wrap items-baseline justify-between gap-2 p-3 text-sm">
                <span className="font-medium wrap-anywhere">{account.name}</span>
                <strong className="tabular-nums">{fmtExact(account.afterCents)}</strong>
              </li>
            ))}
          </ul>
        )}

        {refusal ? (
          <Alert variant="destructive">
            <AlertTitle>Could not undo this import</AlertTitle>
            <AlertDescription className="flex flex-col gap-2">
              <p>{refusal.summary}</p>
              <UndoRefusalLinks refusal={refusal} />
              <p>You can undo this import later in <Link to="/settings#ledger" className="focus-ring rounded-sm underline underline-offset-3">Settings</Link>.</p>
            </AlertDescription>
          </Alert>
        ) : fallbackError ? (
          <Alert variant="destructive">
            <AlertTitle>{fallbackError}</AlertTitle>
          </Alert>
        ) : null}

        <div className="flex flex-wrap gap-2">
          {!undone && (
            <Link to={entriesUrl} className={buttonVariants({ variant: "default" })}>
              View entries
            </Link>
          )}
          {!undone && result.changeId !== null && (
            <Button type="button" variant="outline" disabled={undoing} onClick={onUndo}>
              {undoing ? "Undoing…" : "Undo import"}
            </Button>
          )}
          <Button type="button" variant="ghost" onClick={onReset}>
            Import another file
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
