import { AmountPreview } from "@/components/AmountPreview";
import { accountKindLabel } from "@/components/accounts/AccountDialog";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { currencyMinorDigits, currencySymbol, fmtExact, majorUnitErrorText, readMajorUnits } from "@/lib/money";
import type { Account, AccountKind } from "@/lib/types";
import type { AccountBalancePreview, ImportPreviewReport } from "./types";

export interface AccountDraft {
  action: "new" | "add" | "skip";
  kind: AccountKind;
  openingText: string;
  accountId: string;
  balance?: "keep" | "add";
}

const KIND_OPTIONS = (["checking", "savings", "cash", "credit_card"] as const).map(value => ({ value, label: accountKindLabel(value) }));

export function parseOpeningBalance(text: string): { cents: number | null; error: string | null } {
  if (text.trim() === "") return { cents: 0, error: null };
  const reading = readMajorUnits(text, { allowNegative: true, allowZero: true });
  return reading.ok
    ? { cents: reading.minor, error: null }
    : { cents: null, error: majorUnitErrorText(reading.error, currencyMinorDigits()) };
}

export function StepAccounts({
  headingRef,
  sourceAccounts,
  existingAccounts,
  archivedAccounts,
  onBringBack,
  drafts,
  onChange,
  useStarting,
  onUseStarting,
  startsInFile,
  preview,
  previewBusy,
  duplicateTargetIds,
  onBack,
  onContinue,
  canContinue,
}: {
  headingRef: React.RefObject<HTMLHeadingElement | null>;
  sourceAccounts: string[];
  existingAccounts: Account[];
  archivedAccounts: Account[];
  /** Takes an account out of the archive and adds this one's entries to it. */
  onBringBack: (name: string, accountId: string) => void;
  drafts: Record<string, AccountDraft>;
  onChange: (name: string, next: AccountDraft) => void;
  /** Whether "Starting Balance" rows set starting balances instead of coming in as entries. */
  useStarting: boolean;
  onUseStarting: (next: boolean) => void;
  startsInFile: Set<string>;
  preview: ImportPreviewReport | null;
  previewBusy: boolean;
  duplicateTargetIds: Set<string>;
  onBack: () => void;
  onContinue: () => void;
  canContinue: boolean;
}) {
  const existingById = new Map(existingAccounts.map(a => [a.id, a]));
  const fileByName = new Map((preview?.fileAccounts ?? []).map(a => [a.name, a]));
  const previewByName = new Map<string, AccountBalancePreview>((preview?.accounts ?? []).map(a => [a.name, a]));
  const importedBefore = (preview?.refused ?? []).some(r => r.code === "account_exists");
  const unanswered = sourceAccounts.filter(name => drafts[name]?.action === "add" && !drafts[name]!.balance);
  const allSkipped = sourceAccounts.length > 0 && sourceAccounts.every(name => drafts[name]?.action === "skip");

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2 ref={headingRef} tabIndex={-1} className="focus-ring rounded-sm">
            Match accounts
          </h2>
        </CardTitle>
        <CardDescription>
          Choose where each account in the file goes. The file doesn’t say which are credit cards, so check each type.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {preview?.startingBalances?.found ? (
          <label className="flex cursor-pointer items-start gap-3 text-sm">
            <Checkbox checked={useStarting} onCheckedChange={onUseStarting} className="mt-0.5" />
            <span>
              <span className="font-medium">Use “Starting Balance” rows as starting balances (recommended for YNAB)</span>
              <span className="block text-muted-foreground">They then don’t count as income or spending.</span>
            </span>
          </label>
        ) : null}
        {sourceAccounts.map((name, idx) => {
          const draft = drafts[name];
          if (!draft) return null;
          const idBase = `import-acct-${idx}`;
          const previewAcc = previewByName.get(name);
          const inFile = fileByName.get(name);
          const opening = parseOpeningBalance(startsInFile.has(name) ? "" : draft.openingText);
          const keptRow = useStarting ? preview?.startingBalances?.kept.find(row => row.account === name) : undefined;
          const target = draft.action === "add" ? existingById.get(draft.accountId) : undefined;
          const isDuplicateTarget = draft.action === "add" && duplicateTargetIds.has(draft.accountId);
          // A new account keeps the ID of the one an earlier import made from this name.
          const earlier = importedBefore && draft.action === "new" && previewAcc ? existingById.get(previewAcc.id) ?? archivedAccounts.find(a => a.id === previewAcc.id) : undefined;
          const suggested = target?.name.trim().toLowerCase() === name.trim().toLowerCase();

          const added = previewAcc?.addedCents ?? 0;
          const balanceAfter = inFile ? inFile.balanceCents : previewAcc ? (opening.cents ?? 0) + added : null;
          const afterIfAdd = target ? target.balanceCents + added : 0;
          const newOpeningIfKeep = target ? target.openingBalanceCents - (added - (previewAcc?.startingCents ?? 0)) : 0;

          return (
            <section key={name} aria-labelledby={`${idBase}-title`} className="flex flex-col gap-4 rounded-xl border p-4">
              <div className="flex flex-wrap items-center gap-2">
                <h3 id={`${idBase}-title`} className="font-semibold wrap-anywhere">{name}</h3>
                {suggested && (
                  <Badge variant="secondary">Same name</Badge>
                )}
                {inFile?.closed && <Badge variant="secondary">Closed in Actual</Badge>}
              </div>

              <fieldset className="flex flex-wrap gap-4">
                <legend className="sr-only">Action for {name}</legend>
                <label className="flex cursor-pointer items-center gap-2 text-sm">
                  <input
                    type="radio"
                    className="accent-primary"
                    name={`${idBase}-action`}
                    value="new"
                    checked={draft.action === "new"}
                    onChange={() => onChange(name, { ...draft, action: "new" })}
                  />
                  <span>New account</span>
                </label>
                {existingAccounts.length > 0 && (
                  <label className="flex cursor-pointer items-center gap-2 text-sm">
                    <input
                      type="radio"
                      className="accent-primary"
                      name={`${idBase}-action`}
                      value="add"
                      checked={draft.action === "add"}
                      onChange={() => onChange(name, {
                        ...draft,
                        action: "add",
                        accountId: draft.accountId || existingAccounts[0]!.id,
                        balance: undefined,
                      })}
                    />
                    <span>Add to existing</span>
                  </label>
                )}
                <label className="flex cursor-pointer items-center gap-2 text-sm">
                  <input
                    type="radio"
                    className="accent-primary"
                    name={`${idBase}-action`}
                    value="skip"
                    checked={draft.action === "skip"}
                    onChange={() => onChange(name, { ...draft, action: "skip" })}
                  />
                  <span>Skip</span>
                </label>
              </fieldset>

              {draft.action === "new" && (
                <div className="flex flex-col gap-4">
                  {earlier && (
                    <Alert variant="warning">
                      <AlertTitle>{earlier.name} was made by an earlier import of this account{earlier.archived ? ", and is archived now" : ""}.</AlertTitle>
                      <div className="pt-2">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => earlier.archived ? onBringBack(name, earlier.id) : onChange(name, { ...draft, action: "add", accountId: earlier.id, balance: undefined })}
                        >
                          {earlier.archived ? `Bring back and add to ${earlier.name}` : `Add to ${earlier.name}`}
                        </Button>
                      </div>
                    </Alert>
                  )}
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field>
                      <FieldLabel htmlFor={`${idBase}-kind`}>Account type</FieldLabel>
                      <NativeSelect
                        id={`${idBase}-kind`}
                       
                        value={draft.kind}
                        onChange={event => onChange(name, { ...draft, kind: event.target.value as AccountKind })}
                      >
                        {KIND_OPTIONS.map(option => (
                          <NativeSelectOption key={option.value} value={option.value}>{option.label}</NativeSelectOption>
                        ))}
                      </NativeSelect>
                    </Field>
                    {!inFile && !startsInFile.has(name) && <Field data-invalid={opening.error ? true : undefined}>
                      <FieldLabel htmlFor={`${idBase}-opening`}>
                        Balance before first entry ({currencySymbol()})
                      </FieldLabel>
                      <Input
                        id={`${idBase}-opening`}
                        inputMode="decimal"
                        placeholder="0"
                        className="tabular-nums"
                        value={draft.openingText}
                        aria-invalid={opening.error ? true : undefined}
                        onChange={event => onChange(name, { ...draft, openingText: event.target.value })}
                      />
                      <AmountPreview value={draft.openingText} allowNegative allowZero />
                      {opening.error ? (
                        <FieldError>{opening.error}</FieldError>
                      ) : draft.kind === "credit_card" ? (
                        <FieldDescription>Use a minus sign for an amount owed.</FieldDescription>
                      ) : null}
                    </Field>}
                  </div>
                  {/* A card left as a bank account would count its debt as missing cash. */}
                  {draft.kind !== "credit_card" && balanceAfter !== null && balanceAfter < 0 && (
                    <p className="text-sm">This ends below zero. If it is a credit card, change the account type.</p>
                  )}
                  {balanceAfter !== null && (
                    <p className="text-sm text-muted-foreground tabular-nums">
                      {startsInFile.has(name) && <>Starting balance in the file: <strong className="text-foreground">{fmtExact(previewAcc!.startingCents)}</strong>. </>}
                      Balance after import: <strong className="text-foreground">{fmtExact(balanceAfter)}</strong>
                      {inFile?.closed && ". It comes in archived."}
                    </p>
                  )}
                </div>
              )}

              {draft.action === "add" && (
                <div className="flex flex-col gap-4">
                  <Field data-invalid={isDuplicateTarget ? true : undefined}>
                    <FieldLabel htmlFor={`${idBase}-target`}>Existing account</FieldLabel>
                    <NativeSelect
                      id={`${idBase}-target`}
                     
                      value={draft.accountId}
                      aria-invalid={isDuplicateTarget || undefined}
                      onChange={event => onChange(name, { ...draft, accountId: event.target.value, balance: undefined })}
                    >
                      {existingAccounts.map(account => (
                        <NativeSelectOption key={account.id} value={account.id}>
                          {account.name} ({fmtExact(account.balanceCents)})
                        </NativeSelectOption>
                      ))}
                    </NativeSelect>
                    {isDuplicateTarget && <FieldError>Choose a different existing account for each account in the file.</FieldError>}
                  </Field>

                  {target && (
                    <div className="flex flex-col gap-3 rounded-lg bg-muted/40 p-3 text-sm">
                      <div className="flex flex-wrap gap-x-6 gap-y-1 tabular-nums">
                        <span>Today’s balance: <strong>{fmtExact(target.balanceCents)}</strong></span>
                        {previewAcc && draft.balance && (
                          <span>
                            Balance after:{" "}
                            <strong>
                              {draft.balance === "keep" ? fmtExact(target.balanceCents) : fmtExact(afterIfAdd)}
                            </strong>
                          </span>
                        )}
                      </div>
                      <fieldset className="flex flex-col gap-2">
                        <legend className="font-medium">How should these entries affect today’s balance?</legend>
                        <label className="flex cursor-pointer items-start gap-2">
                          <input
                            type="radio"
                            className="mt-1 accent-primary"
                            name={`${idBase}-balance`}
                            value="keep"
                            checked={draft.balance === "keep"}
                            onChange={() => onChange(name, { ...draft, balance: "keep" })}
                          />
                          <span>
                            <strong className="font-medium">Keep today’s balance</strong>
                            <span className="block text-xs text-muted-foreground tabular-nums">
                              For older history. Balance stays {fmtExact(target.balanceCents)}
                              {previewAcc ? ` (starting balance moves from ${fmtExact(target.openingBalanceCents)} to ${fmtExact(newOpeningIfKeep)})` : ""}.
                            </span>
                          </span>
                        </label>
                        <label className="flex cursor-pointer items-start gap-2">
                          <input
                            type="radio"
                            className="mt-1 accent-primary"
                            name={`${idBase}-balance`}
                            value="add"
                            checked={draft.balance === "add"}
                            onChange={() => onChange(name, { ...draft, balance: "add" })}
                          />
                          <span>
                            <strong className="font-medium">Add on top</strong>
                            <span className="block text-xs text-muted-foreground tabular-nums">
                              For entries missing from this account.
                              {previewAcc ? ` Balance becomes ${fmtExact(afterIfAdd)}.` : ""}
                            </span>
                          </span>
                        </label>
                      </fieldset>
                    </div>
                  )}
                </div>
              )}

              {draft.action !== "skip" && keptRow && (
                <p className="text-sm">Its “Starting Balance” of {fmtExact(keptRow.amountCents)} comes in as an ordinary entry. {keptRow.reason}</p>
              )}

              {draft.action === "skip" && (
                <p className="text-sm text-muted-foreground">Entries for this account will be left out.</p>
              )}
            </section>
          );
        })}

        {allSkipped && (
          <Alert variant="warning">
            <AlertTitle>Every account is skipped.</AlertTitle>
            <AlertDescription>Choose at least one account to import.</AlertDescription>
          </Alert>
        )}

        {previewBusy && <p role="status" className="text-sm text-muted-foreground">Updating balances…</p>}
      </CardContent>
      <CardFooter className="flex-wrap justify-between gap-2 border-t">
        {unanswered.length > 0 && (
          <p className="w-full text-sm wrap-anywhere">
            To continue, choose what happens to today’s balance for {unanswered[0]}{unanswered.length > 1 && ` and ${unanswered.length - 1} more`}.
          </p>
        )}
        <Button type="button" variant="ghost" onClick={onBack}>Back</Button>
        <Button type="button" disabled={!canContinue || previewBusy || allSkipped} onClick={onContinue}>
          Continue
        </Button>
      </CardFooter>
    </Card>
  );
}
