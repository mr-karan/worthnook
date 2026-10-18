import { useEffect, useRef, useState } from "react";

import { useAccounts, useCreateAccount } from "@/api/accounts";
import { useSignedIn } from "@/hooks/useSession";
import { currencySymbol, parseMajorUnits } from "@/lib/money";
import { toast } from "@/components/ui/toast";
import { Button } from "@/components/ui/button";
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
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  AccountOwnershipFields,
  EMPTY_OWNERSHIP_DRAFT,
  ownershipPayload,
} from "./AccountSettingsDialog";

// Account types mirror the server's kinds; the choice also decides plan participation.
export interface AccountTypeOption {
  label: string;
  kind: string;
  onBudget: boolean;
}

export interface AccountTypeGroup {
  label: string;
  explanation: string;
  options: AccountTypeOption[];
}

const ACCOUNT_TYPE_GROUPS: readonly AccountTypeGroup[] = [
  {
    label: "Cash",
    explanation: "Money you can spend now.",
    options: [
      { label: "Bank account", kind: "checking", onBudget: true },
      { label: "Savings", kind: "savings", onBudget: true },
      { label: "Cash in hand", kind: "cash", onBudget: true },
      { label: "Wallet", kind: "wallet", onBudget: true },
    ],
  },
  {
    label: "Credit",
    explanation: "A card you spend on and repay each cycle.",
    options: [{ label: "Credit card", kind: "credit_card", onBudget: true }],
  },
  {
    label: "Loans",
    explanation: "A balance you pay off over time.",
    options: [{ label: "Loan", kind: "loan", onBudget: false }],
  },
  {
    label: "Tracking",
    explanation: "A value you update by hand, such as a house or gold. It counts in your net position.",
    options: [
      { label: "Asset", kind: "asset", onBudget: false },
      { label: "Liability", kind: "liability", onBudget: false },
    ],
  },
];

// Base UI's Select resolves the trigger text from `items`, so the flattened list must match the grouped one below.
const ACCOUNT_TYPE_ITEMS = ACCOUNT_TYPE_GROUPS.flatMap((group) =>
  group.options.map((option) => ({ label: option.label, value: option.kind })),
);

const DEFAULT_KIND = "checking";

function findType(kind: string): { group: AccountTypeGroup; option: AccountTypeOption } {
  for (const group of ACCOUNT_TYPE_GROUPS) {
    const option = group.options.find((candidate) => candidate.kind === kind);
    if (option) return { group, option };
  }
  const fallback = ACCOUNT_TYPE_GROUPS[0]!;
  return { group: fallback, option: fallback.options[0]! };
}

export function AddAccountDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
}) {
  const connected = useSignedIn();
  const accounts = useAccounts(connected);
  const create = useCreateAccount();

  const [name, setName] = useState("");
  const [kind, setKind] = useState(DEFAULT_KIND);
  const [openingBalance, setOpeningBalance] = useState("");
  const [ownership, setOwnership] = useState(EMPTY_OWNERSHIP_DRAFT);
  const [submitted, setSubmitted] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setName("");
    setKind(DEFAULT_KIND);
    setOpeningBalance("");
    setOwnership(EMPTY_OWNERSHIP_DRAFT);
    setSubmitted(false);
    setFailure(null);
  }, [open]);

  // The dialog applies its own initial focus; move it to the name field after that settles.
  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => nameInputRef.current?.focus(), 50);
    return () => window.clearTimeout(timer);
  }, [open]);

  const { group: selectedGroup, option: selectedOption } = findType(kind);
  const trimmedName = name.trim();
  const nameValid = trimmedName.length > 0;
  // An omitted opening balance is zero; balances may be negative (card, loan).
  const rawBalance = openingBalance.trim();
  const openingBalanceCents =
    rawBalance === ""
      ? 0
      : parseMajorUnits(rawBalance, { allowNegative: true, allowZero: true });
  const balanceValid = openingBalanceCents !== null;
  const canSubmit = connected && nameValid && balanceValid && !create.isPending;

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitted(true);
    if (!canSubmit || openingBalanceCents === null) return;
    setFailure(null);
    // Append with an explicit sortOrder so new accounts are not all tied at 0.
    const highestSortOrder = (accounts.data ?? []).reduce(
      (highest, account) => Math.max(highest, account.sortOrder),
      -1,
    );
    create.mutate(
      {
        name: trimmedName,
        kind: selectedOption.kind,
        openingBalanceCents,
        onBudget: selectedOption.onBudget,
        sortOrder: highestSortOrder + 1,
        ...ownershipPayload(ownership, selectedOption.kind),
      },
      {
        onSuccess: () => {
          onOpenChange(false);
          toast.add({ title: `${trimmedName} added`, type: "success" });
        },
        onError: (err) =>
          setFailure(err instanceof Error ? err.message : "Could not add the account. Try again."),
      },
    );
  }


  const showNameError = submitted && !nameValid;
  const showBalanceError = submitted && !balanceValid;
  // aria-invalid alone never says what is wrong: the message needs an id the
  // control points at and alert semantics, since submit does not move focus. Axe passes either way.
  const NAME_ERROR_ID = "aa-name-error";
  const BALANCE_ERROR_ID = "aa-balance-error";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Add account</DialogTitle>
          <DialogDescription>
            You can change these details later.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={submit}>
          <FieldGroup>
            <Field data-invalid={showNameError || undefined}>
              <FieldLabel htmlFor="aa-name">Account name</FieldLabel>
              <Input
                id="aa-name"
                placeholder="HDFC savings"
                value={name}
                onChange={(e) => setName(e.target.value)}
                aria-invalid={showNameError ? true : undefined}
                aria-describedby={showNameError ? NAME_ERROR_ID : undefined}
                ref={nameInputRef}
              />
              {showNameError ? (
                <FieldError id={NAME_ERROR_ID}>Give the account a name.</FieldError>
              ) : null}
            </Field>

            <Field>
              <FieldLabel htmlFor="aa-kind">Account type</FieldLabel>
              {/* No placeholder entry, so the value is never null; fall back to the default kind. */}
              <Select
                items={ACCOUNT_TYPE_ITEMS}
                value={kind}
                onValueChange={(value) => setKind(value ?? DEFAULT_KIND)}
              >
                <SelectTrigger id="aa-kind" className="w-full" aria-describedby="aa-kind-help">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {ACCOUNT_TYPE_GROUPS.map((group) => (
                    <SelectGroup key={group.label}>
                      <SelectLabel>{group.label}</SelectLabel>
                      {group.options.map((option) => (
                        <SelectItem key={option.kind} value={option.kind}>
                          {option.label}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  ))}
                </SelectContent>
              </Select>
              <FieldDescription id="aa-kind-help">
                {selectedGroup.label}: {selectedGroup.explanation}{" "}
                {selectedOption.onBudget
                  ? "It is part of the Plan."
                  : "It is not part of the Plan."}
              </FieldDescription>
            </Field>

            <Field data-invalid={showBalanceError || undefined}>
              <FieldLabel htmlFor="aa-balance">Balance today ({currencySymbol()})</FieldLabel>
              <Input
                id="aa-balance"
                inputMode="decimal"
                placeholder="0.00"
                value={openingBalance}
                onChange={(e) => setOpeningBalance(e.target.value)}
                className="tabular-nums"
                aria-invalid={showBalanceError ? true : undefined}
                aria-describedby={showBalanceError ? BALANCE_ERROR_ID : undefined}
              />
              {showBalanceError ? (
                <FieldError id={BALANCE_ERROR_ID}>
                  Enter an amount such as 1000 or -2500.50.
                </FieldError>
              ) : (
                <FieldDescription>
                  Empty means zero. Use a minus sign for money you owe.
                </FieldDescription>
              )}
            </Field>

            <AccountOwnershipFields
              idPrefix="aa"
              kind={selectedOption.kind}
              draft={ownership}
              onChange={setOwnership}
            />

            {failure ? (
              <p className="text-sm text-destructive" role="alert">
                {failure}
              </p>
            ) : null}

            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={create.isPending}>
                {create.isPending ? "Adding…" : "Add account"}
              </Button>
            </DialogFooter>
          </FieldGroup>
        </form>
      </DialogContent>
    </Dialog>
  );
}
