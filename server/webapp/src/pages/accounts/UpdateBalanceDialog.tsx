import { useState } from "react";

import { useUpdateTrackingBalance } from "@/api/accounts";
import { formErrors } from "@/lib/api";
import { currencyDigitsIn, currencySymbol, fmtCents, majorUnitErrorText, readMajorUnitsIn } from "@/lib/money";
import { toast } from "@/components/ui/toast";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import type { Account } from "@/lib/types";

/** A liability is typed as a positive amount owed and stored negative, like a card.
 * The server books the difference as one adjustment. */
export function UpdateBalanceDialog({
  account,
  onClose,
}: {
  account: Account;
  onClose: () => void;
}) {
  const [amount, setAmount] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const update = useUpdateTrackingBalance();

  const owed = account.kind === "liability";
  const reading = readMajorUnitsIn(amount, account.currencyCode, { allowNegative: !owed, allowZero: true });
  const typedCents = reading.ok ? reading.minor : null;
  const amountError = reading.ok
    ? null
    : reading.error === "negative"
      ? "Enter the amount owed without a minus sign."
      : majorUnitErrorText(reading.error, currencyDigitsIn(account.currencyCode) ?? 0);
  const current = owed ? fmtCents(-account.balanceCents) : fmtCents(account.balanceCents);
  const ERROR_ID = "ub-amount-error";

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitted(true);
    if (typedCents === null || update.isPending) return;
    setServerError(null);
    update.mutate(
      { accountId: account.id, balanceCents: owed ? -typedCents : typedCents },
      {
        onSuccess: (result) => {
          toast.add({ title: result.diffCents === 0 ? "Balance unchanged" : `${account.name} updated`, type: "success" });
          onClose();
        },
        onError: (err) => {
          const placed = formErrors(err, { balanceCents: "amount" }, "Could not update the balance.");
          if (placed.fields.amount) setServerError(placed.fields.amount);
          if (placed.form) toast.add({ title: placed.form, type: "error" });
        },
      },
    );
  }

  const shownError = (submitted ? amountError : null) ?? serverError;
  return (
    <Dialog open onOpenChange={(next) => { if (!next && !update.isPending) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Update {account.name}</DialogTitle>
          <DialogDescription>
            {owed ? "Owed now" : "Value now"}: {current}. The change is not spending or income.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit}>
          <FieldGroup>
            <Field data-invalid={shownError ? true : undefined}>
              <FieldLabel htmlFor="ub-amount">{owed ? "Amount owed today" : "Value today"} ({currencySymbol()})</FieldLabel>
              <Input
                id="ub-amount"
                inputMode="decimal"
                value={amount}
                onChange={(e) => { setAmount(e.target.value); setServerError(null); }}
                className="tabular-nums"
                aria-invalid={shownError ? true : undefined}
                aria-describedby={shownError ? ERROR_ID : undefined}
                autoFocus
              />
              {shownError ? (
                <FieldError id={ERROR_ID}>{shownError}</FieldError>
              ) : (
                <FieldDescription>Worthnook records the difference as one adjustment dated today.</FieldDescription>
              )}
            </Field>
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={onClose} disabled={update.isPending}>
                Cancel
              </Button>
              <Button type="submit" disabled={update.isPending}>
                {update.isPending ? "Updating…" : "Update balance"}
              </Button>
            </DialogFooter>
          </FieldGroup>
        </form>
      </DialogContent>
    </Dialog>
  );
}
