import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { desc, eq, sql } from "drizzle-orm";
import { z } from "zod";

import { canonicalCreditCardPaymentCategoryId } from "../canonical_ids.ts";
import type { Db } from "../db/index.ts";
import { accounts, apps, budgets, categories, categoryGroups, categoryTargets, changes, payeeCategories, recurrences, savedReports, transactions, users } from "../db/schema.ts";
import { AUTO_ASSIGN_STRATEGIES } from "../repos/auto_assign.ts";
import { saveCardEnvelope } from "../repos/budget.ts";
import { recordCommand } from "../repos/command.ts";
import { operations } from "../routes/operation.ts";
import { send, testApp } from "../test_support.ts";
import { createSession } from "./sessions.ts";
import { type Area, lacks, NEEDS } from "./app_access.ts";
import { addApp, type AppAccess } from "./apps.ts";

const EVERYTHING = { transactions: "change", accounts: "change", plan: "change", bills: "change", payees: "read", reports: "read" } as const;
const needsOf = new Map(NEEDS.flatMap(([needs, names]) => names.map(name => [name, needs] as const)));
const open = [...needsOf].flatMap(([name, needs]) => needs ? [[name, needs] as const] : []);
const all = operations(testApp().app);
const route = (name: string) => all.find(op => op.name === name)!;

beforeEach(() => { vi.useFakeTimers({ now: new Date("2026-07-15T12:00:00Z"), toFake: ["Date"] }); });
afterEach(() => { vi.useRealTimers(); });

// ---- A ledger where every name, ID and amount says which area it belongs to ----

const BANK = "acct-bank", CARD = "acct-card", CASH = "acct-cash", FOOD = "cat-food", FUN = "cat-fun", TRIP = "cat-trip";
const ENVELOPE = canonicalCreditCardPaymentCategoryId(CARD);

function ledger(requireAuth = false) {
  const { app, db } = testApp({ requireAuth });
  const account = { archived: false, last4: null, statementDay: null, paymentDueDay: null };
  db.insert(accounts).values([
    { ...account, id: BANK, name: "Acctname Bank", kind: "checking", last4: "4417", openingBalanceCents: 9_000_013_37 },
    { ...account, id: CARD, name: "Acctname Card", kind: "credit_card", last4: "9921", openingBalanceCents: -22_033_19, statementDay: 3, paymentDueDay: 28 },
    { ...account, id: CASH, name: "Acctname Cash", kind: "cash", openingBalanceCents: 41_077_53 },
  ]).run();
  db.insert(categoryGroups).values([
    { id: "group-daily", name: "Groupname Daily" }, { id: "group-empty", name: "Groupname Empty" },
    { id: "group-income", name: "Groupname Income", isIncome: true },
  ]).run();
  db.insert(categories).values([
    { id: FOOD, groupId: "group-daily", name: "Catname Food" }, { id: FUN, groupId: "group-daily", name: "Catname Fun" },
    { id: TRIP, groupId: "group-daily", name: "Catname Trip" }, { id: "cat-gifts", groupId: "group-daily", name: "Catname Gifts" },
    { id: "cat-salary", groupId: "group-income", name: "Catname Salary" },
  ]).run();
  saveCardEnvelope(db, { id: CARD, name: "Acctname Card", sortOrder: 0 });
  db.insert(budgets).values([
    { categoryId: FOOD, month: "2026-07", assignedCents: 9_117_31 }, { categoryId: FUN, month: "2026-07", assignedCents: 422_19 },
    { categoryId: TRIP, month: "2026-07", assignedCents: 3_131_41 }, { categoryId: "cat-gifts", month: "2026-07", assignedCents: 555_01 },
    // Last month too, so that every auto-assign strategy has something to copy.
    { categoryId: TRIP, month: "2026-06", assignedCents: 1_271_93 },
  ]).run();
  db.insert(categoryTargets).values([
    { categoryId: FOOD, kind: "monthly", behavior: "set_aside", amountCents: 12_345_67, dueDay: 25 },
    { categoryId: TRIP, kind: "by_date", amountCents: 88_121_11, dueDate: "2026-12-01" },
  ]).run();
  const row = (id: string, accountId: string, categoryId: string | null, payeeName: string, amountCents: number, date: string, more = {}) =>
    ({ id: "tx-" + id, accountId, categoryId, payeeName: "Payeename " + payeeName, amountCents, date, notes: "Notetext " + id, cleared: true, ...more });
  db.insert(transactions).values([
    row("1", BANK, FOOD, "Grocer", -1_013_27, "2026-07-02", { tags: ["Tagname trip"], location: { lat: 12.97, lng: 77.64, name: "Placename one" } }),
    row("2", BANK, FOOD, "Grocer", -2_029_31, "2026-07-08", { tags: ["Tagname trip", "Tagname work"] }),
    row("3", BANK, FUN, "Cinema", -619_43, "2026-07-09", { cleared: false }),
    row("4", CARD, FUN, "Cinema", -733_57, "2026-07-10"),
    row("5", CARD, FOOD, "Bakery", -811_61, "2026-07-11"),
    row("6", CARD, null, "Unknown", -157_79, "2026-07-12", { cleared: false }),
    row("7", CASH, FUN, "Bakery", -271_83, "2026-06-20"),
    row("8", CASH, FOOD, "Grocer", -314_15, "2026-06-21"),
    row("9", BANK, "cat-salary", "Employer", 60_061_67, "2026-06-01"),
    row("10", BANK, "cat-salary", "Employer", 60_083_71, "2026-07-01"),
    // A second one of each, so that no total is one transaction's amount.
    row("21", BANK, FOOD, "Bakery", -1_109_11, "2026-07-03", { cleared: false }), row("22", BANK, FUN, "Theatre", -563_89, "2026-07-04"),
    row("23", CARD, FUN, "Theatre", -683_21, "2026-07-10", { cleared: false }), row("24", CARD, FOOD, "Bakery", -907_33, "2026-07-11"),
    row("25", CARD, null, "Unknown", -167_41, "2026-07-12"), row("26", CASH, FUN, "Cinema", -281_09, "2026-06-20", { cleared: false }),
    row("27", CASH, FOOD, "Bakery", -331_33, "2026-06-21", { cleared: false }), row("28", BANK, "cat-salary", "Employer", 1_777_19, "2026-06-01"),
    row("29", BANK, "cat-salary", "Employer", 1_888_37, "2026-07-01"), row("30", BANK, TRIP, "Hotel", -1_213_49, "2026-07-14"),
    row("31", CASH, FUN, "Phone", -293_57, "2026-07-05"),
    // It could be the rent bill's payment.
    { ...row("11", BANK, TRIP, "", -7_771_23, "2026-07-14"), payeeName: "Sharedpayee Rent" },
    { ...row("33", BANK, TRIP, "", -7_003_39, "2026-07-13"), payeeName: "Sharedpayee Rent" },
    // Not here yet.
    row("12", BANK, FUN, "Theatre", -977_77, "2026-07-25"),
    row("34", CASH, null, "Found", 77_03, "2026-07-13"),
    // The same price three months running, which is suggested as a bill.
    ...["2026-05-10", "2026-06-10", "2026-07-10"].map((date, i) => row("4" + i, BANK, FUN, "Streaming", -649_07, date)),
    row("43", BANK, FUN, "Cinema", -123_45, "2026-05-11"), row("44", CARD, FOOD, "Bakery", -188_99, "2026-06-11"),
    // A bill's payment at a new price.
    row("50", CARD, FOOD, "Power", -2_377_01, "2026-06-10", { recurrenceId: "bill-power", origin: "recurrence" }),
    // Leaves this account short before its date.
    row("19", CASH, FUN, "Cruise", -93_011_59, "2026-07-20"),
    // Pays the phone bill.
    row("32", BANK, FUN, "Phone", -517_03, "2026-06-05", { recurrenceId: "bill-phone", origin: "recurrence" }),
    row("13", BANK, FUN, "Phone", -499_01, "2026-07-05", { recurrenceId: "bill-phone", origin: "recurrence" }),
    // Two rows that either could be the other side of tx-16.
    row("14", CASH, null, "Moved", 1_501_03, "2026-07-13"), row("15", CASH, null, "Moved", 1_501_03, "2026-07-13"),
    row("16", BANK, null, "Moved", -1_501_03, "2026-07-13"),
    { ...row("17", BANK, null, "None", -2_003_09, "2026-07-06"), payeeName: null, transferAccountId: CASH, transferGroupId: "move" },
    { ...row("18", CASH, null, "None", 2_003_09, "2026-07-06"), payeeName: null, notes: "Notetext 17", transferAccountId: BANK, transferGroupId: "move" },
  ]).run();
  const bill = (id: string, accountId: string, categoryId: string | null, amountCents: number, nextDueDate: string) => ({
    id: "bill-" + id, name: "Billname " + id, payeeName: "Billpayee " + id, accountId, categoryId, amountCents, nextDueDate,
    cadence: "monthly" as const, anchorDay: Number(nextDueDate.slice(8)), notes: "Billnote " + id,
  });
  db.insert(recurrences).values([
    { ...bill("rent", BANK, TRIP, -7_771_23, "2026-07-16"), payeeName: "Sharedpayee Rent" },
    bill("phone", BANK, FUN, -499_01, "2026-08-05"), bill("power", CARD, FOOD, -1_877_41, "2026-07-10"),
    bill("insurance", BANK, TRIP, -1_303_07, "2026-07-28"), bill("salary", BANK, "cat-salary", 60_102_53, "2026-08-01"),
  ]).run();
  // The phone bill was marked paid here, so deleting that payment makes it due again.
  const saved = (row: object) => Object.fromEntries(Object.entries(row).map(([field, value]) => [field, typeof value === "boolean" ? Number(value) : value]));
  const phone = saved(db.select().from(recurrences).where(eq(recurrences.id, "bill-phone")).get()!);
  const payment = saved(db.select().from(transactions).where(eq(transactions.id, "tx-13")).get()!);
  db.insert(changes).values({ rows: [{ table: "transactions", before: null, after: payment },
    { table: "recurrences", before: { ...phone, nextDueDate: "2026-07-05" }, after: phone }] }).run();
  db.insert(savedReports).values({ id: "report-1", name: "Reportname Food", filters: { accountId: [BANK], categoryId: [FOOD], filterPayee: ["Payeename Grocer"], tag: ["Tagname trip"] } }).run();
  db.insert(payeeCategories).values({ normalizedPayee: "payeename grocer", categoryId: FOOD }).run();
  return { app, db };
}

// Which areas may show each kind of mark. A row's own columns and what it prints are in PART_OF and SHOWS below.
const MARKS: Record<string, { areas: Area[]; text?: string[] }> = {
  "transaction id": { areas: ["transactions"], text: ["tx-"] },
  "transaction note": { areas: ["transactions"], text: ["Notetext"] },
  "tag": { areas: ["transactions"], text: ["Tagname"] },
  "place": { areas: ["transactions"], text: ["Placename"] },
  "payee name": { areas: ["transactions", "payees"], text: ["Payeename"] },
  "payee of a bill and its payments": { areas: ["transactions", "payees", "bills"], text: ["Sharedpayee"] },
  "account id": { areas: ["accounts"], text: ["acct-"] },
  "account name": { areas: ["accounts"], text: ["Acctname"] },
  "last digits": { areas: ["accounts"], text: ["4417", "9921"] },
  "category id": { areas: ["plan"], text: ["cat-", ENVELOPE] },
  "category name": { areas: ["plan"], text: ["Catname"] },
  "group": { areas: ["plan"], text: ["group-", "Groupname"] },
  "bill id": { areas: ["bills"], text: ["bill-"] },
  "bill name": { areas: ["bills"], text: ["Billname"] },
  "bill payee": { areas: ["bills"], text: ["Billpayee"] },
  "bill note": { areas: ["bills"], text: ["Billnote"] },
  "report": { areas: ["reports"], text: ["report-", "Reportname"] },
  "transaction amount": { areas: ["transactions"] },
  "account balance": { areas: ["accounts"] },
  "all bank and cash money": { areas: ["accounts"] },
  "category amount": { areas: ["plan"] },
  "bill amount": { areas: ["bills"] },
};

/** The amounts of each kind in the ledger as it was made, balances and what each category has left included. */
async function amounts({ app, db }: ReturnType<typeof ledger>) {
  const cents = (values: number[]) => new Set(values.filter(Boolean).map(Math.abs));
  const { groups, readyToAssignParts } = (await send(app, "GET", "/api/v1/budget/plan")).body;
  const plan = groups.flatMap((group: any) => group.categories);
  const shown = (await send(app, "GET", "/api/v1/accounts")).body.accounts;
  const of = {
    "account balance": cents(shown.flatMap((row: any) => [row.openingBalanceCents, row.balanceCents])),
    "all bank and cash money": cents([readyToAssignParts.cashCents]),
    "category amount": cents([...plan.flatMap((row: any) => [row.assignedCents, row.availableCents]), ...db.select().from(categoryTargets).all().map(row => row.amountCents)]),
    "bill amount": cents(db.select().from(recurrences).all().map(row => row.amountCents)),
    "transaction amount": cents(db.select().from(transactions).all().map(row => row.amountCents)),
  };
  // A bill and its payment have the same amount, so it does not tell them apart.
  for (const amount of of["bill amount"]) if (of["transaction amount"].delete(amount)) of["bill amount"].delete(amount);
  const seen = Object.values(of).flatMap(set => [...set]);
  expect(new Set(seen).size, "an amount belongs to one kind").toBe(seen.length);
  return of as Record<string, Set<number>>;
}

/** Every kind of mark in a reply, amounts written in a sentence included. */
function marksIn(reply: unknown, money: Record<string, Set<number>>) {
  const found = new Set<string>();
  const text = (raw: string) => {
    // A random ID or a hash can hold any four digits.
    const value = raw.replace(/\b[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\b|\b[0-9a-f]{64}\b/g, "");
    for (const [kind, { text = [] }] of Object.entries(MARKS)) if (text.some(mark => value.includes(mark))) found.add(kind);
    const plain = value.replaceAll(",", "");
    for (const [kind, set] of Object.entries(money)) for (const amount of set) if (plain.includes((amount / 100).toFixed(2))) found.add(kind);
  };
  const walk = (value: unknown): void => {
    if (typeof value === "string") text(value);
    else if (typeof value === "number") {
      for (const [kind, set] of Object.entries(money)) if (set.has(Math.abs(value))) found.add(kind);
    } else if (value && typeof value === "object") for (const [key, inner] of Object.entries(value)) { text(key); walk(inner); }
  };
  walk(reply);
  return found;
}

const AREA_OF_TABLE: Record<string, Area> = {
  transactions: "transactions", accounts: "accounts", recurrences: "bills", payee_categories: "payees", saved_reports: "reports",
  categories: "plan", category_groups: "plan", category_targets: "plan", budgets: "plan",
};

/** Every row of every table but the app's own and the change history, which only says what the others show. */
function tables(db: Db) {
  const names = db.all<{ name: string }>(sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT IN ('apps', 'changes', 'sqlite_sequence')`);
  return new Map(names.map(({ name }) => [name, JSON.stringify(db.all(sql.raw(`SELECT * FROM "${name}"`)))]));
}
const changed = (before: Map<string, string>, after: Map<string, string>) => [...after].filter(([name, rows]) => rows !== before.get(name)).map(([name]) => name);

// ---- What each operation may show and change besides the areas it needs ----

/** A row's columns name rows of other areas. Seeing the row shows those IDs. */
const PART_OF: Partial<Record<Area, string[]>> = {
  transactions: ["account id", "category id", "bill id"],
  bills: ["account id", "category id"],
};
const each = (names: string[], values: string[]) => Object.fromEntries(names.map(name => [name, values]));
/** Known exceptions, by operation. One that is not here fails, and so does one that is no longer true. */
const SHOWS: Record<string, string[]> = {
  // A row has the names of its account and category.
  ...each(["list_bills", "create_bill", "update_bill", "mark_bill_paid", "skip_bill"], ["account name", "category name"]),
  ...each(["search_transactions", "overview", "read_saved_report"], ["category name"]),
  recurring_report: ["account name"],
  // The category for a card's bill has the card's name. The plan also says what the bills in a category still need, and what
  // it divides: all bank and cash money, which is the balance if there is one account.
  list_categories: ["account name"],
  ...each(["budget_plan", "assign_budget", "move_budget", "set_target", "set_targets", "clear_target", "auto_assign"], ["account name", "bill amount", "all bank and cash money"]),
  ...each(["preview_plan", "compare_plans", "apply_plan"], ["bill amount"]),
  // Reports add up spending by day, category and payee. The total of one transaction is its amount.
  period_report: ["category id", "category name", "payee name", "payee of a bill and its payments", "transaction amount"],
  monthly_review: ["payee name", "payee of a bill and its payments", "transaction amount"],
  ...each(["spending_trends", "income_expense"], ["category id", "category name", "group"]),
  spending_breakdown: ["category name", "group"],
  // What the report filters by.
  list_saved_reports: ["account id", "category id", "payee name", "tag"],
};
/** What these show of an area is only totals, which have no mark. All reports are totals too. */
const ONLY_TOTALS: Record<string, Area[]> = { compare_forecast: ["accounts", "bills"], spending_room: ["bills"], preview_auto_assign: ["plan"] };
const ALSO_CHANGES: Record<string, string[]> = {
  // Saving a category for a payee remembers it for the next time.
  ...each(["create_transaction", "update_transaction", "bulk_update_transactions", "mark_bill_paid", "delete_category"], ["payee_categories"]),
  // The bill it paid is due again.
  ...each(["delete_transaction", "bulk_delete_transactions"], ["recurrences"]),
  // A credit card has a category that holds the money for its bill.
  ...each(["create_account", "update_account"], ["categories"]),
  // A report that filters by the tag follows its new name.
  rename_tag: ["saved_reports"],
};

// ---- One or more real calls of each operation, its refusals included ----

type Owner = (method: string, path: string, body?: unknown) => Promise<any>;
interface Call { id?: string; query?: string; body?: unknown | ((owner: Owner) => Promise<unknown>); status?: number; code?: string }
const month = "2026-07";
const spend = { accountId: BANK, categoryId: FOOD, payeeName: "Shop", amountCents: -100, date: "2026-07-15" };
const newBill = { name: "Water", accountId: BANK, categoryId: FOOD, amountCents: -100, cadence: "monthly", nextDueDate: "2026-07-20" };
const target = { kind: "monthly", behavior: "set_aside", amountCents: 500, dueDay: null };
const reconcile = (more: object) => async (owner: Owner) => {
  const { revision } = await owner("GET", `/api/v1/accounts/${BANK}/reconcile`);
  return { revision, ...more };
};
const range = "startDate=2026-07-01&endDate=2026-07-31";

const CALLS: Record<string, Call[]> = {
  get_app: [{}],
  get_settings: [{}],
  get_month: [{}, { query: "month=nope", status: 400 }],
  search_transactions: [{}, { query: "totals=register&" + range }, { query: "totals=spending&" + range }, { query: "query=Grocer" }, { query: "startDate=nope", status: 400 }],
  get_transaction: [{ id: "tx-1" }, { id: "tx-17" }, { id: "tx-13" }, { id: "nope", status: 404 }],
  list_tags: [{}],
  create_transaction: [{ body: spend, status: 201 }, { body: { ...spend, categoryId: undefined, transferAccountId: CASH }, status: 201 },
    { body: { ...spend, accountId: "nope" }, status: 422 }, { body: { ...spend, categoryId: ENVELOPE }, status: 409, code: "card_payment_category" },
    { body: { ...spend, categoryId: "nope" }, status: 422 }],
  update_transaction: [{ id: "tx-1", body: { categoryId: FUN } }, { id: "tx-17", body: { amountCents: -5 } }, { id: "nope", body: {}, status: 404 },
    { id: "tx-17", body: { categoryId: FOOD }, status: 409, code: "transfer_leg_locked" }, { id: "tx-13", body: { amountCents: 5 }, status: 409, code: "payment_direction" },
    { id: "tx-1", body: { categoryId: ENVELOPE }, status: 409, code: "card_payment_category" }],
  bulk_update_transactions: [{ body: { transactionIds: ["tx-1", "tx-4"], patch: { categoryId: FUN, addTags: ["Tagname work"] } } },
    { body: { transactionIds: ["tx-1", "nope"], patch: { cleared: false } }, status: 404 },
    { body: { transactionIds: ["tx-1", "tx-17"], patch: { categoryId: FUN } }, status: 409, code: "transfer_leg_locked" },
    { body: { transactionIds: ["tx-1"], patch: { categoryId: ENVELOPE } }, status: 409, code: "card_payment_category" },
    { body: { transactionIds: ["tx-1"], patch: { categoryId: "nope" } }, status: 422 },
    { body: { transactionIds: ["tx-2"], patch: { addTags: Array.from({ length: 20 }, (_, i) => "t" + i) } }, status: 400, code: "too_many_tags" }],
  bulk_delete_transactions: [{ body: { transactionIds: ["tx-1", "tx-13", "tx-17"] } }, { body: { transactionIds: ["tx-1", "nope"] }, status: 404 }],
  tag_matching_transactions: [{ body: { filters: { categoryId: FOOD }, count: 9, addTags: ["new"] } },
    { body: { filters: { categoryId: FOOD }, count: 1, addTags: ["new"] }, status: 409, code: "count_changed" }],
  preview_delete_transaction: [{ id: "tx-13" }, { id: "nope", status: 404 }],
  delete_transaction: [{ id: "tx-1" }, { id: "tx-17" }, { id: "tx-13" }, { id: "nope", status: 404 }],
  convert_to_transfer: [{ id: "tx-3", body: { counterpartAccountId: CASH } },
    { id: "tx-16", body: { counterpartAccountId: CASH, counterpartTransactionId: "tx-14" } },
    { id: "tx-16", body: { counterpartAccountId: CASH }, status: 409 }, { id: "tx-3", body: { counterpartAccountId: BANK }, status: 400 },
    { id: "tx-17", body: { counterpartAccountId: CARD }, status: 400 }, { id: "tx-3", body: { counterpartAccountId: "nope" }, status: 404 },
    { id: "nope", body: { counterpartAccountId: CASH }, status: 404 }],
  rename_tag: [{ body: { tag: "Tagname trip", name: "Tagname tour" } }, { body: { tag: "nope", name: "x" }, status: 404 }],
  delete_tag: [{ query: "tag=Tagname%20work" }, { query: "tag=nope", status: 404 }],
  list_accounts: [{}],
  get_account: [{ id: BANK }, { id: CARD }, { id: "nope", status: 404 }],
  create_account: [{ body: { name: "New", kind: "savings" }, status: 201 }, { body: { name: "New", kind: "credit_card" }, status: 201 },
    { body: { name: "New", statementDay: 1 }, status: 422 }],
  update_account: [{ id: CASH, body: { name: "Wallet" } }, { id: CARD, body: { name: "New card" } },
    { id: CARD, body: { kind: "cash" }, status: 409, code: "card_payment_history" }, { id: "nope", body: {}, status: 404 }],
  review_account: [{ id: BANK }, { id: CARD }, { id: "nope", status: 404 }],
  reconcile_account: [
    { id: BANK, body: async (owner: Owner) => {
      const { revision, clearedBalanceCents } = await owner("GET", `/api/v1/accounts/${BANK}/reconcile`);
      return { revision, transactionIds: ["tx-3"], statementBalanceCents: clearedBalanceCents - 619_43 };
    } },
    { id: BANK, body: { revision: "0".repeat(64), transactionIds: [], statementBalanceCents: 0 }, status: 409, code: "stale_review" },
    { id: BANK, body: reconcile({ transactionIds: ["tx-4"], statementBalanceCents: 0 }), status: 400, code: "invalid_selection" },
    { id: BANK, body: reconcile({ transactionIds: [], statementBalanceCents: 1 }), status: 409, code: "balance_mismatch" },
    { id: "nope", body: { revision: "0".repeat(64), transactionIds: [], statementBalanceCents: 0 }, status: 404 }],
  cash_flow: [{}, { query: "through=2026-10-01" }, { query: "accountId=nope", status: 404 }, { query: "skipIncome=nope", status: 409, code: "stale_deposit" }],
  list_category_groups: [{}],
  list_categories: [{}],
  budget_plan: [{}, { query: "month=2026-06" }],
  preview_auto_assign: [{ query: "month=2026-07" }],
  preview_plan: [{ body: { month, scenario: { kind: "payday" } } }, { body: { month, scenario: { kind: "purchase", categoryId: FUN, amountCents: 5_000_00, fromCategoryId: null } } },
    { body: { month, scenario: { kind: "assign", assignments: [{ categoryId: "nope", assignedCents: 1 }] } }, status: 404 }],
  compare_plans: [{ body: { month, options: [{ name: "a", scenario: { kind: "payday" } }, { name: "b", scenario: { kind: "assign", assignments: [{ categoryId: FOOD, assignedCents: 5 }] } }] } }],
  create_category_group: [{ body: { name: "New" }, status: 201 }],
  update_category_group: [{ id: "group-daily", body: { name: "New" } }, { id: "group-daily", body: { isIncome: true }, status: 409, code: "budget_history" }, { id: "nope", body: {}, status: 404 }],
  delete_category_group: [{ id: "group-empty" }, { id: "group-daily", status: 409, code: "group_not_empty" }, { id: "nope", status: 404 }],
  create_category: [{ body: { name: "New", groupId: "group-daily" }, status: 201 }, { body: { name: "New", groupId: "nope" }, status: 404 }],
  move_category: [{ id: FOOD, body: { beforeId: null } }, { id: ENVELOPE, body: { beforeId: null }, status: 409, code: "card_payment_category" }, { id: "nope", body: { beforeId: null }, status: 404 }],
  move_category_group: [{ id: "group-daily", body: { beforeId: null } }, { id: "nope", body: { beforeId: null }, status: 404 }],
  update_category: [{ id: FOOD, body: { name: "New" } }, { id: ENVELOPE, body: { name: "New" }, status: 409, code: "card_payment_category" },
    { id: FOOD, body: { groupId: "group-income" }, status: 409, code: "budget_history" }, { id: "nope", body: {}, status: 404 }],
  delete_category: [{ id: TRIP }, { id: FOOD }, { id: ENVELOPE, status: 409, code: "card_payment_category" }, { id: "nope", status: 404 }],
  assign_budget: [{ body: { categoryId: FOOD, month, assignedCents: 5 } }, { body: { categoryId: "nope", month, assignedCents: 5 }, status: 404 }],
  move_budget: [{ body: { month, fromCategoryId: FOOD, toCategoryId: FUN, amountCents: 5 } }, { body: { month, fromCategoryId: FOOD, toCategoryId: FOOD, amountCents: 5 }, status: 400 },
    { body: { month, fromCategoryId: null, toCategoryId: "nope", amountCents: 5 }, status: 404 }],
  set_target: [{ id: FUN, body: { month, target } }, { id: "nope", body: { month, target }, status: 404 }],
  set_targets: [{ body: { month, targets: [{ categoryId: FUN, target }] } }, { body: { month, targets: [{ categoryId: "nope", target }] }, status: 404 }],
  clear_target: [{ id: FOOD, query: "month=2026-07" }, { id: FOOD, status: 400 }],
  auto_assign: AUTO_ASSIGN_STRATEGIES.map(strategy => ({ body: { month, strategy } })),
  apply_plan: [{ body: async (owner: Owner) => {
    const input = { month, scenario: { kind: "assign", assignments: [{ categoryId: FOOD, assignedCents: 5 }] } };
    return { ...input, revision: (await owner("POST", "/api/v1/budget/preview", input)).revision };
  } }, { body: async (owner: Owner) => {
    const input = { month, scenario: { kind: "payday" } };
    return { ...input, revision: (await owner("POST", "/api/v1/budget/preview", input)).revision };
  } }, { body: { month, scenario: { kind: "payday" }, revision: "0".repeat(64) }, status: 409 }],
  budget_snapshot: [{}],
  list_alerts: [{}],
  list_reminders: [{}],
  list_bills: [{}],
  bills_summary: [{}],
  create_bill: [{ body: newBill, status: 201 }, { body: { ...newBill, accountId: "nope" }, status: 422 }, { body: { ...newBill, categoryId: ENVELOPE }, status: 409, code: "card_payment_category" }],
  update_bill: [{ id: "bill-rent", body: { name: "New" } }, { id: "bill-rent", body: { categoryId: "nope" }, status: 422 }, { id: "nope", body: {}, status: 404 }],
  delete_bill: [{ id: "bill-rent" }, { id: "bill-phone" }, { id: "nope", status: 404 }],
  mark_bill_paid: [{ id: "bill-power", body: { dueDate: "2026-07-10" }, status: 201 }, { id: "bill-rent", body: { transactionId: "tx-11" } },
    { id: "bill-power", body: { dueDate: "2026-07-09" }, status: 409, code: "bill_changed" }, { id: "bill-power", body: { transactionId: "tx-13" }, status: 409, code: "transaction_linked_elsewhere" },
    { id: "bill-power", body: { transactionId: "tx-17" }, status: 400, code: "invalid_payment" }, { id: "bill-power", body: { amountCents: 5 }, status: 400, code: "invalid_amount" },
    { id: "bill-power", body: { accountId: "nope" }, status: 422 }, { id: "nope", body: {}, status: 404 }, { id: "bill-power", body: { transactionId: "nope" }, status: 404 }],
  skip_bill: [{ id: "bill-power", body: { dueDate: "2026-07-10" } },
    // It links the charge that already covers the first date, and skips the next.
    { id: "bill-rent", body: { dueDate: "2026-08-16" } },
    { id: "bill-power", body: { dueDate: "2026-07-09" }, status: 409, code: "bill_changed" },
    { id: "nope", body: { dueDate: "2026-07-10" }, status: 404 }],
  list_payees: [{}, { query: "query=Groc" }, { query: "limit=0", status: 400 }],
  entry_suggestions: [{}],
  period_report: [{ query: range }, { query: "startDate=nope&endDate=nope", status: 400 }],
  monthly_history: [{}],
  spending_places: [{ query: range }, { query: "startDate=nope&endDate=nope", status: 400 }],
  spending_breakdown: [{}, { query: `accountId=${BANK}` }],
  spending_trends: [{}],
  income_expense: [{}],
  age_of_money: [{}],
  list_saved_reports: [{}],
  read_saved_report: [{ id: "report-1" }, { id: "nope", status: 404 }],
  overview: [{}, { query: "asOf=2027-01-01", status: 400 }],
  goal_outlook: [{}, { query: `categoryId=${TRIP}&monthlyCents=100` }],
  monthly_review: [{}],
  recurring_report: [{}],
  compare_forecast: [{}],
  spending_room: [{}],
};

async function call(app: ReturnType<typeof testApp>["app"], name: string, sample: Call, token?: string) {
  const { method, path, param } = route(name);
  const owner: Owner = async (method, path, body) => (await send(app, method, path, body)).body;
  const body = typeof sample.body === "function" ? await sample.body(owner) : sample.body;
  const url = path.replace(`:${param}`, encodeURIComponent(sample.id ?? "")) + (sample.query ? "?" + sample.query : "");
  return send(app, method, url, body, token ? { authorization: "Bearer " + token } : {});
}
function ownerOf(db: Db) {
  const { id } = db.insert(users).values({ id: crypto.randomUUID(), name: "Asha", username: "asha", role: "owner" }).returning().get();
  return { authorization: "Bearer " + createSession(db, id).token };
}
const appWith = (db: Db, access: unknown) => addApp(db, { name: "App", access: access as AppAccess }).token;

test("every operation has one entry, and every entry is an operation", () => {
  const entries = NEEDS.flatMap(([, names]) => names);
  expect([...entries].sort()).toEqual(all.map(op => op.name).sort());
  expect(open.map(([name]) => name).filter(name => name !== "events").sort()).toEqual(Object.keys(CALLS).sort());
  for (const name of Object.keys({ ...SHOWS, ...ALSO_CHANGES, ...ONLY_TOTALS })) expect(CALLS).toHaveProperty(name);
});

test("an app that cannot read bills may delete a bill's payment, but isn't told about the bill", async () => {
  const { app, db } = ledger();
  const paid = async () => (await send(app, "POST", "/api/v1/bills/bill-power/mark-paid", { dueDate: "2026-07-10" })).body.transaction.id;
  const remove = async (access: AppAccess) => (await send(app, "DELETE", "/api/v1/transactions/" + await paid(), undefined, { authorization: "Bearer " + appWith(db, access) })).body;
  expect(await remove({ transactions: "change" } as AppAccess)).not.toHaveProperty("dueAgain");
  expect((await remove({ transactions: "change", bills: "read" } as AppAccess)).dueAgain).toMatchObject([{ billId: "bill-power", dueDate: "2026-07-10" }]);
});

test("OpenAPI says what an app needs for each operation and filter, and describes the replies as they are", async () => {
  const { app, db } = ledger();
  const spec = (await send(app, "GET", "/api/v1/openapi.json")).body;
  for (const { name, method, path } of all) {
    const described = spec.paths[path.replace(/:(\w+)/g, "{$1}")][method.toLowerCase()];
    expect(described["x-app-access"], name).toEqual(needsOf.get(name) ?? undefined);
    for (const parameter of described.parameters) {
      const filtered = lacks({}, [name], [parameter.name]);
      if (parameter["x-app-access"]) expect(filtered, name).toEqual({ ...needsOf.get(name), ...parameter["x-app-access"] });
      else if (filtered) expect(filtered, name).toEqual(needsOf.get(name));
    }
  }
  const token = appWith(db, { bills: "read" });
  for (const name of ["get_app", "get_settings", "list_bills"]) {
    const { schema } = spec.paths[route(name).path].get.responses["200"].content["application/json"];
    const reply = await call(app, name, {}, token);
    expect(z.fromJSONSchema(schema).safeParse(reply.body).error, name).toBeUndefined();
  }
});

test("an app reads its own name, access and expiry, and nobody else can", async () => {
  const { app, db } = ledger(true);
  const expiresAt = Date.now() + 60_000;
  const { token } = addApp(db, { name: "Calendar", access: { bills: "read" }, expiresAt });
  const read = (headers: Record<string, string>) => send(app, "GET", "/api/v1/app", undefined, headers);
  const { body, headers } = await read({ authorization: "Bearer " + token });
  expect(body).toEqual({ app: { name: "Calendar", access: { bills: "read" }, expiresAt } });
  // It depends on who asks, so no cache may keep it.
  expect([headers.get("cache-control"), headers.get("etag")]).toEqual(["no-store", null]);
  expect((await read(ownerOf(db))).status).toBe(404);
  expect((await read({})).status).toBe(401);
});

test("API routes that are not operations are a fixed list, closed to an app with every area", async () => {
  const { app, db } = testApp();
  const known = new Set(all.map(op => op.method + op.path));
  const others = app.routes.filter(({ method, path }) => path.startsWith("/api/") && method !== "ALL" && !known.has(method + path));
  expect(others.map(({ method, path }) => `${method} ${path}`)).toEqual(["GET /api/v1/openapi.json",
    ...["", "/read-only", "/add"].flatMap(path => ["POST", "GET", "DELETE"].map(method => `${method} /api/v1/mcp${path}`))]);
  const headers = { authorization: "Bearer " + appWith(db, EVERYTHING) };
  for (const { method, path } of others) expect(await send(app, method, path, undefined, headers), path).toMatchObject({ status: 403, body: { code: "app_access" } });
});

const variants = (path: string) => [path, path + "/", path.replace("/v1/", "/v1//"), path.replace(/[a-z](?=[^/]*$)/, char => "%" + char.charCodeAt(0).toString(16))];

test.each([true, false])("what is closed stays closed to an app with every area, however the path is written (sign-in %s)", async requireAuth => {
  const { app, db } = ledger(requireAuth);
  const headers = { authorization: "Bearer " + appWith(db, EVERYTHING) };
  const before = tables(db);
  const closed = all.filter(op => needsOf.get(op.name) === null);
  expect(closed.length).toBeGreaterThan(40);
  for (const { name, method, path, param } of closed) {
    for (const url of variants(path.replace(`:${param}`, "x"))) {
      const reply = await send(app, method, url, method === "GET" ? undefined : {}, headers);
      expect(reply, `${name} ${url}`).toMatchObject({ status: 403, body: { code: "app_access" } });
      if (method === "GET") expect((await send(app, "HEAD", url, undefined, headers)).status).toBe(403);
    }
  }
  expect(changed(before, tables(db))).toEqual([]);
});

test("a missing or lower area is refused, says which, and changes nothing", async () => {
  const { app, db } = ledger();
  const before = tables(db);
  const refused = async (name: string, access: object, needs: object) => {
    const token = appWith(db, access);
    for (const sample of CALLS[name] ?? [{}]) {
      expect((await call(app, name, sample, token)), `${name} with ${JSON.stringify(access)}`)
        .toMatchObject({ status: 403, body: { code: "app_access", needs } });
    }
  };
  for (const [name, needs] of open) {
    const areas = Object.entries(needs) as [Area, "read" | "change"][];
    if (!areas.length) continue;
    await refused(name, {}, needs);
    // Every area but one.
    for (const [area, level] of areas) {
      const { [area]: _, ...rest } = EVERYTHING;
      await refused(name, rest, { [area]: level });
      if (level === "change") await refused(name, { ...rest, [area]: "read" }, { [area]: level });
    }
  }
  expect(changed(before, tables(db))).toEqual([]);
});

test.each(open.filter(([name]) => name !== "events"))("%s gets through with exactly its areas, and shows and changes only those", async (name, needs) => {
  const areas = Object.keys(needs) as Area[];
  const allowed = new Set(areas.flatMap(area => [...PART_OF[area] ?? [], ...Object.keys(MARKS).filter(kind => MARKS[kind]!.areas.includes(area))]));
  const seen = new Set<string>(), wrote = new Set<string>(), shown = new Set<string>();
  const shape = CALLS[name]!.find(sample => !sample.status || sample.status < 300)!;
  // An unknown query and a bad body, besides the refusals listed above.
  const bad: Call[] = [{ ...shape, query: "nope=1", status: 400 }, ...(route(name).method === "GET" ? [] : [{ ...shape, body: { nope: 1 }, status: -1 }])];
  for (const sample of [...CALLS[name]!, ...bad]) {
    const { app, db } = ledger();
    const money = await amounts({ app, db });
    const token = appWith(db, needs);
    const before = tables(db);
    const reply = await call(app, name, sample, token);
    const label = `${name} ${JSON.stringify(sample)} ${JSON.stringify(reply.body).slice(0, 300)}`;
    if (sample.status !== -1) expect.soft(reply.status, label).toBe(sample.status ?? 200);
    if (sample.code) expect.soft(reply.body.code, label).toBe(sample.code);
    for (const kind of marksIn(reply.body, money)) (allowed.has(kind) ? shown : seen).add(kind);
    const tablesChanged = changed(before, tables(db));
    if (reply.status >= 400) expect.soft(tablesChanged, label).toEqual([]);
    for (const table of tablesChanged) wrote.add(table);
  }
  const writes = [...wrote].filter(table => needs[AREA_OF_TABLE[table]!] !== "change").sort();
  const unused = areas.filter(area => needs[area] === "change" && ![...wrote].some(table => AREA_OF_TABLE[table] === area));
  // An empty reply would prove nothing, so each area it reads must show something.
  const empty = route(name).method === "GET" ? areas.filter(area => area !== "reports" && !ONLY_TOTALS[name]?.includes(area) && ![...shown].some(kind => MARKS[kind]!.areas.includes(area))) : [];
  const sorted = (names: Iterable<string> = []) => [...names].sort();
  expect({ shows: sorted(seen), writes, unused, empty }).toEqual({ shows: sorted(SHOWS[name]), writes: sorted(ALSO_CHANGES[name]), unused: [], empty: [] });
});

test("the filters an app can send without reading transactions are a fixed list", () => {
  const plain = new Set(["month", "months", "startDay", "startDate", "endDate", "startMonth", "endMonth", "limit"]);
  const filters = open.filter(([, needs]) => !needs.transactions).flatMap(([name]) => {
    const { method, schema } = route(name);
    const fields = method === "GET" && schema instanceof z.ZodObject ? Object.keys(schema.shape).filter(field => !plain.has(field)) : [];
    return fields.length ? [[name, fields]] : [];
  });
  // Text, notes, tags or a transaction's ID would let an app guess, and watch a total for the answer.
  expect(Object.fromEntries(filters)).toEqual({
    preview_auto_assign: ["categoryId"], goal_outlook: ["categoryId", "monthlyCents"], list_payees: ["query"],
    // In or out only, for names an app with payees can already list.
    entry_suggestions: ["direction"],
    // Reports show every category already. An account needs its own area, below.
    spending_trends: ["categoryId", "accountId"], income_expense: ["categoryId", "accountId"],
    compare_forecast: ["everydayCents", "extraCents", "cutCents"],
  });
});

test.each(["spending_trends", "income_expense"])("%s by account needs accounts too", async name => {
  const { app, db } = ledger();
  const reports = appWith(db, { reports: "read" }), both = appWith(db, { reports: "read", accounts: "read" });
  expect((await call(app, name, { query: "categoryId=" + FOOD }, reports)).status).toBe(200);
  for (const query of ["accountId=" + BANK, `accountId=${BANK}&accountId=${CARD}`, "%61ccountId=" + BANK, "accountId="]) {
    expect(await call(app, name, { query }, reports), query).toMatchObject({ status: 403, body: { code: "app_access", needs: { accounts: "read" } } });
  }
  expect((await call(app, name, { query: "accountId=" + BANK }, both)).status).toBe(200);
});

test("one path belongs to one operation, apart from search", () => {
  const overlaps = all.flatMap(({ name, method, path, param }) => all.filter(other => other.name !== name && other.method === method &&
    !param && new RegExp("^" + other.path.replace(/:\w+/g, "[^/]+") + "$").test(path)).map(other => [name, other.name]));
  expect(overlaps).toEqual([["search_transactions", "get_transaction"]]);
  // Every operation a path finds must be allowed, and one closed to apps closes it.
  expect(lacks({ transactions: "read" }, ["search_transactions", "get_transaction"])).toEqual({});
  expect(lacks({ transactions: "read" }, ["search_transactions", "list_bills"])).toEqual({ bills: "read" });
  expect(lacks({ transactions: "read" }, ["search_transactions", "delete_transaction"])).toEqual({ transactions: "change" });
  expect(lacks(EVERYTHING, ["search_transactions", "delete_account"])).toBeNull();
  expect(lacks(EVERYTHING, ["search_transactions", "not_listed"])).toBeNull();
  expect(lacks(EVERYTHING, [])).toBeNull();
});

test.each([[null], ["change"], [["bills"]], [{ bills: "write" }], [{ bills: true }], [{ Bills: "read" }], [{ all: "change" }], [{ __proto__: { bills: "read" } }]])(
  "saved access %j that this version does not know allows nothing", access => {
    expect(lacks(access, ["list_bills"])).toEqual({ bills: "read" });
  });

test("a level that an area does not have allows nothing", () => {
  expect(lacks({ payees: "change", bills: "read" }, ["list_payees"])).toEqual({ payees: "read" });
  expect(lacks({ payees: "change", bills: "read" }, ["list_bills"])).toEqual({});
});

test.each([true, false])("each request reads the app again (sign-in %s)", async requireAuth => {
  const { app, db } = ledger(requireAuth);
  const { token, app: { id } } = addApp(db, { name: "Bill calendar", access: { bills: "read" } });
  const bills = async () => { const { status, body } = await send(app, "GET", "/api/v1/bills", undefined, { authorization: "Bearer " + token }); return [status, body.code]; };
  const set = (values: Partial<typeof apps.$inferInsert>) => db.update(apps).set(values).where(eq(apps.id, id)).run();
  expect(await bills()).toEqual([200, undefined]);
  set({ access: { plan: "change" } });
  expect(await bills()).toEqual([403, "app_access"]);
  set({ access: { bills: "change" } });
  expect(await bills()).toEqual([200, undefined]);
  set({ paused: true });
  expect(await bills()).toEqual([403, "token_paused"]);
  set({ paused: false, expiresAt: Date.now() });
  expect(await bills()).toEqual([401, "unauthorized"]);
  set({ expiresAt: null });
  expect(await bills()).toEqual([200, undefined]);
  // A cookie never carries an app's token.
  expect((await send(app, "GET", "/api/v1/bills", undefined, { cookie: "worthnook_session=" + token })).status).toBe(401);
  db.delete(apps).run();
  expect(await bills()).toEqual([401, "unauthorized"]);
});

test("a change that an app makes has the app's name", async () => {
  const { app, db } = ledger(true);
  const { token } = addApp(db, { name: "Bill calendar", access: { bills: "change" } });
  await call(app, "update_bill", CALLS.update_bill![0]!, token);
  expect(db.select({ actor: changes.actor, operation: changes.operation }).from(changes).orderBy(desc(changes.id)).limit(1).all()).toEqual([{ actor: "Bill calendar", operation: "update_bill" }]);
});

const reader = (response: Response) => {
  const stream = response.body!.getReader();
  return { cancel: () => stream.cancel(), next: async () => { const { done, value } = await stream.read(); return done ? null : new TextDecoder().decode(value); } };
};

test.each([
  ["removed", (db: Db) => { db.delete(apps).run(); }],
  ["paused", (db: Db) => { db.update(apps).set({ paused: true }).run(); }],
  ["expired", (db: Db) => { db.update(apps).set({ expiresAt: Date.now() }).run(); }],
  ["given less access", (db: Db) => { db.update(apps).set({ access: { bills: "read" } }).run(); }],
  ["given more access", (db: Db) => { db.update(apps).set({ access: { bills: "change", plan: "read" } }).run(); }],
])("an open stream ends at the next frame once the app is %s", async (_, change) => {
  for (const requireAuth of [true, false]) {
    for (const frame of ["ledger", "keepalive"]) {
      vi.useFakeTimers({ now: new Date("2026-07-15T12:00:00Z"), toFake: ["Date", "setInterval", "clearInterval"] });
      const { app, db } = ledger(requireAuth);
      const { token } = addApp(db, { name: "App", access: { bills: "change" } });
      const other = addApp(db, { name: "Other", access: { bills: "change" } }).token;
      const stream = reader(await app.request("/api/v1/events", { headers: { authorization: "Bearer " + token } }));
      expect(await stream.next()).toBe("event: ready\ndata: {}\n\n");
      // It says that something changed, not what.
      await call(app, "update_bill", CALLS.update_bill![0]!, other);
      expect(await stream.next()).toBe('event: ledger\ndata: {"operation":null}\n\n');
      vi.advanceTimersByTime(15_000);
      expect(await stream.next()).toBe(": keepalive\n\n");
      change(db);
      if (frame === "keepalive") vi.advanceTimersByTime(15_000);
      else recordCommand(db, tx => { tx.update(accounts).set({ sortOrder: 8 }).run(); });
      expect(await stream.next()).toBeNull();
      vi.useRealTimers();
    }
  }
});

test("each app has its own share of the streams, also on a server without sign-in", async () => {
  const { app, db } = ledger(false);
  const [one, two] = ["One", "Two"].map(name => ({ authorization: "Bearer " + addApp(db, { name, access: { bills: "read" } }).token }));
  const open: Response[] = [];
  const stream = async (headers?: Record<string, string>) => { const response = await app.request("/api/v1/events", { headers }); if (response.ok) open.push(response); return response.status; };
  for (const headers of [one, two, undefined]) {
    for (let i = 0; i < 8; i++) expect(await stream(headers)).toBe(200);
    expect(await stream(headers)).toBe(503);
  }
  await Promise.all(open.map(response => response.body!.cancel()));
});

const rowsOf = (db: Db) => [...tables(db)].map(([name, rows]) => [name, (JSON.parse(rows) as object[]).map(row => JSON.stringify(row)).sort()]);
const writes = open.map(([name]) => name).filter(name => route(name).method !== "GET" && !["preview_plan", "compare_plans"].includes(name));

test("everything an app can save is recorded as its own, and undoing the app puts all of it back", async () => {
  const { app, db } = ledger();
  const undo = async (id: string) => (await send(app, "POST", `/api/v1/tokens/apps/${id}/undo`, undefined, owner)).body;
  const owner = ownerOf(db);
  const start = rowsOf(db);
  for (const name of writes) {
    const { app: { id }, token } = addApp(db, { name, access: EVERYTHING });
    for (const sample of CALLS[name]!.filter(({ status = 200 }) => status < 300)) {
      expect((await call(app, name, sample, token)).status, name).toBeLessThan(300);
      const [made] = db.select().from(changes).orderBy(desc(changes.id)).limit(1).all();
      expect(made, name).toMatchObject({ operation: name, accessId: id, actor: name });
      expect(rowsOf(db), name).not.toEqual(start);
      expect(await undo(id), name).toEqual({ undone: 1, kept: [] });
      expect(rowsOf(db), name).toEqual(start);
    }
  }
  // All of them after each other, by one app. Some no longer fit what is there, and are refused.
  const { app: { id }, token } = addApp(db, { name: "Busy", access: EVERYTHING });
  let saved = 0;
  for (const name of writes) for (const sample of CALLS[name]!) if ((await call(app, name, sample, token)).status < 300) saved += 1;
  expect(saved).toBeGreaterThan(30);
  const recorded = db.select().from(changes).where(eq(changes.accessId, id)).all().length;
  expect(recorded).toBeGreaterThan(30);
  expect(await undo(id)).toEqual({ undone: recorded, kept: [] });
  expect(rowsOf(db)).toEqual(start);
});
