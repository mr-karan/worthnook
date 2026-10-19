/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { CreateAccountVars } from "@/api/accounts";
import { AddAccountDialog, accountKindLabel } from "@/components/accounts/AddAccountDialog";
import { ApiError } from "@/lib/api";
import { setActiveCurrencyMetadata } from "@/lib/money";
import { expectNoSeriousAxeViolations } from "./accessibility";
import { selectOption } from "./select";

const created = vi.hoisted(() => ({
  calls: [] as CreateAccountVars[],
  failure: null as Error | null,
}));

vi.mock("@/hooks/useSession", () => ({
  useSignedIn: () => true,
}));

vi.mock("@/api/accounts", () => ({
  useAccounts: () => ({
    data: [{ id: "existing", sortOrder: 4 }],
    isLoading: false,
    isError: false,
  }),
  useCreateAccount: () => ({
    isPending: false,
    mutate: (
      vars: CreateAccountVars,
      opts?: { onSuccess?: (result: { account: { id: string; name: string } }) => void; onError?: (err: Error) => void },
    ) => {
      created.calls.push(vars);
      if (created.failure) opts?.onError?.(created.failure);
      else opts?.onSuccess?.({ account: { id: "created", name: vars.name } });
    },
  }),
}));

vi.mock("@/api/users", () => ({
  useUsers: () => ({
    data: [{ id: "person-a", name: "Asha", username: "asha" }, { id: "person-b", name: "Ravi", username: "ravi" }],
  }),
}));

function renderDialog() {
  const onOpenChange = vi.fn();
  const view = render(<AddAccountDialog open onOpenChange={onOpenChange} />);
  return { ...view, onOpenChange };
}

beforeEach(() => {
  created.calls = [];
  created.failure = null;
  // parseMajorUnits refuses until currency metadata is installed, as the shell does.
  setActiveCurrencyMetadata("INR", 2);
});

afterEach(cleanup);

describe("add account dialog", () => {
  test("has no serious or critical axe violations", async () => {
    // Portaled out of the container, so the audit starts at the document body.
    const { baseElement } = renderDialog();
    await expectNoSeriousAxeViolations(baseElement);
  });

  test("posts the mapped kind, onBudget, parsed balance and next sortOrder", async () => {
    const { onOpenChange } = renderDialog();

    fireEvent.change(screen.getByLabelText("Account name"), { target: { value: "  ICICI card  " } });
    await selectOption(screen.getByRole("combobox", { name: /Account type/i }), "Credit card");
    fireEvent.change(screen.getByLabelText(/Amount owed/), { target: { value: "2,500.50" } });
    fireEvent.change(screen.getByLabelText("Owner"), { target: { value: "person-b" } });
    fireEvent.change(screen.getByLabelText("Statement day"), { target: { value: "31" } });
    fireEvent.submit(screen.getByRole("button", { name: "Add account" }).closest("form")!);

    expect(created.calls).toEqual([{
      name: "ICICI card",
      kind: "credit_card",
      openingBalanceCents: -250_050,
      onBudget: true,
      sortOrder: 5,
      ownerUserId: "person-b",
      statementDay: 31,
      paymentDueDay: null,
    }]);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  test("an omitted balance starts the account at zero", () => {
    renderDialog();
    fireEvent.change(screen.getByLabelText("Account name"), { target: { value: "Petty cash" } });
    fireEvent.submit(screen.getByRole("button", { name: "Add account" }).closest("form")!);
    expect(created.calls[0]?.openingBalanceCents).toBe(0);
    expect(created.calls[0]?.kind).toBe("checking");
  });

  test("a non-card account is shared by default and sends no billing days", () => {
    renderDialog();
    expect(screen.queryByLabelText("Statement day")).toBeNull();
    fireEvent.change(screen.getByLabelText("Account name"), { target: { value: "Joint savings" } });
    fireEvent.submit(screen.getByRole("button", { name: "Add account" }).closest("form")!);
    expect(created.calls[0]?.ownerUserId).toBeNull();
    expect(created.calls[0]).not.toHaveProperty("statementDay");
    expect(created.calls[0]).not.toHaveProperty("paymentDueDay");
  });

  test("refuses a nameless account and an unparseable balance inline", () => {
    renderDialog();
    fireEvent.change(screen.getByLabelText(/Starting balance/), { target: { value: "ten" } });
    fireEvent.submit(screen.getByRole("button", { name: "Add account" }).closest("form")!);

    expect(created.calls).toEqual([]);
    expect(screen.getByText("Give the account a name.")).toBeDefined();
    expect(screen.getByText("Enter a number, such as 250 or 1,250.50.")).toBeDefined();
  });

  // aria-invalid does not say what is wrong and submit does not move focus, so
  // without an association and alert semantics a screen reader user is never told. Axe misses this.
  test("names each validation failure to the field it belongs to", () => {
    renderDialog();
    fireEvent.change(screen.getByLabelText(/Starting balance/), { target: { value: "ten" } });
    fireEvent.submit(screen.getByRole("button", { name: "Add account" }).closest("form")!);

    const name = screen.getByLabelText("Account name");
    const balance = screen.getByLabelText(/Starting balance/);
    const nameError = screen.getByText("Give the account a name.");
    const balanceError = screen.getByText("Enter a number, such as 250 or 1,250.50.");

    expect(name.getAttribute("aria-invalid")).toBe("true");
    expect(name.getAttribute("aria-describedby")).toBe(nameError.id);
    expect(nameError.id).toBeTruthy();
    expect(nameError.getAttribute("role")).toBe("alert");

    expect(balance.getAttribute("aria-invalid")).toBe("true");
    expect(balance.getAttribute("aria-describedby")).toBe(balanceError.id);
    expect(balanceError.id).toBeTruthy();
    expect(balanceError.getAttribute("role")).toBe("alert");
    expect(nameError.id).not.toBe(balanceError.id);
  });

  test("leaves no dangling description once the fields are valid", () => {
    renderDialog();
    fireEvent.submit(screen.getByRole("button", { name: "Add account" }).closest("form")!);
    expect(screen.getByLabelText("Account name").getAttribute("aria-describedby")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Account name"), { target: { value: "HDFC" } });
    expect(screen.getByLabelText("Account name").hasAttribute("aria-describedby")).toBe(false);
    expect(screen.getByLabelText("Account name").hasAttribute("aria-invalid")).toBe(false);
  });

  test("a rejected write keeps the dialog open and states why", () => {
    created.failure = new Error("Account name already used");
    const { onOpenChange } = renderDialog();

    fireEvent.change(screen.getByLabelText("Account name"), { target: { value: "HDFC" } });
    fireEvent.submit(screen.getByRole("button", { name: "Add account" }).closest("form")!);

    expect(screen.getByRole("alert").textContent).toContain("Account name already used");
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  const submitForm = () => fireEvent.submit(screen.getByRole("button", { name: "Add account" }).closest("form")!);

  test("a card balance is the amount owed: a plain number is stored as debt", async () => {
    renderDialog();
    fireEvent.change(screen.getByLabelText("Account name"), { target: { value: "HDFC card" } });
    await selectOption(screen.getByRole("combobox", { name: /Account type/i }), "Credit card");
    fireEvent.change(screen.getByLabelText("Amount owed (₹)"), { target: { value: "3000" } });
    submitForm();
    expect(created.calls[0]).toMatchObject({ kind: "credit_card", openingBalanceCents: -300_000 });
  });

  test("a card in credit is a separate choice, never a minus sign", async () => {
    renderDialog();
    fireEvent.change(screen.getByLabelText("Account name"), { target: { value: "HDFC card" } });
    await selectOption(screen.getByRole("combobox", { name: /Account type/i }), "Credit card");
    fireEvent.change(screen.getByLabelText(/Amount owed/), { target: { value: "-500" } });
    submitForm();
    expect(created.calls).toEqual([]);
    expect(screen.getByText("Enter the amount owed without a minus sign. For a card in credit, select the box below.")).toBeTruthy();

    fireEvent.click(screen.getByRole("checkbox", { name: "The card is in credit" }));
    fireEvent.change(screen.getByLabelText("Amount in credit (₹)"), { target: { value: "500" } });
    submitForm();
    expect(created.calls[0]).toMatchObject({ kind: "credit_card", openingBalanceCents: 50_000 });
  });

  test("a cash account may still start below zero", () => {
    renderDialog();
    fireEvent.change(screen.getByLabelText("Account name"), { target: { value: "HDFC" } });
    fireEvent.change(screen.getByLabelText("Starting balance (₹)"), { target: { value: "-1,00,000" } });
    submitForm();
    expect(created.calls[0]).toMatchObject({ kind: "checking", openingBalanceCents: -10_000_000 });
  });

  test("amount errors say what is wrong", () => {
    renderDialog();
    fireEvent.change(screen.getByLabelText("Account name"), { target: { value: "HDFC" } });
    const balance = screen.getByLabelText(/Starting balance/);
    fireEvent.change(balance, { target: { value: "10.505" } });
    submitForm();
    expect(screen.getByText("Use 2 decimal places or fewer.")).toBeTruthy();
    fireEvent.change(balance, { target: { value: "99999999999999999" } });
    expect(screen.getByText("This amount is too large.")).toBeTruthy();
    expect(created.calls).toEqual([]);
  });

  test("a name over the server limit is refused with a visible reason, not cut", () => {
    renderDialog();
    const name = screen.getByLabelText("Account name") as HTMLInputElement;
    fireEvent.change(name, { target: { value: "a".repeat(201) } });
    expect(name.value).toHaveLength(201);
    expect(name.hasAttribute("maxlength")).toBe(false);
    submitForm();
    expect(created.calls).toEqual([]);
    expect(screen.getByText("Use 200 characters or fewer. This name has 201.")).toBeTruthy();
  });

  test("a server validation issue shows on its field in plain words", () => {
    created.failure = new ApiError("Invalid request: name: Too big: expected string to have <=200 characters", 400, {
      code: "validation_failed",
      issues: [{ path: "name", message: "Too big: expected string to have <=200 characters" }],
    });
    renderDialog();
    fireEvent.change(screen.getByLabelText("Account name"), { target: { value: "HDFC" } });
    submitForm();
    const error = screen.getByText("Use 200 characters or fewer.");
    expect(screen.getByLabelText("Account name").getAttribute("aria-describedby")).toBe(error.id);
    expect(document.body.textContent).not.toContain("Invalid request");
  });

  test("each type has one name, the one the Accounts page shows", async () => {
    renderDialog();
    expect(screen.getByRole("combobox", { name: /Account type/i }).textContent).toContain("Current account");
    expect(screen.getByText(/A bank account for daily or business payments/)).toBeTruthy();
    // "Bank and cash" names the group, so the kind has its own name.
    expect(accountKindLabel("cash")).toBe("Cash in hand");
    expect(accountKindLabel("checking")).toBe("Current account");
  });
});
