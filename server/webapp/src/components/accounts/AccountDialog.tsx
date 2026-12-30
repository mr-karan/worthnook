import { useEffect, useRef, useState } from "react";

import { type AccountInput, useCreateAccount, useDeleteAccount, useUpdateAccount } from "@/api/accounts";
import { AmountPreview } from "@/components/AmountPreview";
import { balanceDisplay } from "@/components/shell/balanceDisplay";
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldContent, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "@/components/ui/toast";
import { useUndo } from "@/undo/UndoProvider";
import { ApiError, formErrors } from "@/lib/api";
import { useFirstInvalid } from "@/lib/keepFocus";
import { amountPlaceholder, currencyMinorDigits, currencySymbol, fmtExact, formatMajorUnits, majorUnitErrorText, readMajorUnits } from "@/lib/money";
import type { Account, AccountKind } from "@/lib/types";

const NAME_MAX_CHARS = 200;

const ACCOUNT_TYPE_GROUPS: ReadonlyArray<{ label: string; options: ReadonlyArray<{ label: string; kind: AccountKind; hint: string }> }> = [
  {
    label: "Bank and cash",
    options: [
      { label: "Checking or current account", kind: "checking", hint: "A bank account for daily payments." },
      { label: "Savings account", kind: "savings", hint: "A bank account that holds your savings." },
      { label: "Cash", kind: "cash", hint: "Notes and coins." },
    ],
  },
  {
    label: "Credit",
    options: [{ label: "Credit card", kind: "credit_card", hint: "A card you pay back later." }],
  },
];

const ACCOUNT_TYPES = ACCOUNT_TYPE_GROUPS.flatMap((group) => group.options);
// Base UI's Select resolves the trigger text from `items`, so the flat list must match the grouped one.
const ACCOUNT_TYPE_ITEMS = ACCOUNT_TYPES.map((option) => ({ label: option.label, value: option.kind }));
const DAYS = Array.from({ length: 31 }, (_, index) => String(index + 1));

export function accountKindLabel(kind: AccountKind): string {
  return ACCOUNT_TYPES.find((option) => option.kind === kind)?.label ?? kind;
}

type ServerField = "name" | "balance" | "last4";
const SERVER_FIELDS: Readonly<Record<string, ServerField>> = { name: "name", openingBalanceCents: "balance", last4: "last4" };

/** Adds an account, or edits one when `account` is set. A card's balance is typed as owed and stored negative. */
export function AccountDialog({ account, open, onOpenChange }: { account: Account | null; open: boolean; onOpenChange: (open: boolean) => void }) {
  const { trackChange } = useUndo();
  const create = useCreateAccount();
  const update = useUpdateAccount();
  const remove = useDeleteAccount();
  const [leaving, setLeaving] = useState(false);
  const [name, setName] = useState("");
  const [kind, setKind] = useState<AccountKind>("checking");
  const [last4, setLast4] = useState("");
  const [balance, setBalance] = useState("");
  const [cardInCredit, setCardInCredit] = useState(false);
  const [statementDay, setStatementDay] = useState("");
  const [paymentDueDay, setPaymentDueDay] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [serverErrors, setServerErrors] = useState<Partial<Record<ServerField, string>>>({});
  // One id per opening, so a repeated request cannot add the account twice.
  const newId = useRef("");
  const nameInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    newId.current = crypto.randomUUID();
    setName(account?.name ?? "");
    setKind(account?.kind ?? "checking");
    setLast4(account?.last4 ?? "");
    const opening = account?.openingBalanceCents ?? 0;
    const owedCard = account?.kind === "credit_card" && opening <= 0;
    setBalance(opening === 0 ? "" : formatMajorUnits(owedCard ? -opening : opening));
    setCardInCredit(account?.kind === "credit_card" && opening > 0);
    setStatementDay(account?.statementDay ? String(account.statementDay) : "");
    setPaymentDueDay(account?.paymentDueDay ? String(account.paymentDueDay) : "");
    setSubmitted(false);
    setLeaving(false);
    setFailure(null);
    setServerErrors({});
    // The dialog applies its own initial focus; move it to the name field after that settles.
    const timer = window.setTimeout(() => nameInputRef.current?.focus(), 50);
    return () => window.clearTimeout(timer);
  }, [open, account]);

  const option = ACCOUNT_TYPES.find((candidate) => candidate.kind === kind) ?? ACCOUNT_TYPES[0]!;
  const isCard = kind === "credit_card";
  const owed = isCard && !cardInCredit;
  const trimmedName = name.trim();
  const nameError = trimmedName.length === 0 ? "Give the account a name."
    : trimmedName.length > NAME_MAX_CHARS ? `Use ${NAME_MAX_CHARS} characters or fewer.` : null;
  const last4Error = kind === "cash" || last4.trim() === "" || /^\d{1,4}$/.test(last4.trim()) ? null : "Use the last 1 to 4 digits only.";
  const reading = balance.trim() === "" ? { ok: true as const, minor: 0 } : readMajorUnits(balance, { allowNegative: !isCard, allowZero: true });
  const openingBalanceCents = reading.ok ? (owed ? -reading.minor : reading.minor) : null;
  const balanceError = reading.ok ? null
    : reading.error === "negative" ? "Enter the amount owed without a minus sign. For a card in credit, select the box below."
      : majorUnitErrorText(reading.error, currencyMinorDigits());
  // Still on screen while it fades out, where a second click would save again.
  const pending = create.isPending || update.isPending || remove.isPending || !open;

  const input = (): AccountInput | null => openingBalanceCents === null ? null : {
    name: trimmedName,
    kind,
    last4: kind === "cash" ? null : last4.trim() || null,
    openingBalanceCents,
    statementDay: isCard && statementDay ? Number(statementDay) : null,
    paymentDueDay: isCard && paymentDueDay ? Number(paymentDueDay) : null,
  };

  const { form, focusInvalid } = useFirstInvalid();
  const fail = (err: unknown) => {
    const placed = formErrors(err, SERVER_FIELDS, "Could not save the account. Try again.");
    setServerErrors(placed.fields);
    if (Object.keys(placed.fields).length) focusInvalid();
    setFailure(placed.form);
  };

  function submit(event: React.FormEvent) {
    event.preventDefault();
    setSubmitted(true);
    const body = input();
    if (pending) return;
    if (nameError || last4Error || body === null) return focusInvalid();
    setFailure(null);
    setServerErrors({});
    const onSuccess = () => {
      onOpenChange(false);
      toast.add({ title: account ? `${trimmedName} saved` : `${trimmedName} added`, type: "success" });
    };
    if (account) update.mutate({ id: account.id, ...body }, { onSuccess, onError: fail });
    else create.mutate({ id: newId.current, ...body }, { onSuccess, onError: fail });
  }

  const finish = (label: string) => ({ changeId }: { changeId: number | null }) => {
    onOpenChange(false);
    if (changeId === null) toast.add({ title: label, type: "success" });
    else trackChange({ changeId, label });
  };

  const shownNameError = (submitted ? nameError : null) ?? serverErrors.name ?? null;
  const shownLast4Error = (submitted ? last4Error : null) ?? serverErrors.last4 ?? null;
  const shownBalanceError = (submitted ? balanceError : null) ?? serverErrors.balance ?? null;

  return (<>
    <Dialog open={open} onOpenChange={(next) => { if (!pending) onOpenChange(next); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{account ? `Edit ${account.name}` : "Add account"}</DialogTitle>
          <DialogDescription>{account?.archived ? "This account is archived. Restore it to use it again." : account ? accountKindLabel(account.kind) : "You can change these details later."}</DialogDescription>
        </DialogHeader>
        <form ref={form} onSubmit={submit}>
          <FieldGroup>
            <Field data-invalid={shownNameError ? true : undefined}>
              <FieldLabel htmlFor="aa-name">Account name</FieldLabel>
              <Input id="aa-name" ref={nameInputRef} placeholder="Main savings" value={name}
                onChange={(e) => { setName(e.target.value); setServerErrors(({ name: _name, ...rest }) => rest); }}
                aria-invalid={shownNameError ? true : undefined} aria-describedby={shownNameError ? "aa-name-error" : undefined} />
              {shownNameError ? <FieldError id="aa-name-error">{shownNameError}</FieldError> : null}
            </Field>
              <Field>
                <FieldLabel htmlFor="aa-kind">Account type</FieldLabel>
                <Select items={ACCOUNT_TYPE_ITEMS} value={kind} onValueChange={(value) => setKind(value ?? "checking")}>
                  <SelectTrigger id="aa-kind" className="w-full" aria-describedby="aa-kind-help"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {ACCOUNT_TYPE_GROUPS.map((group) => (
                      <SelectGroup key={group.label}>
                        <SelectLabel>{group.label}</SelectLabel>
                        {group.options.map((item) => <SelectItem key={item.kind} value={item.kind}>{item.label}</SelectItem>)}
                      </SelectGroup>
                    ))}
                  </SelectContent>
                </Select>
                <FieldDescription id="aa-kind-help">{option.hint}</FieldDescription>
              </Field>
              {kind === "cash" ? null : <Field data-invalid={shownLast4Error ? true : undefined}>
                <FieldLabel htmlFor="aa-last4">Last 4 digits of the {isCard ? "card" : "account"} number (optional)</FieldLabel>
                <Input id="aa-last4" inputMode="numeric" placeholder="1234" value={last4} className="w-24 tabular-nums"
                  onChange={(e) => setLast4(e.target.value)} aria-invalid={shownLast4Error ? true : undefined} aria-describedby={shownLast4Error ? "aa-last4-error aa-last4-help" : "aa-last4-help"} />
                {shownLast4Error ? <FieldError id="aa-last4-error">{shownLast4Error}</FieldError> : null}
                <FieldDescription id="aa-last4-help">Helps tell similar accounts apart. Never enter your PIN.</FieldDescription>
              </Field>}
            <Field data-invalid={shownBalanceError ? true : undefined}>
              <FieldLabel htmlFor="aa-balance">{owed ? "Amount owed" : isCard ? "Amount in credit" : "Starting balance"} ({currencySymbol()})</FieldLabel>
              <Input id="aa-balance" inputMode="decimal" placeholder={amountPlaceholder()} value={balance} className="tabular-nums"
                onChange={(e) => { setBalance(e.target.value); setServerErrors(({ balance: _balance, ...rest }) => rest); }}
                aria-invalid={shownBalanceError ? true : undefined} aria-describedby={shownBalanceError ? "aa-balance-error" : "aa-balance-help"} />
              <AmountPreview value={balance} allowNegative={!isCard} allowZero />
              {shownBalanceError ? <FieldError id="aa-balance-error">{shownBalanceError}</FieldError>
                : <FieldDescription id="aa-balance-help">{account ? "The balance before the first transaction you logged." : `What ${owed ? "you owe" : "it holds"} today. Leave out anything you ${isCard ? "bought" : "spent"} earlier.`}</FieldDescription>}
            </Field>
            {isCard ? <>
              <Field orientation="horizontal">
                <Checkbox id="aa-card-credit" checked={cardInCredit} onCheckedChange={(checked) => setCardInCredit(checked)} />
                <FieldContent>
                  <FieldLabel htmlFor="aa-card-credit">The card is in credit</FieldLabel>
                  <FieldDescription>Select this when you paid more than you owe.</FieldDescription>
                </FieldContent>
              </Field>
              <div className="grid grid-cols-2 gap-3">
                <BillingDayField id="aa-statement-day" label="Statement day" value={statementDay} onChange={setStatementDay} />
                <BillingDayField id="aa-due-day" label="Payment due day" value={paymentDueDay} onChange={setPaymentDueDay} />
                <FieldDescription className="col-span-2">Day of the month. In a shorter month, 31 means its last day.</FieldDescription>
              </div>
            </> : null}
            {failure ? <p className="text-sm text-destructive" role="alert">{failure}</p> : null}
            <DialogFooter className="sm:justify-between">
              {account ? <div className="flex gap-2">
                {account.archived ? <Button type="button" variant="ghost" disabled={pending}
                  onClick={() => update.mutate({ id: account.id, archived: false }, { onSuccess: finish(`${account.name} restored`), onError: fail })}>Restore</Button> : null}
                {account.entryCount === 0 || !account.archived ? <Button type="button" variant="danger" disabled={pending}
                  onClick={() => { setFailure(null); setLeaving(true); }}>{account.entryCount === 0 ? "Delete account" : "Archive"}</Button> : null}
              </div> : <span />}
              <div className="flex gap-2">
                <Button type="button" variant="ghost" disabled={pending} onClick={() => onOpenChange(false)}>Cancel</Button>
                <Button type="submit" disabled={pending}>{pending ? "Saving…" : account ? "Save" : "Add account"}</Button>
              </div>
            </DialogFooter>
          </FieldGroup>
        </form>
      </DialogContent>
    </Dialog>
    {account ? <LeaveAccount account={account} open={leaving && open} pending={pending} onClose={() => setLeaving(false)}
      onArchive={(adjustmentCents, onError) => update.mutate({ id: account.id, archived: true, ...(adjustmentCents !== 0 && { adjustmentCents }) },
        { onSuccess: finish(`${account.name} archived`), onError })}
      onDelete={(onError) => remove.mutate(account.id, { onSuccess: finish(`${account.name} deleted`), onError })} /> : null}
  </>);
}

/** Asks before an account goes. One with no entries can be deleted; any other is archived, with its balance brought to 0 first. */
function LeaveAccount({ account, open, pending, onClose, onArchive, onDelete }: {
  account: Account; open: boolean; pending: boolean; onClose: () => void;
  onArchive: (adjustmentCents: number, onError: (error: Error) => void) => void;
  onDelete: (onError: (error: Error) => void) => void;
}) {
  // The server's answer when somebody changed the account since this opened.
  const [needed, setNeeded] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (open) { setNeeded(null); setError(null); } }, [open]);
  const { name, kind, futureCount, entryCount, upcomingBalanceCents } = account;
  const adjustmentCents = needed ?? (upcomingBalanceCents === 0 ? 0 : -upcomingBalanceCents);
  const onError = (failed: Error) => {
    setError(failed.message);
    if (failed instanceof ApiError && typeof failed.details?.adjustmentCents === "number") setNeeded(failed.details.adjustmentCents);
  };
  const [title, body, action] = entryCount === 0
    ? [`Delete ${name}?`, "It has no transactions. Any bills set to be paid from it are deleted too. You can undo this right away, or later in History.", "Delete account"]
    : adjustmentCents === 0
      ? [`Archive ${name}?`, "It leaves the sidebar and Plan. Its transactions stay in Activity and Reports. You can restore it from Accounts.", "Archive"]
      : [`${name} is not at zero yet`, `It has ${balanceDisplay(kind === "credit_card", 0 - adjustmentCents, fmtExact).text}${futureCount ? `, counting ${futureCount === 1 ? "1 entry" : `${futureCount} entries`} dated later` : ""}. If ${kind === "credit_card" ? "you paid it off" : "you moved the money"}, cancel and log a transfer. If not, Worthnook can add a “Balance adjustment” entry dated today that ${adjustmentCents < 0 ? "takes out" : "adds"} ${fmtExact(Math.abs(adjustmentCents))}.`,
        "Add the entry and archive"];
  return (
    <AlertDialog open={open} onOpenChange={(next) => { if (!next && !pending) onClose(); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="wrap-anywhere">{title}</AlertDialogTitle>
          <AlertDialogDescription className="wrap-anywhere">{body}</AlertDialogDescription>
        </AlertDialogHeader>
        {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
        <AlertDialogFooter>
          <AlertDialogCancel variant="ghost" disabled={pending}>Cancel</AlertDialogCancel>
          <Button variant="destructive" disabled={pending} onClick={() => {
            setError(null);
            if (entryCount === 0) onDelete(onError);
            else onArchive(adjustmentCents, onError);
          }}>{action}</Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function BillingDayField({ id, label, value, onChange }: { id: string; label: string; value: string; onChange: (value: string) => void }) {
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <NativeSelect id={id} value={value} onChange={(event) => onChange(event.currentTarget.value)}>
        <NativeSelectOption value="">Not set</NativeSelectOption>
        {DAYS.map((day) => <NativeSelectOption key={day} value={day}>{day}</NativeSelectOption>)}
      </NativeSelect>
    </Field>
  );
}
