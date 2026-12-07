/** A fixture ledger with known report figures, for the Insights reconciliation tests. Amounts are whole rupees, signed. */

type Request = (path: string, init: RequestInit) => Response | Promise<Response>;

const GROUPS = [
  { key: "income", name: "Income", isIncome: true, categories: ["Salary"] },
  { key: "bills", name: "Bills", isIncome: false, categories: ["Rent", "Utilities", "Phone"] },
  { key: "everyday", name: "Everyday", isIncome: false, categories: ["Groceries", "Transport", "Dining", "Medical"] },
  { key: "fun", name: "Fun", isIncome: false, categories: ["Entertainment"] },
] as const;

type CategoryName = typeof GROUPS[number]["categories"][number];
type Row = [date: string, payee: string, category: CategoryName, rupees: number];

const SALARY_ROWS: Row[] = [
  ["2026-07-01", "Employer", "Salary", 150_000], ["2026-07-05", "Landlord", "Rent", -40_000],
  ["2026-07-18", "Uber", "Transport", -3_200], ["2026-07-22", "BESCOM", "Utilities", -2_400],
  ["2026-07-25", "Airtel", "Phone", -999],
  ["2026-08-01", "Employer", "Salary", 150_000], ["2026-08-05", "Landlord", "Rent", -40_000],
  ["2026-08-17", "Uber", "Transport", -4_100], ["2026-08-22", "BESCOM", "Utilities", -2_750],
  ["2026-08-25", "Airtel", "Phone", -999],
  ["2026-09-01", "Employer", "Salary", 150_000], ["2026-09-05", "Landlord", "Rent", -40_000],
  ["2026-09-16", "Uber", "Transport", -3_600], ["2026-09-22", "BESCOM", "Utilities", -3_100],
  ["2026-09-25", "Airtel", "Phone", -999],
  ["2026-10-01", "Employer", "Salary", 150_000], ["2026-10-05", "Landlord", "Rent", -40_000],
  ["2026-10-12", "Uber", "Transport", -2_900], ["2026-10-14", "Apollo Pharmacy", "Medical", -1_800],
];

const REGALIA_ROWS: Row[] = [
  ["2026-07-10", "BigBasket", "Groceries", -7_800], ["2026-07-15", "Swiggy", "Dining", -2_600],
  ["2026-07-27", "BookMyShow", "Entertainment", -1_200],
  ["2026-08-09", "BigBasket", "Groceries", -8_400], ["2026-08-16", "Zomato", "Dining", -3_400],
  ["2026-08-30", "BookMyShow", "Entertainment", -900],
  ["2026-09-08", "BigBasket", "Groceries", -9_100], ["2026-09-12", "BigBasket", "Groceries", 1_000],
  ["2026-09-19", "Swiggy", "Dining", -2_900],
  ["2026-10-08", "BigBasket", "Groceries", -6_900], ["2026-10-16", "Swiggy", "Dining", -850],
];

export interface ReconciliationLedger {
  salaryAccountId: string;
  regaliaAccountId: string;
  categoryIds: Record<CategoryName, string>;
  groupIds: Record<typeof GROUPS[number]["key"], string>;
}

async function post(request: Request, path: string, body: unknown): Promise<Record<string, { id: string }>> {
  const response = await request(path, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  if (response.status !== 201) throw new Error(`POST ${path} answered ${response.status}: ${await response.text()}`);
  return await response.json() as Record<string, { id: string }>;
}

export async function seedReconciliationLedger(request: Request): Promise<ReconciliationLedger> {
  const groupIds: Partial<ReconciliationLedger["groupIds"]> = {};
  const categoryIds: Partial<ReconciliationLedger["categoryIds"]> = {};
  for (const [groupOrder, group] of GROUPS.entries()) {
    const created = await post(request, "/api/v1/category-groups", { name: group.name, isIncome: group.isIncome, sortOrder: groupOrder });
    const groupId = created.group!.id;
    groupIds[group.key] = groupId;
    for (const [order, name] of group.categories.entries()) {
      const category = await post(request, "/api/v1/categories", { name, groupId, sortOrder: order });
      categoryIds[name] = category.category!.id;
    }
  }
  const salary = await post(request, "/api/v1/accounts", { name: "HDFC Salary", kind: "checking", openingBalanceCents: 300_000_00, sortOrder: 0 });
  const regalia = await post(request, "/api/v1/accounts", { name: "HDFC Regalia", kind: "credit_card", openingBalanceCents: -48_000_00, sortOrder: 1 });
  const ids = categoryIds as Record<CategoryName, string>;
  const book = (accountId: string, [date, payeeName, category, rupees]: Row) => post(request, "/api/v1/transactions", {
    accountId, date, payeeName, categoryId: ids[category], amountCents: rupees * 100, cleared: true,
  });
  for (const row of SALARY_ROWS) await book(salary.account!.id, row);
  for (const row of REGALIA_ROWS) await book(regalia.account!.id, row);
  await post(request, "/api/v1/transactions", {
    accountId: salary.account!.id, transferAccountId: regalia.account!.id, date: "2026-09-28",
    payeeName: "HDFC Regalia payment", amountCents: -10_000_00, cleared: true,
  });
  return {
    salaryAccountId: salary.account!.id,
    regaliaAccountId: regalia.account!.id,
    categoryIds: ids,
    groupIds: groupIds as ReconciliationLedger["groupIds"],
  };
}
