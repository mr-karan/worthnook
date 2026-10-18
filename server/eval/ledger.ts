/// The demo seed's categories and accounts (scripts/seed-demo.ts). IDs are
/// UUID-shaped like a real ledger's, so the model sees the same kind of
/// payload it sees in production.
const GROUPS: Record<string, string[]> = {
  Income: ["Salary", "Interest"],
  Essentials: ["Rent", "Groceries", "Utilities", "Mobile & Internet", "Transport", "Healthcare", "Insurance", "Household Help"],
  Lifestyle: ["Dining Out", "Coffee & Snacks", "Shopping", "Entertainment", "Subscriptions", "Fitness", "Travel", "Gifts & Festivals"],
  Financial: ["Investments", "Bank Fees"],
};

export const evalCategories: { id: string; name: string; group: string }[] = Object.entries(GROUPS)
  .flatMap(([group, names]) => names.map((name) => ({ name, group })))
  .map((category, index) => ({ id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`, ...category }));

export function categoryName(id: string | null | undefined): string | null {
  return evalCategories.find((category) => category.id === id)?.name ?? null;
}

export const evalAccounts: { id: string; name: string }[] = [
  "HDFC Savings", "ICICI Salary", "Axis Credit Card", "HDFC Millennia", "Cash", "PhonePe Wallet", "Zerodha Coin",
].map((name, index) => ({ id: `00000000-0000-4000-9000-${String(index + 1).padStart(12, "0")}`, name }));

export function accountName(id: string | null | undefined): string | null {
  return evalAccounts.find((account) => account.id === id)?.name ?? null;
}
