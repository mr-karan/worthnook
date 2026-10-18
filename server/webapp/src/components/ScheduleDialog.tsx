import { useMemo, useState } from "react";
import { CircleAlert, Trash2 } from "lucide-react";

import { useAccounts } from "@/api/accounts";
import { useCategories, useCategoryGroups } from "@/api/categories";
import { usePayees } from "@/api/payees";
import {
  recurrenceCadenceLabel,
  useCreateRecurrence,
  useDeleteRecurrence,
  useUpdateRecurrence,
  type Recurrence,
  type RecurrenceInput,
} from "@/api/recurrences";
import { buildCategoryGroups } from "@/pages/transactions/filters";
import { currencyMinorDigits, formatMajorUnitsAt, knownCurrencyDigits, parseMajorUnitsAt } from "@/lib/money";
import { cn } from "@/lib/utils";
import { CategoryPicker } from "@/components/CategoryPicker";
import { DateField } from "@/components/DateField";
import { AccountSelect, DirectionToggle, PayeeCombobox, type Direction } from "@/components/TransactionFields";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from "@/components/ui/input-group";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast";

/** What a new schedule starts from, such as the row a person chose to repeat. */
export type ScheduleDraft = Partial<Pick<RecurrenceInput, "accountId" | "categoryId" | "payeeName" | "amountCents" | "notes">>;

const DIRECTIONS: readonly Direction[] = ["out", "in"];

type Cadence = Pick<Recurrence, "cadence" | "interval">;

/** The common repeat choices that the server's cadence and interval can hold. */
const PRESETS: readonly Cadence[] = [
  { cadence: "daily", interval: 1 },
  { cadence: "weekly", interval: 1 },
  { cadence: "weekly", interval: 2 },
  { cadence: "weekly", interval: 4 },
  { cadence: "monthly", interval: 1 },
  { cadence: "monthly", interval: 2 },
  { cadence: "monthly", interval: 3 },
  { cadence: "monthly", interval: 6 },
  { cadence: "yearly", interval: 1 },
];

const cadenceKey = (c: Cadence) => `${c.cadence}:${c.interval}`;

function parseCadenceKey(key: string): Cadence | null {
  const [cadence, interval] = key.split(":");
  const preset = PRESETS.find((item) => item.cadence === cadence && item.interval === Number(interval));
  return preset ?? null;
}

function scheduleName(schedule: Pick<Recurrence, "payeeName" | "notes">): string {
  return schedule.payeeName?.trim() || schedule.notes?.trim() || "this schedule";
}

/**
 * Creates or edits one schedule. Mount it only while open, so each opening
 * starts from the schedule or draft it was given.
 */
export function ScheduleDialog({ schedule, draft, onClose }: {
  /** The stored schedule to edit, or null to create one. */
  schedule: Recurrence | null;
  draft?: ScheduleDraft;
  onClose: () => void;
}) {
  const accountsQ = useAccounts();
  const categoriesQ = useCategories();
  const groupsQ = useCategoryGroups();
  const payeesQ = usePayees();
  const create = useCreateRecurrence();
  const update = useUpdateRecurrence();
  const seed = schedule ?? draft ?? {};

  const activeAccounts = useMemo(() => (accountsQ.data ?? []).filter((account) => !account.archived), [accountsQ.data]);
  const [accountId, setAccountId] = useState(seed.accountId ?? "");
  const account = activeAccounts.find((item) => item.id === accountId);
  const fallbackAccountId = accountId || activeAccounts[0]?.id || "";
  const chosenAccount = account ?? activeAccounts.find((item) => item.id === fallbackAccountId);
  const digits = chosenAccount ? knownCurrencyDigits(chosenAccount.currencyCode) ?? currencyMinorDigits() : currencyMinorDigits();

  // The stored amount is formatted at its account's scale, so it waits for the accounts.
  const [typedAmount, setAmount] = useState<string | null>(null);
  const seedCode = accountsQ.data?.find((item) => item.id === seed.accountId)?.currencyCode;
  const amount = typedAmount ?? (seed.amountCents === undefined || !seedCode ? "" : formatMajorUnitsAt(Math.abs(seed.amountCents), seedCode));
  const [direction, setDirection] = useState<Direction>((seed.amountCents ?? -1) > 0 ? "in" : "out");
  const [payee, setPayee] = useState(seed.payeeName ?? "");
  const [categoryId, setCategoryId] = useState<string | null>(seed.categoryId ?? null);
  const [cadence, setCadence] = useState<Cadence>(schedule ? { cadence: schedule.cadence, interval: schedule.interval } : { cadence: "monthly", interval: 1 });
  const [nextDate, setNextDate] = useState(schedule?.nextDate ?? "");
  const [notes, setNotes] = useState(seed.notes ?? "");
  const [attempted, setAttempted] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);

  const magnitude = parseMajorUnitsAt(amount, digits);
  const problem = magnitude === null ? (amount.trim() ? "Enter a number, such as 250 or 249.50." : "Enter an amount.")
    : !fallbackAccountId ? "Choose an account."
      : !nextDate ? "Choose the date of the next payment."
        : null;
  const pending = create.isPending || update.isPending;
  const accountOptions = useMemo(() => activeAccounts.map((item) => ({ id: item.id, label: item.name })), [activeAccounts]);
  const payeeOptions = useMemo(() => (payeesQ.data ?? []).map((item) => item.name), [payeesQ.data]);
  const categoryGroups = buildCategoryGroups(categoriesQ.data ?? [], groupsQ.data ?? []);
  // A schedule saved through the API may hold a cadence the presets do not name.
  const cadenceItems = useMemo(() => {
    const list = PRESETS.some((item) => cadenceKey(item) === cadenceKey(cadence)) ? PRESETS : [...PRESETS, cadence];
    return list.map((item) => ({ value: cadenceKey(item), label: capitalise(recurrenceCadenceLabel(item)) }));
  }, [cadence]);

  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (pending) return;
    if (problem !== null || magnitude === null) {
      setAttempted(true);
      document.getElementById(magnitude === null ? "sched-amount" : !fallbackAccountId ? "sched-account" : "sched-date")?.focus();
      return;
    }
    setSaveError(null);
    const input: RecurrenceInput = {
      accountId: fallbackAccountId,
      amountCents: direction === "in" ? magnitude : -magnitude,
      payeeName: payee.trim() || null,
      categoryId,
      notes: notes.trim() || null,
      cadence: cadence.cadence,
      interval: cadence.interval,
      nextDate,
      // A new date also sets a new day of the month; the server reads it from the date.
      ...(schedule && schedule.nextDate !== nextDate ? { anchorDay: null } : {}),
    };
    const done = {
      onSuccess: () => {
        toast.add({ title: schedule ? "Schedule saved" : "Schedule added", type: "success" });
        onClose();
      },
      onError: (error: Error) => setSaveError(error.message || "Could not save the schedule. Try again."),
    };
    if (schedule) update.mutate({ id: schedule.id, patch: input }, done);
    else create.mutate(input, done);
  }

  const shownProblem = attempted ? problem : null;
  return (
    <>
      <Dialog open onOpenChange={(next) => { if (!next && !pending) onClose(); }}>
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-[36rem]">
          <DialogHeader>
            <DialogTitle>{schedule ? "Edit schedule" : "Add schedule"}</DialogTitle>
            <DialogDescription>
              Shows as upcoming in Activity and Plan. Worthnook does not record it. Log each payment when it happens.
            </DialogDescription>
          </DialogHeader>
          {accountsQ.isError ? <p role="alert" className="text-sm text-destructive">Could not load accounts.</p>
            : !accountsQ.isLoading && activeAccounts.length === 0 ? <p role="status" className="text-sm">No active accounts. Add an account first.</p> : null}
          <form onSubmit={submit} className="flex flex-col gap-4">
            <FieldGroup className="gap-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <Field>
                  <FieldLabel htmlFor="sched-amount">Amount</FieldLabel>
                  <InputGroup data-disabled={pending || undefined}>
                    <InputGroupInput
                      id="sched-amount"
                      type="text"
                      inputMode="decimal"
                      placeholder="0.00"
                      autoFocus
                      value={amount}
                      disabled={pending}
                      aria-invalid={(shownProblem !== null && magnitude === null) || undefined}
                      aria-describedby="sched-problem"
                      onChange={(event) => setAmount(event.target.value)}
                      className="tabular-nums"
                    />
                    <InputGroupAddon align="inline-end">
                      <InputGroupText>{chosenAccount?.currencyCode ?? ""}</InputGroupText>
                    </InputGroupAddon>
                  </InputGroup>
                  <DirectionToggle direction={direction} onDirectionChange={setDirection} directions={DIRECTIONS} disabled={pending} />
                </Field>
                <Field>
                  <FieldLabel htmlFor="sched-payee">Payee</FieldLabel>
                  <PayeeCombobox id="sched-payee" value={payee} onChange={setPayee} options={payeeOptions} disabled={pending} />
                </Field>
                <Field>
                  <FieldLabel htmlFor="sched-category">Category</FieldLabel>
                  <CategoryPicker id="sched-category" value={categoryId} groups={categoryGroups} disabled={pending} onChange={setCategoryId} />
                </Field>
                <AccountSelect id="sched-account" label="Account" value={fallbackAccountId} onChange={setAccountId}
                  accounts={accountOptions} disabled={pending} />
                <Field>
                  <FieldLabel htmlFor="sched-cadence">Repeats</FieldLabel>
                  <Select items={cadenceItems} value={cadenceKey(cadence)} disabled={pending}
                    onValueChange={(next) => { const parsed = next === null ? null : parseCadenceKey(String(next)); if (parsed) setCadence(parsed); }}>
                    <SelectTrigger id="sched-cadence" className="w-full"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        {cadenceItems.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </Field>
                <Field>
                  <FieldLabel htmlFor="sched-date">Next date</FieldLabel>
                  <DateField id="sched-date" value={nextDate} onValueChange={setNextDate} disabled={pending} required />
                </Field>
              </div>
              <Field>
                <FieldLabel htmlFor="sched-notes">Notes</FieldLabel>
                <Textarea id="sched-notes" value={notes} disabled={pending} onChange={(event) => setNotes(event.target.value)}
                  placeholder="Add a note" className="min-h-14" />
              </Field>
            </FieldGroup>
            <p id="sched-problem" className={cn("min-h-5 text-sm", shownProblem ? "text-destructive" : "text-muted-foreground")}>
              {shownProblem}
            </p>
            {saveError ? <p role="alert" className="text-sm text-destructive">{saveError}</p> : null}
            <DialogFooter className={schedule ? "flex-row items-center justify-between sm:justify-between" : undefined}>
              {schedule ? (
                <Button type="button" variant="ghost" className="text-destructive" disabled={pending} onClick={() => setDeleteOpen(true)}>
                  <Trash2 data-icon="inline-start" aria-hidden="true" /> Delete
                </Button>
              ) : null}
              <div className="flex items-center gap-2">
                <Button type="button" variant="ghost" disabled={pending} onClick={onClose}>Cancel</Button>
                <Button type="submit" disabled={pending || accountsQ.isLoading}>
                  {pending ? "Saving…" : schedule ? "Save" : "Add schedule"}
                </Button>
              </div>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      {schedule && deleteOpen ? (
        <DeleteScheduleDialog schedule={schedule} onClose={() => setDeleteOpen(false)} onDeleted={onClose} />
      ) : null}
    </>
  );
}

/** Confirms and deletes one schedule. Recorded transactions stay. */
export function DeleteScheduleDialog({ schedule, onClose, onDeleted }: {
  schedule: Recurrence;
  onClose: () => void;
  onDeleted?: () => void;
}) {
  const del = useDeleteRecurrence();
  const [error, setError] = useState<string | null>(null);
  function confirm() {
    setError(null);
    del.mutate(schedule.id, {
      onSuccess: () => {
        toast.add({ title: "Schedule deleted", type: "success" });
        onClose();
        onDeleted?.();
      },
      onError: (err) => setError(err.message || "Could not delete. Try again."),
    });
  }
  return (
    <AlertDialog open onOpenChange={(next) => { if (!next && !del.isPending) onClose(); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete schedule?</AlertDialogTitle>
          <AlertDialogDescription>
            Deletes the schedule for {scheduleName(schedule)}. Transactions you recorded stay.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error ? (
          <p role="alert" className="flex items-center gap-2 text-sm text-destructive">
            <CircleAlert className="size-4" aria-hidden="true" />
            {error}
          </p>
        ) : null}
        <AlertDialogFooter>
          <Button type="button" variant="ghost" disabled={del.isPending} onClick={onClose}>Cancel</Button>
          <Button type="button" variant="destructive" disabled={del.isPending} onClick={confirm}>
            {del.isPending ? "Deleting…" : "Delete"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
