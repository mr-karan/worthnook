import { useEffect, useRef, useState } from "react";

import { type AccountInput, useCreateAccount, useUpdateAccount } from "@/api/accounts";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldContent, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "@/components/ui/toast";
import { formErrors } from "@/lib/api";
import { currencyMinorDigits, currencySymbol, formatMajorUnits, majorUnitErrorText, readMajorUnits } from "@/lib/money";
import type { Account, AccountKind } from "@/lib/types";

const NAME_MAX_CHARS = 200;

const ACCOUNT_TYPE_GROUPS: ReadonlyArray<{ label: string; options: ReadonlyArray<{ label: string; kind: AccountKind; hint: string }> }> = [
  {
    label: "Bank and cash",
    options: [
      { label: "Current account", kind: "checking", hint: "A bank account for daily payments." },
      { label: "Savings account", kind: "savings", hint: "A bank account that holds your savings." },
      { label: "Cash in hand", kind: "cash", hint: "Notes and coins." },
    ],
  },
  {
    label: "Credit",
    options: [{ label: "Credit card", kind: "credit_card", hint: "A card you spend on and pay back each month." }],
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
  const create = useCreateAccount();
  const update = useUpdateAccount();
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
  const nameInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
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
  const last4Error = last4.trim() === "" || /^\d{1,4}$/.test(last4.trim()) ? null : "Use the last 1 to 4 digits only.";
  const reading = balance.trim() === "" ? { ok: true as const, minor: 0 } : readMajorUnits(balance, { allowNegative: !isCard, allowZero: true });
  const openingBalanceCents = reading.ok ? (owed ? -reading.minor : reading.minor) : null;
  const balanceError = reading.ok ? null
    : reading.error === "negative" ? "Enter the amount owed without a minus sign. For a card in credit, select the box below."
      : majorUnitErrorText(reading.error, currencyMinorDigits());
  const pending = create.isPending || update.isPending;

  const input = (): AccountInput | null => openingBalanceCents === null ? null : {
    name: trimmedName,
    kind,
    last4: last4.trim() || null,
    openingBalanceCents,
    statementDay: isCard && statementDay ? Number(statementDay) : null,
    paymentDueDay: isCard && paymentDueDay ? Number(paymentDueDay) : null,
  };

  const fail = (err: unknown) => {
    const placed = formErrors(err, SERVER_FIELDS, "Could not save the account. Try again.");
    setServerErrors(placed.fields);
    setFailure(placed.form);
  };

  function submit(event: React.FormEvent) {
    event.preventDefault();
    setSubmitted(true);
    const body = input();
    if (nameError || last4Error || body === null || pending) return;
    setFailure(null);
    setServerErrors({});
    const onSuccess = () => {
      onOpenChange(false);
      toast.add({ title: account ? `${trimmedName} saved` : `${trimmedName} added`, type: "success" });
    };
    if (account) update.mutate({ id: account.id, ...body }, { onSuccess, onError: fail });
    else create.mutate(body, { onSuccess, onError: fail });
  }

  const toggleArchived = () => {
    if (!account) return;
    update.mutate({ id: account.id, archived: !account.archived }, {
      onSuccess: () => {
        onOpenChange(false);
        toast.add({ title: account.archived ? `${account.name} restored` : `${account.name} archived`, type: "success" });
      },
      onError: fail,
    });
  };

  const shownNameError = (submitted ? nameError : null) ?? serverErrors.name ?? null;
  const shownLast4Error = (submitted ? last4Error : null) ?? serverErrors.last4 ?? null;
  const shownBalanceError = (submitted ? balanceError : null) ?? serverErrors.balance ?? null;

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!pending) onOpenChange(next); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{account ? `Edit ${account.name}` : "Add account"}</DialogTitle>
          <DialogDescription>{account ? "Archived accounts leave the sidebar and Plan but keep their history." : "You can change these details later."}</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit}>
          <FieldGroup>
            <Field data-invalid={shownNameError ? true : undefined}>
              <FieldLabel htmlFor="aa-name">Account name</FieldLabel>
              <Input id="aa-name" ref={nameInputRef} placeholder="HDFC savings" value={name}
                onChange={(e) => { setName(e.target.value); setServerErrors(({ name: _name, ...rest }) => rest); }}
                aria-invalid={shownNameError ? true : undefined} aria-describedby={shownNameError ? "aa-name-error" : undefined} />
              {shownNameError ? <FieldError id="aa-name-error">{shownNameError}</FieldError> : null}
            </Field>
            <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_8rem]">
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
              <Field data-invalid={shownLast4Error ? true : undefined}>
                <FieldLabel htmlFor="aa-last4">Last 4 digits</FieldLabel>
                <Input id="aa-last4" inputMode="numeric" placeholder="1234" value={last4} className="tabular-nums"
                  onChange={(e) => setLast4(e.target.value)} aria-invalid={shownLast4Error ? true : undefined} />
                {shownLast4Error ? <FieldError>{shownLast4Error}</FieldError> : null}
              </Field>
            </div>
            <Field data-invalid={shownBalanceError ? true : undefined}>
              <FieldLabel htmlFor="aa-balance">{owed ? "Amount owed" : isCard ? "Amount in credit" : "Starting balance"} ({currencySymbol()})</FieldLabel>
              <Input id="aa-balance" inputMode="decimal" placeholder="0.00" value={balance} className="tabular-nums"
                onChange={(e) => { setBalance(e.target.value); setServerErrors(({ balance: _balance, ...rest }) => rest); }}
                aria-invalid={shownBalanceError ? true : undefined} aria-describedby={shownBalanceError ? "aa-balance-error" : "aa-balance-help"} />
              {shownBalanceError ? <FieldError id="aa-balance-error">{shownBalanceError}</FieldError>
                : <FieldDescription id="aa-balance-help">The balance before the first transaction you log.</FieldDescription>}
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
              {account ? (
                <Button type="button" variant="ghost" className={account.archived ? undefined : "text-destructive"} disabled={pending} onClick={toggleArchived}>
                  {account.archived ? "Restore" : "Archive"}
                </Button>
              ) : <span />}
              <div className="flex gap-2">
                <Button type="button" variant="ghost" disabled={pending} onClick={() => onOpenChange(false)}>Cancel</Button>
                <Button type="submit" disabled={pending}>{pending ? "Saving…" : account ? "Save" : "Add account"}</Button>
              </div>
            </DialogFooter>
          </FieldGroup>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function BillingDayField({ id, label, value, onChange }: { id: string; label: string; value: string; onChange: (value: string) => void }) {
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <NativeSelect id={id} className="w-full" value={value} onChange={(event) => onChange(event.currentTarget.value)}>
        <NativeSelectOption value="">Not set</NativeSelectOption>
        {DAYS.map((day) => <NativeSelectOption key={day} value={day}>{day}</NativeSelectOption>)}
      </NativeSelect>
    </Field>
  );
}
