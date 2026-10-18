/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { CreateAccountVars } from "@/api/accounts";
import { AddAccountDialog } from "@/components/accounts/AddAccountDialog";
import { setActiveCurrencyMetadata } from "@/lib/money";
import { expectNoSeriousAxeViolations } from "./accessibility";
import { selectOption } from "./select";

const created = vi.hoisted(() => ({
  calls: [] as CreateAccountVars[],
  failure: null as string | null,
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
      opts?: { onSuccess?: () => void; onError?: (err: Error) => void },
    ) => {
      created.calls.push(vars);
      if (created.failure) opts?.onError?.(new Error(created.failure));
      else opts?.onSuccess?.();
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
    fireEvent.change(screen.getByLabelText(/Balance today/), { target: { value: "-2500.50" } });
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
    fireEvent.change(screen.getByLabelText(/Balance today/), { target: { value: "1,000" } });
    fireEvent.submit(screen.getByRole("button", { name: "Add account" }).closest("form")!);

    expect(created.calls).toEqual([]);
    expect(screen.getByText("Give the account a name.")).toBeDefined();
    expect(screen.getByText("Enter an amount such as 1000 or -2500.50.")).toBeDefined();
  });

  // aria-invalid does not say what is wrong and submit does not move focus, so
  // without an association and alert semantics a screen reader user is never told. Axe misses this.
  test("names each validation failure to the field it belongs to", () => {
    renderDialog();
    fireEvent.change(screen.getByLabelText(/Balance today/), { target: { value: "1,000" } });
    fireEvent.submit(screen.getByRole("button", { name: "Add account" }).closest("form")!);

    const name = screen.getByLabelText("Account name");
    const balance = screen.getByLabelText(/Balance today/);
    const nameError = screen.getByText("Give the account a name.");
    const balanceError = screen.getByText("Enter an amount such as 1000 or -2500.50.");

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
    created.failure = "Account name already used";
    const { onOpenChange } = renderDialog();

    fireEvent.change(screen.getByLabelText("Account name"), { target: { value: "HDFC" } });
    fireEvent.submit(screen.getByRole("button", { name: "Add account" }).closest("form")!);

    expect(screen.getByRole("alert").textContent).toContain("Account name already used");
    expect(onOpenChange).not.toHaveBeenCalled();
  });
});
