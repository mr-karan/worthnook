import { useState } from "react";

import { type BillInput, useDeleteBill, useSaveBill } from "@/api/bills";
import type { SuggestedBill } from "@/api/reports";
import { namedCategories, useBootstrap } from "@/api/ledger";
import { AmountPreview } from "@/components/AmountPreview";
import { CategoryPicker } from "@/components/CategoryPicker";
import { DateField } from "@/components/DateField";
import { AccountSelect } from "@/components/TransactionFields";
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldContent, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from "@/components/ui/input-group";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import { amountPlaceholder, currencyMinorDigits, currencySymbol, formatMajorUnits, majorUnitErrorText, readMajorUnits } from "@/lib/money";
import type { Bill, BillCadence } from "@/lib/types";
import { fullDate } from "@/lib/dates";
import { useFirstInvalid } from "@/lib/keepFocus";
import { buildCategoryGroups } from "@/pages/transactions/filters";

export const CADENCE_LABEL: Record<BillCadence, string> = { once: "Once", weekly: "Weekly", biweekly: "Every 2 weeks", monthly: "Monthly", quarterly: "Every 3 months", semiannual: "Every 6 months", yearly: "Yearly" };
const CADENCES = Object.keys(CADENCE_LABEL) as BillCadence[];

/** An existing schedule always keeps its original direction. */
export function BillDialog({ bill, newDeposit, suggestion, onClose }: {
  suggestion?: SuggestedBill;
  bill: Bill | null;
  newDeposit?: { accountId?: string };
  onClose: () => void;
}) {
  const income = bill ? bill.amountCents > 0 : !!newDeposit;
  const action = income ? "Schedule income" : "Add bill";
  const { data } = useBootstrap();
  const accounts = (data?.accounts ?? []).map((account) => ({ id: account.id, label: account.name }));
  if (bill && !accounts.some((account) => account.id === bill.accountId)) {
    accounts.push({ id: bill.accountId, label: `${bill.accountName} (archived)` });
  }
  const save = useSaveBill();
  const remove = useDeleteBill();
  const [confirming, setConfirming] = useState(false);
  const [name, setName] = useState(bill?.name ?? suggestion?.payeeName ?? "");
  const [payeeName, setPayeeName] = useState(bill?.payeeName ?? suggestion?.payeeName ?? "");
  const initial = bill ?? suggestion;
  const [amount, setAmount] = useState(initial ? formatMajorUnits(Math.abs(initial.amountCents)) : "");
  const [cadence, setCadence] = useState<BillCadence>(bill?.cadence ?? "monthly");
  const [nextDueDate, setNextDueDate] = useState(bill?.nextDueDate ?? suggestion?.nextDueDate ?? data?.today ?? "");
  const [endDate, setEndDate] = useState(bill?.endDate ?? "");
  const [unreadEnd, setUnreadEnd] = useState(false);
  const [active, setActive] = useState(bill?.active ?? true);
  const [accountId, setAccountId] = useState(bill?.accountId ?? suggestion?.accountId ?? newDeposit?.accountId
    ?? data?.accounts.find((account) => account.kind !== "credit_card")?.id ?? accounts[0]?.id ?? "");
  const [categoryId, setCategoryId] = useState<string | null>(bill?.categoryId ?? suggestion?.categoryId ?? null);
  const [autopay, setAutopay] = useState(bill?.autopay ?? false);
  const [remindDays, setRemindDays] = useState(String(bill?.remindDaysBefore ?? 2));
  const [submitted, setSubmitted] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const { form, focusInvalid } = useFirstInvalid();
  const busy = save.isPending || remove.isPending;

  const reading = readMajorUnits(amount);
  const remind = /^\d+$/.test(remindDays.trim()) ? Number(remindDays.trim()) : null;
  const errors = {
    name: name.trim() ? null : income ? "Name the deposit." : "Name the bill.",
    amount: reading.ok ? null : majorUnitErrorText(reading.error, currencyMinorDigits()),
    date: nextDueDate ? null : "Choose a date.",
    // A bill that has ended may keep its dates.
    end: cadence !== "once" && active && endDate && nextDueDate && endDate < nextDueDate ? `Choose ${fullDate(nextDueDate)} or later, or leave this empty.` : null,
    account: accounts.some((account) => account.id === accountId) ? null : "Choose an account.",
    remind: remind !== null && remind <= 30 ? null : "Enter a number of days from 0 to 30.",
  };
  const once = cadence === "once";
  const shown = (key: keyof typeof errors) => (submitted ? errors[key] : null);

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (busy || confirming) return;
    setSubmitted(true);
    setFailure(null);
    // The field reads text it doesn't understand as empty, which here would mean no end.
    const unread = !once && !endDate && !!(document.getElementById("bill-ends") as HTMLInputElement | null)?.value.trim();
    setUnreadEnd(unread);
    if (unread || Object.values(errors).some(Boolean) || !reading.ok || remind === null) return focusInvalid();
    const input: BillInput = {
      name: name.trim(),
      payeeName: payeeName.trim() || null,
      accountId,
      categoryId,
      amountCents: income ? reading.minor : -reading.minor,
      cadence,
      nextDueDate,
      endDate: once ? null : endDate || null,
      ...bill && active !== bill.active && { active },
      autopay,
      remindDaysBefore: remind,
    };
    save.mutate({ ...input, id: bill?.id }, {
      onSuccess: () => {
        toast.add({ title: bill ? `${input.name} saved` : `${input.name} added`, type: "success" });
        onClose();
      },
      onError: (err) => setFailure(err instanceof Error ? err.message : "Could not save the schedule. Try again."),
    });
  };

  const confirmDelete = () => {
    if (!bill || busy) return;
    remove.mutate(bill.id, {
      onSuccess: () => {
        toast.add({ title: `${bill.name} deleted. Its past payments stay.`, type: "success" });
        onClose();
      },
    });
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <DialogContent className="flex max-h-[calc(100dvh-2rem)] flex-col gap-4 overflow-hidden sm:max-w-[34rem]">
        <DialogHeader className="shrink-0">
          <DialogTitle>{bill ? `Edit ${bill.name}` : action}</DialogTitle>
          <DialogDescription>{income
            ? "This is a forecast. Log the deposit when it arrives to include it in your budget."
            : once ? "When you have paid it, mark it paid to record that."
              : "A bill repeats on its schedule. When you have paid it, mark it paid to record that and move it to the next date."}</DialogDescription>
        </DialogHeader>
        <form ref={form} onSubmit={submit} className="flex min-h-0 flex-1 flex-col gap-4">
          <FieldGroup data-slot="bill-body" className="-mx-6 min-h-0 w-auto flex-1 gap-4 overflow-y-auto overscroll-contain px-6 py-1">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field data-invalid={shown("name") ? true : undefined}>
                <FieldLabel htmlFor="bill-name">Name</FieldLabel>
                <Input id="bill-name" autoFocus placeholder={income ? "Salary" : "Rent"} value={name} disabled={busy} onChange={(e) => setName(e.target.value)}
                  aria-invalid={shown("name") ? true : undefined} aria-describedby={shown("name") ? "bill-name-error" : undefined} />
                {shown("name") ? <FieldError id="bill-name-error">{shown("name")}</FieldError> : null}
              </Field>
              <Field>
                <FieldLabel htmlFor="bill-payee">{income ? "Payer" : "Payee"}</FieldLabel>
                <Input id="bill-payee" placeholder={income ? "Employer" : "Landlord"} value={payeeName} disabled={busy} onChange={(e) => setPayeeName(e.target.value)} />
              </Field>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field data-invalid={shown("amount") ? true : undefined}>
                <FieldLabel htmlFor="bill-amount">Amount</FieldLabel>
                <InputGroup>
                  <InputGroupInput id="bill-amount" inputMode="decimal" placeholder={amountPlaceholder()} value={amount} disabled={busy}
                    className="tabular-nums" onChange={(e) => setAmount(e.target.value)}
                    aria-invalid={shown("amount") ? true : undefined} aria-describedby={shown("amount") ? "bill-amount-error" : undefined} />
                  <InputGroupAddon><InputGroupText>{currencySymbol()}</InputGroupText></InputGroupAddon>
                </InputGroup>
                {shown("amount") ? <FieldError id="bill-amount-error">{shown("amount")}</FieldError> : null}
                <AmountPreview value={amount} />
              </Field>
              <Field>
                <FieldLabel htmlFor="bill-cadence">Repeats</FieldLabel>
                <NativeSelect id="bill-cadence" value={cadence} disabled={busy} onChange={(e) => setCadence(e.target.value as BillCadence)}>
                  {CADENCES.map((value) => <NativeSelectOption key={value} value={value}>{CADENCE_LABEL[value]}</NativeSelectOption>)}
                </NativeSelect>
              </Field>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field data-invalid={shown("date") ? true : undefined}>
                <FieldLabel htmlFor="bill-due">{income ? "Deposit date" : once ? "Due" : "Next due"}</FieldLabel>
                <DateField id="bill-due" value={nextDueDate} disabled={busy} onValueChange={setNextDueDate} error={shown("date")} required />
              </Field>
              <div data-invalid={shown("account") ? true : undefined} className="flex flex-col gap-1">
                <AccountSelect id="bill-account" label={income ? "Paid into" : "Paid from"} value={accountId} onChange={setAccountId} disabled={busy}
                  accounts={accounts} />
                {shown("account") ? <FieldError>{shown("account")}</FieldError> : null}
              </div>
              {!once && <Field data-invalid={shown("end") ? true : undefined}>
                <FieldLabel htmlFor="bill-ends">Ends on (optional)</FieldLabel>
                <DateField id="bill-ends" value={endDate} disabled={busy} onValueChange={setEndDate} error={shown("end") ?? (unreadEnd ? "Choose a date." : null)} />
              </Field>}
              {bill && !bill.active && <Field orientation="horizontal" className="self-end">
                <Switch id="bill-active" checked={active} disabled={busy} onCheckedChange={setActive} />
                <FieldLabel htmlFor="bill-active">{income ? "Expect this again" : "Make this bill active again"}</FieldLabel>
              </Field>}
            </div>
            {!income && <>
              <Field>
                <FieldLabel htmlFor="bill-category">Category</FieldLabel>
                <CategoryPicker id="bill-category" value={categoryId} label={namedCategories(data).find((category) => category.id === categoryId)?.name} disabled={busy} onChange={setCategoryId}
                  groups={buildCategoryGroups(data?.categories ?? [], data?.categoryGroups ?? [])} />
                <FieldDescription>The category that pays it. Bills show Covered when it holds enough.</FieldDescription>
              </Field>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field orientation="horizontal">
                  <Switch id="bill-autopay" checked={autopay} disabled={busy} onCheckedChange={setAutopay} />
                  <FieldContent>
                    <FieldLabel htmlFor="bill-autopay">Autopay</FieldLabel>
                    <FieldDescription>Your bank pays this on its own. Mark it paid here once it leaves your account.</FieldDescription>
                  </FieldContent>
                </Field>
                <Field data-invalid={shown("remind") ? true : undefined}>
                  <FieldLabel htmlFor="bill-remind">Remind days before</FieldLabel>
                  <Input id="bill-remind" inputMode="numeric" value={remindDays} disabled={busy} className="tabular-nums" onChange={(e) => setRemindDays(e.target.value)}
                    aria-invalid={shown("remind") ? true : undefined} aria-describedby={shown("remind") ? "bill-remind-error" : undefined} />
                  {shown("remind") ? <FieldError id="bill-remind-error">{shown("remind")}</FieldError> : null}
                </Field>
              </div>
            </>}
          </FieldGroup>
          {failure ? <p role="alert" className="shrink-0 text-sm text-destructive">{failure}</p> : null}
          <DialogFooter variant="split" className="shrink-0">
            {bill ? (
              <AlertDialog open={confirming} onOpenChange={(open) => { if (!busy) { remove.reset(); setConfirming(open); } }}>
                <AlertDialogTrigger render={<Button type="button" variant="danger" disabled={busy} />}>Delete</AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>Delete {bill.name}?</AlertDialogTitle>
                    <AlertDialogDescription>This stops the schedule. Past entries stay in Activity.</AlertDialogDescription>
                  </AlertDialogHeader>
                  {remove.error && <p role="alert" className="text-sm text-destructive">{remove.error.message}</p>}
                  <AlertDialogFooter>
                    <Button type="button" variant="ghost" disabled={busy} onClick={() => setConfirming(false)}>Cancel</Button>
                    <Button type="button" variant="destructive" disabled={busy} onClick={confirmDelete}>{busy ? "Deleting…" : income ? "Delete schedule" : "Delete bill"}</Button>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            ) : <span />}
            <div className="flex gap-2">
              <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button>
              <Button type="submit" disabled={busy}>{save.isPending ? "Saving…" : bill ? "Save" : action}</Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
