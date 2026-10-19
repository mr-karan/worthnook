import { useEffect, useRef, useState } from "react";

import { useAccounts, useCreateAccount } from "@/api/accounts";
import { useSignedIn } from "@/hooks/useSession";
import { formErrors } from "@/lib/api";
import type { Account } from "@/lib/types";
import { currencyMinorDigits, currencySymbol, majorUnitErrorText, readMajorUnits } from "@/lib/money";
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
import { Checkbox } from "@/components/ui/checkbox";
import {
  Field,
  FieldContent,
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
// Each kind has one name, used here and on the Accounts page.
export interface AccountTypeOption {
  label: string;
  kind: string;
  onBudget: boolean;
  /** One line that says what the type holds and, when it is so, that it stays out of the Plan. */
  hint: string;
}

export interface AccountTypeGroup {
  label: string;
  options: AccountTypeOption[];
}

const ACCOUNT_TYPE_GROUPS: readonly AccountTypeGroup[] = [
  {
    label: "Bank and cash",
    options: [
      { label: "Current account", kind: "checking", onBudget: true, hint: "A bank account for daily or business payments." },
      { label: "Savings account", kind: "savings", onBudget: true, hint: "A bank account that holds your savings." },
      { label: "Cash in hand", kind: "cash", onBudget: true, hint: "Notes and coins." },
      { label: "Wallet", kind: "wallet", onBudget: true, hint: "A prepaid or UPI wallet." },
    ],
  },
  {
    label: "Credit",
    options: [{ label: "Credit card", kind: "credit_card", onBudget: true, hint: "A card you spend on and pay back each month." }],
  },
  {
    label: "Loans",
    options: [{ label: "Loan", kind: "loan", onBudget: false, hint: "Money you borrowed and pay back over time. It is not in the Plan." }],
  },
  {
    label: "Tracking",
    options: [
      { label: "Asset", kind: "asset", onBudget: false, hint: "A value you own and update by hand, such as gold. It is not in the Plan." },
      { label: "Liability", kind: "liability", onBudget: false, hint: "A debt you update by hand, such as money borrowed from family. It is not in the Plan." },
    ],
  },
];

/** The one name of a server account kind; an unknown kind reads as its own words. */
export function accountKindLabel(kind: string): string {
  for (const group of ACCOUNT_TYPE_GROUPS) {
    const option = group.options.find((candidate) => candidate.kind === kind);
    if (option) return option.label;
  }
  return kind.charAt(0).toUpperCase() + kind.slice(1).replaceAll("_", " ");
}

// Base UI's Select resolves the trigger text from `items`, so the flattened list must match the grouped one below.
const ACCOUNT_TYPE_ITEMS = ACCOUNT_TYPE_GROUPS.flatMap((group) =>
  group.options.map((option) => ({ label: option.label, value: option.kind })),
);

const DEFAULT_KIND = "checking";

/** The server's `nameField` limit. */
export const ACCOUNT_NAME_MAX = 200;

/** Kinds whose balance is normally money owed: typed positive, stored negative. */
const OWED_KINDS: ReadonlySet<string> = new Set(["credit_card", "loan", "liability"]);

function findType(kind: string): AccountTypeOption {
  for (const group of ACCOUNT_TYPE_GROUPS) {
    const option = group.options.find((candidate) => candidate.kind === kind);
    if (option) return option;
  }
  return ACCOUNT_TYPE_GROUPS[0]!.options[0]!;
}

type ServerField = "name" | "balance";
const SERVER_FIELDS: Readonly<Record<string, ServerField>> = { name: "name", openingBalanceCents: "balance" };

export function AddAccountDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  /** Runs after the account saves, with the stored account. */
  onCreated?: (account: Account) => void;
}) {
  const connected = useSignedIn();
  const accounts = useAccounts(connected);
  const create = useCreateAccount();

  const [name, setName] = useState("");
  const [kind, setKind] = useState(DEFAULT_KIND);
  const [openingBalance, setOpeningBalance] = useState("");
  const [cardInCredit, setCardInCredit] = useState(false);
  const [ownership, setOwnership] = useState(EMPTY_OWNERSHIP_DRAFT);
  const [submitted, setSubmitted] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [serverErrors, setServerErrors] = useState<Partial<Record<ServerField, string>>>({});
  const nameInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setName("");
    setKind(DEFAULT_KIND);
    setOpeningBalance("");
    setCardInCredit(false);
    setOwnership(EMPTY_OWNERSHIP_DRAFT);
    setSubmitted(false);
    setFailure(null);
    setServerErrors({});
  }, [open]);

  // The dialog applies its own initial focus; move it to the name field after that settles.
  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => nameInputRef.current?.focus(), 50);
    return () => window.clearTimeout(timer);
  }, [open]);

  const selectedOption = findType(kind);
  const isCard = selectedOption.kind === "credit_card";
  // A card in credit is the one owed kind whose balance the bank owes back.
  const owed = OWED_KINDS.has(selectedOption.kind) && !(isCard && cardInCredit);
  const trimmedName = name.trim();
  const nameError = trimmedName.length === 0
    ? "Give the account a name."
    : trimmedName.length > ACCOUNT_NAME_MAX
      ? `Use ${ACCOUNT_NAME_MAX} characters or fewer. This name has ${trimmedName.length}.`
      : null;
  // An omitted balance is zero. An owed amount is typed positive and stored negative.
  const balanceReading = openingBalance.trim() === ""
    ? { ok: true as const, minor: 0 }
    : readMajorUnits(openingBalance, { allowNegative: !OWED_KINDS.has(selectedOption.kind), allowZero: true });
  const openingBalanceCents = balanceReading.ok ? (owed ? -balanceReading.minor : balanceReading.minor) : null;
  const balanceError = balanceReading.ok
    ? null
    : balanceReading.error === "negative"
      ? isCard
        ? "Enter the amount owed without a minus sign. For a card in credit, select the box below."
        : "Enter the amount owed without a minus sign."
      : majorUnitErrorText(balanceReading.error, currencyMinorDigits());
  const canSubmit = connected && nameError === null && openingBalanceCents !== null && !create.isPending;

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitted(true);
    if (!canSubmit || openingBalanceCents === null) return;
    setFailure(null);
    setServerErrors({});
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
        onSuccess: ({ account }) => {
          onOpenChange(false);
          toast.add({ title: `${trimmedName} added`, type: "success" });
          onCreated?.(account);
        },
        onError: (err) => {
          const placed = formErrors(err, SERVER_FIELDS, "Could not add the account. Try again.");
          setServerErrors(placed.fields);
          setFailure(placed.form);
        },
      },
    );
  }

  const shownNameError = (submitted ? nameError : null) ?? serverErrors.name ?? null;
  const shownBalanceError = (submitted ? balanceError : null) ?? serverErrors.balance ?? null;
  // aria-invalid alone never says what is wrong: the message needs an id the
  // control points at and alert semantics, since submit does not move focus. Axe passes either way.
  const NAME_ERROR_ID = "aa-name-error";
  const BALANCE_ERROR_ID = "aa-balance-error";
  const balanceLabel = owed ? "Amount owed" : isCard ? "Amount in credit" : "Starting balance";
  const balanceHint = isCard
    ? cardInCredit
      ? "The amount the bank owes you before the first transaction you log."
      : "The amount you owe on the card before the first transaction you log."
    : owed
      ? "The amount you owe before the first transaction you log."
      : "The balance before the first transaction you log.";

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
            <Field data-invalid={shownNameError ? true : undefined}>
              <FieldLabel htmlFor="aa-name">Account name</FieldLabel>
              <Input
                id="aa-name"
                placeholder="HDFC savings"
                value={name}
                onChange={(e) => { setName(e.target.value); setServerErrors(({ name: _name, ...rest }) => rest); }}
                aria-invalid={shownNameError ? true : undefined}
                aria-describedby={shownNameError ? NAME_ERROR_ID : undefined}
                ref={nameInputRef}
              />
              {shownNameError ? (
                <FieldError id={NAME_ERROR_ID}>{shownNameError}</FieldError>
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
                {selectedOption.hint}
              </FieldDescription>
            </Field>

            <Field data-invalid={shownBalanceError ? true : undefined}>
              <FieldLabel htmlFor="aa-balance">{balanceLabel} ({currencySymbol()})</FieldLabel>
              <Input
                id="aa-balance"
                inputMode="decimal"
                placeholder="0.00"
                value={openingBalance}
                onChange={(e) => { setOpeningBalance(e.target.value); setServerErrors(({ balance: _balance, ...rest }) => rest); }}
                className="tabular-nums"
                aria-invalid={shownBalanceError ? true : undefined}
                aria-describedby={shownBalanceError ? BALANCE_ERROR_ID : "aa-balance-help"}
              />
              {shownBalanceError ? (
                <FieldError id={BALANCE_ERROR_ID}>{shownBalanceError}</FieldError>
              ) : (
                <FieldDescription id="aa-balance-help">{balanceHint}</FieldDescription>
              )}
            </Field>

            {isCard ? (
              <Field orientation="horizontal">
                <Checkbox id="aa-card-credit" checked={cardInCredit} onCheckedChange={(checked) => setCardInCredit(checked)} />
                <FieldContent>
                  <FieldLabel htmlFor="aa-card-credit">The card is in credit</FieldLabel>
                  <FieldDescription>Select this when you paid more than you owe.</FieldDescription>
                </FieldContent>
              </Field>
            ) : null}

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
