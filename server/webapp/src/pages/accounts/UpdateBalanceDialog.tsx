import { useState } from "react";

import { useUpdateTrackingBalance } from "@/api/accounts";
import { currencySymbol, fmtCents, parseMajorUnits } from "@/lib/money";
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
  const update = useUpdateTrackingBalance();

  const owed = account.kind === "liability";
  const typedCents = parseMajorUnits(amount, { allowNegative: !owed, allowZero: true });
  const current = owed ? fmtCents(-account.balanceCents) : fmtCents(account.balanceCents);
  const ERROR_ID = "ub-amount-error";

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitted(true);
    if (typedCents === null || update.isPending) return;
    update.mutate(
      { accountId: account.id, balanceCents: owed ? -typedCents : typedCents },
      {
        onSuccess: (result) => {
          toast.add({ title: result.diffCents === 0 ? "Balance unchanged" : `${account.name} updated`, type: "success" });
          onClose();
        },
        onError: (err) => toast.add({ title: err instanceof Error ? err.message : "Could not update the balance.", type: "error" }),
      },
    );
  }

  const showError = submitted && typedCents === null;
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
            <Field data-invalid={showError || undefined}>
              <FieldLabel htmlFor="ub-amount">{owed ? "Amount owed today" : "Value today"} ({currencySymbol()})</FieldLabel>
              <Input
                id="ub-amount"
                inputMode="decimal"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                className="tabular-nums"
                aria-invalid={showError ? true : undefined}
                aria-describedby={showError ? ERROR_ID : undefined}
                autoFocus
              />
              {showError ? (
                <FieldError id={ERROR_ID}>{owed ? "Enter an amount such as 25000." : "Enter an amount such as 250000."}</FieldError>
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
