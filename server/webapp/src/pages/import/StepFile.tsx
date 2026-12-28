import { useRef, useState } from "react";
import { Upload } from "lucide-react";

import { CurrencySelect } from "@/components/CurrencySelect";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldContent, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { fmtExact } from "@/lib/money";
import { cn } from "cn";
import { StaysInActual } from "./BudgetFile";
import { type DetectedColumns, formatEntryDate, parseDateInOrder } from "./detect";
import type { DescribedImportError } from "./errors";
import type {
  CsvDateOrder,
  CsvDecimal,
  CsvDelimiter,
  CsvEncoding,
  CsvGrouping,
  ImportPreviewReport,
} from "./types";

export interface FileFormatState {
  encoding: CsvEncoding;
  delimiter: CsvDelimiter;
  headerRow: number;
  dateOrder: CsvDateOrder | null;
  dateOrderAmbiguous: boolean;
  ambiguousDateSample: string | null;
  decimal: CsvDecimal;
  grouping: CsvGrouping;
  flipSign: boolean;
}

const GROUPING_OPTIONS: readonly { value: CsvGrouping; label: string }[] = [
  { value: "", label: "None" },
  { value: ",", label: "Comma (1,234)" },
  { value: ".", label: "Dot (1.234)" },
  { value: " ", label: "Space (1 234)" },
  { value: "'", label: "Apostrophe (1'234)" },
  { value: "\u00a0", label: "Non-breaking space" },
  { value: "\u202f", label: "Narrow space" },
];

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function columnOptionLabel(col: { name: string; samples: string[] }, index: number): string {
  const sample = col.samples.find(s => s.trim() !== "");
  const name = col.name.trim() || `Column ${index + 1}`;
  if (!sample) return name;
  const trimmed = sample.length > 28 ? `${sample.slice(0, 27)}…` : sample;
  return `${name} (${trimmed})`;
}

export function StepFile({
  headingRef,
  file,
  fileError,
  isBudget,
  onFile,
  currencyCode,
  currencyLocked,
  currencyBusy,
  onCurrencyChange,
  format,
  headers,
  columns,
  onFormatChange,
  onColumnsChange,
  preview,
  previewBusy,
  previewError,
  onRetryPreview,
  duplicateColumnError,
  canContinue,
  onContinue,
}: {
  headingRef: React.RefObject<HTMLHeadingElement | null>;
  file: File | null;
  fileError: string | null;
  /** An Actual export knows its own columns, dates and amounts. */
  isBudget: boolean;
  onFile: (file: File) => void;
  currencyCode: string;
  currencyLocked: boolean;
  currencyBusy: boolean;
  onCurrencyChange: (code: string) => void;
  format: FileFormatState;
  headers: { name: string; samples: string[] }[];
  columns: DetectedColumns;
  onFormatChange: (patch: Partial<FileFormatState>) => void;
  onColumnsChange: (next: DetectedColumns) => void;
  preview: ImportPreviewReport | null;
  previewBusy: boolean;
  previewError: DescribedImportError | null;
  onRetryPreview: () => void;
  duplicateColumnError: string | null;
  canContinue: boolean;
  onContinue: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const handleFiles = (files: FileList | null) => {
    const picked = files?.[0];
    if (picked) onFile(picked);
  };

  const dmyExample = format.ambiguousDateSample ? parseDateInOrder(format.ambiguousDateSample, "DMY") : null;
  const mdyExample = format.ambiguousDateSample ? parseDateInOrder(format.ambiguousDateSample, "MDY") : null;
  const fatalRefused = preview?.refused.filter(r => r.code === "unclosed_quote" || r.code === "bad_header" || r.code === "no_rows") ?? [];
  const badRowCount = preview?.refused.filter(r => r.code === "bad_row").length ?? 0;

  const setOptCol = (key: "payee" | "category" | "categoryGroup" | "note" | "cleared" | "currency" | "transferAccount", raw: string) => {
    onColumnsChange({ ...columns, [key]: raw === "" ? undefined : Number(raw) });
  };

  return (
    <div className="flex flex-col gap-4">
      {!currencyLocked && (
        <Card>
          <CardHeader>
            <CardTitle><h2>Ledger currency</h2></CardTitle>
            <CardDescription>Choose your currency before importing. Files must match it and nothing is converted.</CardDescription>
          </CardHeader>
          <CardContent>
            <Field>
              <FieldLabel htmlFor="import-currency">Currency</FieldLabel>
              <CurrencySelect
                id="import-currency"
                className="w-full max-w-xs"
                value={currencyCode}
                disabled={currencyBusy}
                onChange={event => onCurrencyChange(event.target.value)}
              />
            </Field>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>
            <h2 ref={headingRef} tabIndex={-1} className="focus-ring rounded-sm outline-none">
              Choose a file
            </h2>
          </CardTitle>
          <CardDescription>A CSV, or a budget exported from Actual. Up to 16 MB and 25,000 entries in {currencyCode}. From YNAB, choose the file with your transactions. That was not tested with a real YNAB export.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-6">
          <div
            onDragOver={event => { event.preventDefault(); setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={event => {
              event.preventDefault();
              setDragging(false);
              handleFiles(event.dataTransfer.files);
            }}
            className={cn(
              "flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed p-6 text-center transition-colors",
              dragging ? "border-primary bg-muted/70" : "border-border bg-muted/30",
            )}
          >
            <Upload className="size-6 text-muted-foreground" aria-hidden="true" />
            <input
              ref={inputRef}
              id="csv-file-input"
              type="file"
              accept=".csv,.zip,text/csv,text/plain,application/zip"
              aria-label="File to import"
              className="sr-only"
              tabIndex={-1}
              onChange={event => {
                handleFiles(event.target.files);
                event.target.value = "";
              }}
            />
            {file ? (
              <div className="flex flex-col items-center gap-2">
                <p className="font-medium wrap-anywhere">{file.name} · {formatFileSize(file.size)}</p>
                <Button type="button" variant="outline" size="sm" onClick={() => inputRef.current?.click()}>
                  Choose another file
                </Button>
              </div>
            ) : (
              <div className="flex flex-col items-center gap-2">
                <p className="text-sm text-muted-foreground">Drop a file here, or choose one from your device.</p>
                <Button type="button" variant="outline" onClick={() => inputRef.current?.click()}>
                  Choose file
                </Button>
              </div>
            )}
          </div>

          {fileError && (
            <Alert variant="destructive">
              <AlertTitle>{fileError}</AlertTitle>
            </Alert>
          )}

          {file && !fileError && (
            <>
              {!isBudget && (columns.date === undefined || !(columns.amountMode === "single" ? columns.amount !== undefined : columns.out !== undefined && columns.in !== undefined)) && (
                <Alert variant="warning"><AlertTitle>Choose the date and amount columns below.</AlertTitle></Alert>
              )}

              {!isBudget && columns.date !== undefined && format.dateOrder === null && !format.dateOrderAmbiguous && (
                <Alert variant="warning"><AlertTitle>The date column has no dates in it. Choose another column below.</AlertTitle></Alert>
              )}

              {!isBudget && format.dateOrderAmbiguous && (
                <Alert variant={format.dateOrder ? "default" : "warning"}>
                  <AlertTitle>Choose how dates are written</AlertTitle>
                  <AlertDescription className="flex flex-col gap-3 pt-1">
                    <p>
                      Every date in this file can be read both ways
                      {format.ambiguousDateSample ? `, such as ${format.ambiguousDateSample}` : ""}.
                    </p>
                    <fieldset className="flex flex-col gap-2">
                      <legend className="sr-only">Date order</legend>
                      <label className="flex cursor-pointer items-center gap-2 text-foreground">
                        <input
                          type="radio"
                          className="accent-primary"
                          name="ambiguous-date-order"
                          value="DMY"
                          checked={format.dateOrder === "DMY"}
                          onChange={() => onFormatChange({ dateOrder: "DMY" })}
                        />
                        <span>Day first{dmyExample ? `: ${formatEntryDate(dmyExample)}` : ""}</span>
                      </label>
                      <label className="flex cursor-pointer items-center gap-2 text-foreground">
                        <input
                          type="radio"
                          className="accent-primary"
                          name="ambiguous-date-order"
                          value="MDY"
                          checked={format.dateOrder === "MDY"}
                          onChange={() => onFormatChange({ dateOrder: "MDY" })}
                        />
                        <span>Month first{mdyExample ? `: ${formatEntryDate(mdyExample)}` : ""}</span>
                      </label>
                    </fieldset>
                  </AlertDescription>
                </Alert>
              )}

              {previewError && (
                <Alert variant="destructive">
                  <AlertTitle>{previewError.title}</AlertTitle>
                  {previewError.detail && <AlertDescription>{previewError.detail}</AlertDescription>}
                  {previewError.kind === "network" && (
                    <div className="pt-2">
                      <Button type="button" variant="outline" size="sm" onClick={onRetryPreview}>Try again</Button>
                    </div>
                  )}
                </Alert>
              )}

              {fatalRefused.length > 0 && (
                <Alert variant="destructive">
                  <AlertTitle>{isBudget ? "There is nothing to import." : "Could not read this file with these settings."}</AlertTitle>
                  <AlertDescription>
                    {fatalRefused.map(issue => isBudget ? issue.reason : `Row ${issue.row}: ${issue.reason}`).join(" ")}
                  </AlertDescription>
                </Alert>
              )}

              {previewBusy && <p role="status" className="text-sm text-muted-foreground">Checking file…</p>}

              {preview && preview.samples.length > 0 && (
                <section aria-labelledby="sample-entries-heading" className="flex flex-col gap-3 border-t pt-4">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <h3 id="sample-entries-heading" className="text-sm font-semibold">
                      {preview.samples.length === 1 ? "The first entry" : `The first ${preview.samples.length} entries`}, as they will be saved
                    </h3>
                    <span className="text-xs text-muted-foreground tabular-nums">
                      {preview.total.toLocaleString()} {isBudget ? preview.total === 1 ? "entry" : "entries" : preview.total === 1 ? "row" : "rows"} in the file, {fmtExact(preview.moneyOutCents)} out and {fmtExact(preview.moneyInCents)} in
                    </span>
                  </div>
                  <ul className="divide-y rounded-xl border bg-card">
                    {preview.samples.map(sample => (
                      <li key={sample.row} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 p-3 text-sm">
                        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                          <div className="flex flex-wrap items-baseline gap-x-2">
                            <span className="font-medium whitespace-nowrap">{formatEntryDate(sample.date)}</span>
                            <span className="wrap-anywhere text-foreground">{sample.payeeName || "No payee"}</span>
                          </div>
                          <p className="text-xs text-muted-foreground wrap-anywhere">
                            {[sample.account, sample.category, sample.notes].filter(Boolean).join(" · ")}
                          </p>
                        </div>
                        <span className={cn("font-semibold whitespace-nowrap tabular-nums", sample.amountCents > 0 && "text-money-in")}>
                          {fmtExact(sample.amountCents)}
                        </span>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {isBudget && preview && <StaysInActual preview={preview} />}

              {!isBudget && preview && preview.samples.length > 0 && preview.moneyInCents > 0 && preview.moneyOutCents === 0 && (
                <Alert variant="warning">
                  <AlertTitle>Every amount in this file is money in</AlertTitle>
                  <AlertDescription>If these are purchases, turn on Flip signs below.</AlertDescription>
                </Alert>
              )}

              {badRowCount > 0 && (
                <p role="status" className="text-sm text-muted-foreground">
                  {badRowCount.toLocaleString()} {badRowCount === 1 ? "row" : "rows"} could not be read. {isBudget ? "Leave" : "Change the settings below, or leave"} {badRowCount === 1 ? "it" : "them"} out later.
                </p>
              )}
              {headers.length > 0 && (
                <section aria-labelledby="columns-heading" className="flex flex-col gap-4 border-t pt-4">
                  <h3 id="columns-heading" className="text-sm font-semibold">Columns</h3>
                  <FieldGroup>
                    <div className="grid gap-4 sm:grid-cols-2">
                      <Field data-invalid={columns.date === undefined ? true : undefined}>
                        <FieldLabel htmlFor="col-date">Date column</FieldLabel>
                        <NativeSelect
                          id="col-date"
                          className="w-full"
                          value={columns.date ?? ""}
                          onChange={event => onColumnsChange({ ...columns, date: event.target.value === "" ? undefined : Number(event.target.value) })}
                        >
                          <NativeSelectOption value="">Choose column…</NativeSelectOption>
                          {headers.map((h, i) => <NativeSelectOption key={i} value={i}>{columnOptionLabel(h, i)}</NativeSelectOption>)}
                        </NativeSelect>
                      </Field>

                      <Field>
                        <FieldLabel htmlFor="col-amount-mode">Amounts</FieldLabel>
                        <NativeSelect
                          id="col-amount-mode"
                          className="w-full"
                          value={columns.amountMode}
                          onChange={event => {
                            const amountMode = event.target.value as "single" | "split";
                            onColumnsChange({
                              ...columns,
                              amountMode,
                              ...(amountMode === "single" ? { out: undefined, in: undefined } : { amount: undefined }),
                            });
                          }}
                        >
                          <NativeSelectOption value="single">One amount column</NativeSelectOption>
                          <NativeSelectOption value="split">Separate money out and money in</NativeSelectOption>
                        </NativeSelect>
                      </Field>

                      {columns.amountMode === "single" ? (
                        <Field data-invalid={columns.amount === undefined ? true : undefined}>
                          <FieldLabel htmlFor="col-amount">Amount column</FieldLabel>
                          <NativeSelect
                            id="col-amount"
                            className="w-full"
                            value={columns.amount ?? ""}
                            onChange={event => onColumnsChange({ ...columns, amount: event.target.value === "" ? undefined : Number(event.target.value) })}
                          >
                            <NativeSelectOption value="">Choose column…</NativeSelectOption>
                            {headers.map((h, i) => <NativeSelectOption key={i} value={i}>{columnOptionLabel(h, i)}</NativeSelectOption>)}
                          </NativeSelect>
                        </Field>
                      ) : (
                        <>
                          <Field data-invalid={columns.out === undefined ? true : undefined}>
                            <FieldLabel htmlFor="col-out">Money out column</FieldLabel>
                            <NativeSelect
                              id="col-out"
                              className="w-full"
                              value={columns.out ?? ""}
                              onChange={event => onColumnsChange({ ...columns, out: event.target.value === "" ? undefined : Number(event.target.value) })}
                            >
                              <NativeSelectOption value="">Choose column…</NativeSelectOption>
                              {headers.map((h, i) => <NativeSelectOption key={i} value={i}>{columnOptionLabel(h, i)}</NativeSelectOption>)}
                            </NativeSelect>
                          </Field>
                          <Field data-invalid={columns.in === undefined ? true : undefined}>
                            <FieldLabel htmlFor="col-in">Money in column</FieldLabel>
                            <NativeSelect
                              id="col-in"
                              className="w-full"
                              value={columns.in ?? ""}
                              onChange={event => onColumnsChange({ ...columns, in: event.target.value === "" ? undefined : Number(event.target.value) })}
                            >
                              <NativeSelectOption value="">Choose column…</NativeSelectOption>
                              {headers.map((h, i) => <NativeSelectOption key={i} value={i}>{columnOptionLabel(h, i)}</NativeSelectOption>)}
                            </NativeSelect>
                          </Field>
                        </>
                      )}

                      <Field>
                        <FieldLabel htmlFor="col-account-mode">Accounts</FieldLabel>
                        <NativeSelect
                          id="col-account-mode"
                          className="w-full"
                          value={columns.accountMode}
                          onChange={event => {
                            const accountMode = event.target.value as "column" | "fixed";
                            onColumnsChange({
                              ...columns,
                              accountMode,
                              ...(accountMode === "fixed" ? { account: undefined } : {}),
                            });
                          }}
                        >
                          <NativeSelectOption value="fixed">One account for this file</NativeSelectOption>
                          <NativeSelectOption value="column">Account column in file</NativeSelectOption>
                        </NativeSelect>
                      </Field>

                      {columns.accountMode === "column" ? (
                        <Field data-invalid={columns.account === undefined ? true : undefined}>
                          <FieldLabel htmlFor="col-account">Account column</FieldLabel>
                          <NativeSelect
                            id="col-account"
                            className="w-full"
                            value={columns.account ?? ""}
                            onChange={event => onColumnsChange({ ...columns, account: event.target.value === "" ? undefined : Number(event.target.value) })}
                          >
                            <NativeSelectOption value="">Choose column…</NativeSelectOption>
                            {headers.map((h, i) => <NativeSelectOption key={i} value={i}>{columnOptionLabel(h, i)}</NativeSelectOption>)}
                          </NativeSelect>
                        </Field>
                      ) : (
                        <Field data-invalid={!columns.fixedAccount.trim() ? true : undefined}>
                          <FieldLabel htmlFor="col-fixed-account">Account name</FieldLabel>
                          <Input
                            id="col-fixed-account"
                            value={columns.fixedAccount}
                            maxLength={200}
                            onChange={event => onColumnsChange({ ...columns, fixedAccount: event.target.value })}
                          />
                        </Field>
                      )}

                      <Field>
                        <FieldLabel htmlFor="col-payee">Payee column</FieldLabel>
                        <NativeSelect id="col-payee" className="w-full" value={columns.payee ?? ""} onChange={e => setOptCol("payee", e.target.value)}>
                          <NativeSelectOption value="">Not in file</NativeSelectOption>
                          {headers.map((h, i) => <NativeSelectOption key={i} value={i}>{columnOptionLabel(h, i)}</NativeSelectOption>)}
                        </NativeSelect>
                      </Field>

                      <Field>
                        <FieldLabel htmlFor="col-category">Category column</FieldLabel>
                        <NativeSelect id="col-category" className="w-full" value={columns.category ?? ""} onChange={e => setOptCol("category", e.target.value)}>
                          <NativeSelectOption value="">Not in file</NativeSelectOption>
                          {headers.map((h, i) => <NativeSelectOption key={i} value={i}>{columnOptionLabel(h, i)}</NativeSelectOption>)}
                        </NativeSelect>
                      </Field>

                      {columns.category !== undefined && (
                        <Field>
                          <FieldLabel htmlFor="col-group">Category group column</FieldLabel>
                          <NativeSelect id="col-group" className="w-full" value={columns.categoryGroup ?? ""} onChange={e => setOptCol("categoryGroup", e.target.value)}>
                            <NativeSelectOption value="">Not in file</NativeSelectOption>
                            {headers.map((h, i) => <NativeSelectOption key={i} value={i}>{columnOptionLabel(h, i)}</NativeSelectOption>)}
                          </NativeSelect>
                        </Field>
                      )}

                      <Field>
                        <FieldLabel htmlFor="col-note">Note column</FieldLabel>
                        <NativeSelect id="col-note" className="w-full" value={columns.note ?? ""} onChange={e => setOptCol("note", e.target.value)}>
                          <NativeSelectOption value="">Not in file</NativeSelectOption>
                          {headers.map((h, i) => <NativeSelectOption key={i} value={i}>{columnOptionLabel(h, i)}</NativeSelectOption>)}
                        </NativeSelect>
                      </Field>

                      <Field>
                        <FieldLabel htmlFor="col-cleared">Cleared column</FieldLabel>
                        <NativeSelect id="col-cleared" className="w-full" value={columns.cleared ?? ""} onChange={e => setOptCol("cleared", e.target.value)}>
                          <NativeSelectOption value="">Not in file</NativeSelectOption>
                          {headers.map((h, i) => <NativeSelectOption key={i} value={i}>{columnOptionLabel(h, i)}</NativeSelectOption>)}
                        </NativeSelect>
                      </Field>

                      <Field>
                        <FieldLabel htmlFor="col-currency">Currency column</FieldLabel>
                        <NativeSelect id="col-currency" className="w-full" value={columns.currency ?? ""} onChange={e => setOptCol("currency", e.target.value)}>
                          <NativeSelectOption value="">Not in file</NativeSelectOption>
                          {headers.map((h, i) => <NativeSelectOption key={i} value={i}>{columnOptionLabel(h, i)}</NativeSelectOption>)}
                        </NativeSelect>
                      </Field>

                      <Field>
                        <FieldLabel htmlFor="col-transfer">Transfer account column</FieldLabel>
                        <NativeSelect id="col-transfer" className="w-full" value={columns.transferAccount ?? ""} onChange={e => setOptCol("transferAccount", e.target.value)}>
                          <NativeSelectOption value="">Not in file</NativeSelectOption>
                          {headers.map((h, i) => <NativeSelectOption key={i} value={i}>{columnOptionLabel(h, i)}</NativeSelectOption>)}
                        </NativeSelect>
                      </Field>
                    </div>
                    {duplicateColumnError && <FieldError role="alert">{duplicateColumnError}</FieldError>}
                  </FieldGroup>
                </section>
              )}

              {!isBudget && <details open={settingsOpen || fatalRefused.length > 0} onToggle={event => setSettingsOpen(event.currentTarget.open)} className="border-t pt-4 text-sm">
                <summary className="focus-ring cursor-pointer rounded-sm font-semibold">How the file is written</summary>
                <div className="flex flex-col gap-4 pt-4">
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  <Field>
                    <FieldLabel htmlFor="csv-encoding">Text encoding</FieldLabel>
                    <NativeSelect
                      id="csv-encoding"
                      className="w-full"
                      value={format.encoding}
                      onChange={event => onFormatChange({ encoding: event.target.value as CsvEncoding })}
                    >
                      <NativeSelectOption value="utf-8">UTF-8</NativeSelectOption>
                      <NativeSelectOption value="windows-1252">Windows-1252</NativeSelectOption>
                    </NativeSelect>
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="csv-separator">Separator</FieldLabel>
                    <NativeSelect
                      id="csv-separator"
                      className="w-full"
                      value={format.delimiter}
                      onChange={event => onFormatChange({ delimiter: event.target.value as CsvDelimiter })}
                    >
                      <NativeSelectOption value=",">Comma (,)</NativeSelectOption>
                      <NativeSelectOption value=";">Semicolon (;)</NativeSelectOption>
                      <NativeSelectOption value={"\t"}>Tab</NativeSelectOption>
                      <NativeSelectOption value="|">Pipe (|)</NativeSelectOption>
                    </NativeSelect>
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="csv-header-row">Header row</FieldLabel>
                    <Input
                      id="csv-header-row"
                      type="number"
                      min={0}
                      max={100}
                      inputMode="numeric"
                      value={format.headerRow}
                      onChange={event => {
                        const n = Number.parseInt(event.target.value, 10);
                        if (Number.isInteger(n) && n >= 0) onFormatChange({ headerRow: n });
                      }}
                    />
                    <FieldDescription>0 means no header row.</FieldDescription>
                  </Field>
                  <Field data-invalid={format.dateOrder === null ? true : undefined}>
                    <FieldLabel htmlFor="csv-date-order">Date order</FieldLabel>
                    <NativeSelect
                      id="csv-date-order"
                      className="w-full"
                      value={format.dateOrder ?? ""}
                      aria-invalid={format.dateOrder === null || undefined}
                      onChange={event => {
                        const val = event.target.value;
                        onFormatChange({ dateOrder: val ? (val as CsvDateOrder) : null });
                      }}
                    >
                      <NativeSelectOption value="">Choose date order…</NativeSelectOption>
                      <NativeSelectOption value="YMD">Year, month, day (2026-12-05)</NativeSelectOption>
                      <NativeSelectOption value="DMY">Day, month, year (05/12/2026)</NativeSelectOption>
                      <NativeSelectOption value="MDY">Month, day, year (12/05/2026)</NativeSelectOption>
                    </NativeSelect>
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="csv-decimal">Decimal mark</FieldLabel>
                    <NativeSelect
                      id="csv-decimal"
                      className="w-full"
                      value={format.decimal}
                      onChange={event => {
                        const decimal = event.target.value as CsvDecimal;
                        const grouping = format.grouping === decimal ? "" : format.grouping;
                        onFormatChange({ decimal, grouping });
                      }}
                    >
                      <NativeSelectOption value=".">Dot (12.34)</NativeSelectOption>
                      <NativeSelectOption value=",">Comma (12,34)</NativeSelectOption>
                    </NativeSelect>
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="csv-grouping">Number grouping</FieldLabel>
                    <NativeSelect
                      id="csv-grouping"
                      className="w-full"
                      value={format.grouping}
                      onChange={event => onFormatChange({ grouping: event.target.value as CsvGrouping })}
                    >
                      {GROUPING_OPTIONS.filter(o => o.value !== format.decimal).map(option => (
                        <NativeSelectOption key={option.label} value={option.value}>{option.label}</NativeSelectOption>
                      ))}
                    </NativeSelect>
                  </Field>
                </div>
                <Field orientation="horizontal">
                  <Checkbox
                    id="csv-flip-sign"
                    checked={format.flipSign}
                    onCheckedChange={checked => onFormatChange({ flipSign: checked })}
                  />
                  <FieldContent>
                    <FieldLabel htmlFor="csv-flip-sign">Flip signs</FieldLabel>
                    <FieldDescription>Turn on if purchases appear as positive numbers.</FieldDescription>
                  </FieldContent>
                </Field>
                </div>
              </details>}
            </>
          )}
        </CardContent>
        {file && !fileError && (
          <CardFooter className="justify-end border-t [.border-t]:pt-3">
            <Button type="button" disabled={!canContinue || previewBusy} onClick={onContinue}>
              Continue to accounts
            </Button>
          </CardFooter>
        )}
      </Card>
    </div>
  );
}
