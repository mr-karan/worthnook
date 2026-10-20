import { useEffect, useState } from "react";

import { useUpdateAccountSettings } from "@/api/accounts";
import { useHouseholdMonth } from "@/api/month";
import { useUsers } from "@/api/users";
import { toast } from "@/components/ui/toast";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import type { Account } from "@/lib/types";
import { formatRegisterDate } from "@/pages/transactions/filters";

/** An empty string is the "Shared" or "Not set" option, because a native select holds strings. */
export interface AccountOwnershipDraft {
  owner: string;
  statementDay: string;
  paymentDueDay: string;
}

export const EMPTY_OWNERSHIP_DRAFT: AccountOwnershipDraft = {
  owner: "",
  statementDay: "",
  paymentDueDay: "",
};

function ownershipDraftFrom(account: Account): AccountOwnershipDraft {
  return {
    owner: account.ownerUserId ?? "",
    statementDay: account.statementDay === null ? "" : String(account.statementDay),
    paymentDueDay: account.paymentDueDay === null ? "" : String(account.paymentDueDay),
  };
}

/** Billing days go only with a credit card: the server refuses them on other kinds, so a kind change clears them. */
export function ownershipPayload(draft: AccountOwnershipDraft, kind: string): {
  ownerUserId: string | null;
  statementDay?: number | null;
  paymentDueDay?: number | null;
} {
  const ownerUserId = draft.owner === "" ? null : draft.owner;
  if (kind !== "credit_card") return { ownerUserId };
  return {
    ownerUserId,
    statementDay: draft.statementDay === "" ? null : Number(draft.statementDay),
    paymentDueDay: draft.paymentDueDay === "" ? null : Number(draft.paymentDueDay),
  };
}

const DAYS = Array.from({ length: 31 }, (_, index) => String(index + 1));

export function AccountOwnershipFields({
  idPrefix,
  kind,
  draft,
  onChange,
  disabled,
}: {
  idPrefix: string;
  kind: string;
  draft: AccountOwnershipDraft;
  onChange: (draft: AccountOwnershipDraft) => void;
  disabled?: boolean;
}) {
  const users = useUsers();
  return (
    <>
      <Field>
        <FieldLabel htmlFor={`${idPrefix}-owner`}>Owner</FieldLabel>
        <NativeSelect
          id={`${idPrefix}-owner`}
          className="w-full"
          value={draft.owner}
          onChange={(event) => onChange({ ...draft, owner: event.currentTarget.value })}
          disabled={disabled}
          aria-describedby={`${idPrefix}-owner-help`}
        >
          <NativeSelectOption value="">Shared</NativeSelectOption>
          {(users.data ?? []).map((user) => (
            <NativeSelectOption key={user.id} value={user.id}>{user.name}</NativeSelectOption>
          ))}
        </NativeSelect>
        <FieldDescription id={`${idPrefix}-owner-help`}>
          Insights splits spending by account owner.
        </FieldDescription>
      </Field>

      {kind === "credit_card" ? (
        <div className="grid grid-cols-2 gap-3">
          <BillingDayField
            id={`${idPrefix}-statement-day`}
            label="Statement day"
            value={draft.statementDay}
            onChange={(statementDay) => onChange({ ...draft, statementDay })}
            disabled={disabled}
          />
          <BillingDayField
            id={`${idPrefix}-due-day`}
            label="Payment due day"
            value={draft.paymentDueDay}
            onChange={(paymentDueDay) => onChange({ ...draft, paymentDueDay })}
            disabled={disabled}
          />
          <FieldDescription className="col-span-2">
            Day of the month. In a shorter month, 31 means its last day.
          </FieldDescription>
        </div>
      ) : null}
    </>
  );
}

function BillingDayField({
  id,
  label,
  value,
  onChange,
  disabled,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <NativeSelect
        id={id}
        className="w-full"
        value={value}
        onChange={(event) => onChange(event.currentTarget.value)}
        disabled={disabled}
      >
        <NativeSelectOption value="">Not set</NativeSelectOption>
        {DAYS.map((day) => (
          <NativeSelectOption key={day} value={day}>{day}</NativeSelectOption>
        ))}
      </NativeSelect>
    </Field>
  );
}

export function AccountSettingsDialog({
  account,
  onOpenChange,
}: {
  account: Account | null;
  onOpenChange: (open: boolean) => void;
}) {
  const update = useUpdateAccountSettings();
  const month = useHouseholdMonth();
  const [draft, setDraft] = useState(EMPTY_OWNERSHIP_DRAFT);
  const [frozen, setFrozen] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    if (account === null) return;
    setDraft(ownershipDraftFrom(account));
    setFrozen(account.frozenSince !== null);
    setFailure(null);
  }, [account]);

  if (account === null) return null;
  const target = account;

  function submit(event: React.FormEvent) {
    event.preventDefault();
    setFailure(null);
    const today = month.data?.today;
    // A card frozen earlier keeps its date, so charges since then stay visible.
    const frozenSince = !frozen ? null : target.frozenSince ?? today;
    if (frozenSince === undefined) {
      setFailure("Could not read today's date. Try again.");
      return;
    }
    update.mutate(
      { accountId: target.id, ...ownershipPayload(draft, target.kind), ...(target.kind === "credit_card" ? { frozenSince } : {}) },
      {
        onSuccess: () => {
          onOpenChange(false);
          toast.add({ title: `${target.name} updated`, type: "success" });
        },
        onError: (err) =>
          setFailure(err instanceof Error ? err.message : "Could not save the account. Try again."),
      },
    );
  }

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{target.name}</DialogTitle>
          <DialogDescription>
            {target.kind === "credit_card"
              ? "Who owns this card and when it bills."
              : "Who owns this account."}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit}>
          <FieldGroup>
            <AccountOwnershipFields
              idPrefix="as"
              kind={target.kind}
              draft={draft}
              onChange={setDraft}
              disabled={update.isPending}
            />
            {target.kind === "credit_card" ? (
              <Field orientation="horizontal">
                <Checkbox id="as-frozen" checked={frozen} onCheckedChange={(checked) => setFrozen(checked)} disabled={update.isPending} />
                <FieldContent>
                  <FieldLabel htmlFor="as-frozen">Frozen</FieldLabel>
                  <FieldDescription>
                    {target.frozenSince
                      ? `Frozen since ${formatRegisterDate(target.frozenSince, { day: "numeric", month: "short", year: "numeric" })}. Overview warns when a new charge books on this card.`
                      : "Select this when you stop using the card. Overview warns when a new charge books on it."}
                  </FieldDescription>
                </FieldContent>
              </Field>
            ) : null}
            {failure ? (
              <p className="text-sm text-destructive" role="alert">
                {failure}
              </p>
            ) : null}
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={update.isPending}>
                {update.isPending ? "Saving…" : "Save"}
              </Button>
            </DialogFooter>
          </FieldGroup>
        </form>
      </DialogContent>
    </Dialog>
  );
}
