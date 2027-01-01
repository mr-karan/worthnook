// Sample data for a demo server or a throwaway database, never a real ledger.
// `--force` wipes the ledger tables first; `--dev-passwords` sets a known owner login.

import { tmpdir } from "node:os";
import { resolve, sep } from "node:path";

import { createUser, hashPassword, signup } from "../src/auth/owner.ts";
import { stableId } from "../src/canonical_ids.ts";
import { loadConfig } from "../src/config.ts";
import { getDb, getSqliteConnection } from "../src/db/index.ts";
import { validateProjectedState } from "../src/db/integrity.ts";
import { migrateAndLog } from "../src/db/migrate.ts";
import * as schema from "../src/db/schema.ts";
import { ensureLedgerSettings, householdToday, salaryDay } from "../src/ledger/settings.ts";
import { monthContaining, monthWindow } from "../src/month.ts";
import { computeBudgetPlan, saveCardEnvelope } from "../src/repos/budget.ts";
import { periodFlows } from "../src/repos/overview.ts";
import { anchorFor, stepDue } from "../src/bills/schedule.ts";
import { addDays, addMonths } from "../src/time.ts";
import { learnPayeeCategory } from "../src/transactions/payee_memory.ts";
import { DEV_PASSWORD, DEV_USERNAME } from "./dev-login.ts";

const args = process.argv.slice(2);
const force = args.includes("--force");
const devPasswords = args.includes("--dev-passwords");
const monthsArg = args[args.indexOf("--months") + 1];
const MONTHS = args.includes("--months") ? Number(monthsArg) : 12;
if (!Number.isInteger(MONTHS) || MONTHS < 1 || MONTHS > 60) throw new Error("--months takes 1 to 60");

// mulberry32, stable across runtimes, so every seed is the same ledger.
let rngState = 0x5eed_2026;
function rand(): number {
  rngState = (rngState + 0x6d2b79f5) >>> 0;
  let t = rngState;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const int = (min: number, max: number) => min + Math.floor(rand() * (max - min + 1));
const pick = <T>(items: readonly T[]): T => items[int(0, items.length - 1)]!;
const chance = (p: number) => rand() < p;
/** Rupees -> paise. */
const rs = (rupees: number) => Math.round(rupees * 100);
const id = (name: string) => stableId(`demo:${name}`);

const ACCOUNT = {
  savings: id("acct:hdfc-savings"),
  millennia: id("acct:hdfc-millennia"),
  coral: id("acct:icici-coral"),
  cash: id("acct:cash"),
} as const;

const GROUP = {
  income: id("group:income"),
  bills: id("group:bills"),
  everyday: id("group:everyday"),
  lifestyle: id("group:lifestyle"),
  investing: id("group:investing"),
  goals: id("group:goals"),
} as const;

type CategorySeed = { key: string; group: keyof typeof GROUP; name: string; assign?: number };
const CATEGORY_SEEDS: CategorySeed[] = [
  { key: "salary", group: "income", name: "Salary" },
  { key: "interest", group: "income", name: "Interest" },
  { key: "rent", group: "bills", name: "Rent", assign: 32_000 },
  { key: "electricity", group: "bills", name: "Electricity", assign: 2_200 },
  { key: "internet", group: "bills", name: "Internet & phone", assign: 1_600 },
  { key: "subscriptions", group: "bills", name: "Subscriptions", assign: 1_300 },
  { key: "insurance", group: "bills", name: "Insurance", assign: 14_000 },
  { key: "groceries", group: "everyday", name: "Groceries", assign: 9_000 },
  { key: "dining", group: "everyday", name: "Eating out", assign: 5_832 },
  { key: "transport", group: "everyday", name: "Transport", assign: 3_500 },
  { key: "fuel", group: "everyday", name: "Fuel", assign: 3_000 },
  { key: "shopping", group: "lifestyle", name: "Shopping", assign: 5_000 },
  { key: "entertainment", group: "lifestyle", name: "Entertainment", assign: 2_000 },
  { key: "health", group: "lifestyle", name: "Health", assign: 1_500 },
  { key: "fitness", group: "lifestyle", name: "Fitness", assign: 1_499 },
  { key: "sip", group: "investing", name: "Index fund SIP", assign: 25_000 },
  { key: "emergency", group: "goals", name: "Emergency fund" },
  { key: "vacation", group: "goals", name: "Vacation", assign: 7_000 },
];
const CATEGORY = Object.fromEntries(CATEGORY_SEEDS.map((c) => [c.key, id(`cat:${c.key}`)])) as Record<string, string>;
const cat = (key: string) => CATEGORY[key]!;

function isThrowawayDatabase(path: string): boolean {
  const full = resolve(path);
  return full.includes(`${sep}data${sep}dev${sep}`) || full.startsWith(resolve(tmpdir()));
}

const config = loadConfig();
// This script ships in the image, beside people's real ledgers. Check before opening the file.
if (!config.demo && !isThrowawayDatabase(config.dbPath)) {
  throw new Error("Sample data goes only into a demo server or a database under data/dev/ or the temp directory. Nothing was changed.");
}
const db = getDb(config.dbPath);
migrateAndLog(db, getSqliteConnection());
ensureLedgerSettings(db, config);

const LEDGER_TABLES = [
  schema.transactions, schema.recurrences, schema.budgets, schema.categoryTargets, schema.payeeCategories,
  schema.categories, schema.categoryGroups, schema.accounts,
];
const demoLogin = config.demo
  ? { username: config.demo.username, password: config.demo.password }
  : devPasswords
    ? { username: DEV_USERNAME, password: DEV_PASSWORD }
    : null;

const existing = db.select({ id: schema.accounts.id }).from(schema.accounts).limit(1).get();
if (existing && !force) throw new Error("The ledger already has accounts. Pass --force to wipe it first.");

const today = householdToday(db);
const startDay = salaryDay(db);
const currentMonth = monthContaining(today, startDay);
const firstMonth = addMonths(currentMonth, -(MONTHS - 1));
const months = Array.from({ length: MONTHS }, (_, i) => addMonths(firstMonth, i));
const ledgerStart = monthWindow(firstMonth, startDay).startDate;

/** Shops people walk into, so the phone app's map has something on it. Deliveries and rides have no place. */
const PLACES: Record<string, schema.Transaction["location"]> = {
  "Third Wave Coffee": { lat: 12.97194, lng: 77.64115, name: "Indiranagar" },
  "Nature's Basket": { lat: 12.97841, lng: 77.64003, name: "Indiranagar" },
  "Truffles": { lat: 12.93361, lng: 77.61453, name: "Koramangala" },
  "PVR INOX": { lat: 12.93462, lng: 77.61121, name: "Koramangala" },
  "Meghana Foods": { lat: 12.97272, lng: 77.60962, name: "Residency Road" },
  "DMart": { lat: 12.91164, lng: 77.63885, name: "HSR Layout" },
  "Apollo Pharmacy": { lat: 12.92993, lng: 77.58262, name: "Jayanagar" },
  "Indian Oil": { lat: 12.96102, lng: 77.63868, name: "Domlur" },
  "Decathlon": { lat: 12.92598, lng: 77.67604, name: "Bellandur" },
  "IKEA": { lat: 13.04791, lng: 77.50012, name: "Nagasandra" },
};

let createdAt = Date.parse(`${ledgerStart}T00:00:00Z`);
const rows: (typeof schema.transactions.$inferInsert)[] = [];

function spend(accountId: string, date: string, payeeName: string, categoryKey: string, rupees: number, notes: string | null = null): void {
  if (date > today) return;
  createdAt += 1000;
  rows.push({
    id: id(`tx:${rows.length}`), accountId, categoryId: cat(categoryKey), payeeName, amountCents: -rs(rupees),
    date, notes, location: PLACES[payeeName] ?? null, cleared: date < addDays(today, -2), origin: "manual", createdAt, updatedAt: createdAt,
  });
}

function income(date: string, payeeName: string, categoryKey: string, rupees: number): void {
  if (date > today) return;
  createdAt += 1000;
  rows.push({
    id: id(`tx:${rows.length}`), accountId: ACCOUNT.savings, categoryId: cat(categoryKey), payeeName, amountCents: rs(rupees),
    date, cleared: true, origin: "manual", createdAt, updatedAt: createdAt,
  });
}

function transfer(from: string, to: string, date: string, rupees: number, notes: string): void {
  if (date > today) return;
  createdAt += 1000;
  const group = id(`transfer:${rows.length}`);
  for (const [accountId, other, sign] of [[from, to, -1], [to, from, 1]] as const) {
    rows.push({
      id: id(`tx:${rows.length}`), accountId, categoryId: null, payeeName: null, amountCents: sign * rs(rupees), date,
      notes, cleared: true, origin: sign < 0 ? "manual" : "transfer", transferAccountId: other, transferGroupId: group,
      createdAt, updatedAt: createdAt,
    });
  }
}

/** The dth day of a household month, clamped to its last day. */
const day = (month: string, d: number) => {
  const { startDate, endDate } = monthWindow(month, startDay);
  const date = addDays(startDate, d - 1);
  return date <= endDate ? date : endDate;
};

const GROCERS = ["Blinkit", "Zepto", "BigBasket", "DMart", "Nature's Basket"];
const DINING = ["Swiggy", "Zomato", "Third Wave Coffee", "Truffles", "Meghana Foods"];
const RIDES = ["Uber", "Ola", "Rapido", "Namma Metro"];
const SHOPS = ["Amazon", "Flipkart", "Myntra", "Decathlon", "IKEA"];

const salary = 1_15_000;
for (const [index, month] of months.entries()) {
  income(day(month, 1), "Infosys payroll", "salary", salary);
  if (index % 3 === 2) income(day(month, 28), "HDFC Bank interest", "interest", int(1_100, 1_600));
  for (let n = 0; n < 6; n++) spend(pick([ACCOUNT.millennia, ACCOUNT.coral]), day(month, int(1, 27)), pick(GROCERS), "groceries", int(350, 2_400));
  for (let n = 0; n < 7; n++) spend(pick([ACCOUNT.millennia, ACCOUNT.coral, ACCOUNT.cash]), day(month, int(1, 27)), pick(DINING), "dining", int(180, 1_600));
  for (let n = 0; n < 8; n++) spend(chance(0.3) ? ACCOUNT.cash : ACCOUNT.coral, day(month, int(1, 27)), pick(RIDES), "transport", int(60, 450));
  spend(ACCOUNT.millennia, day(month, int(10, 20)), "Indian Oil", "fuel", int(2_000, 3_200));
  for (let n = 0; n < int(1, 3); n++) spend(ACCOUNT.millennia, day(month, int(1, 27)), pick(SHOPS), "shopping", int(500, 4_500));
  if (chance(0.6)) spend(ACCOUNT.coral, day(month, int(1, 27)), pick(["PVR INOX", "BookMyShow", "Steam"]), "entertainment", int(400, 1_800));
  if (chance(0.5)) spend(ACCOUNT.savings, day(month, int(1, 27)), pick(["Apollo Pharmacy", "1mg", "Practo"]), "health", int(250, 2_000));
}

// Bills sit relative to today, so any run shows Paid this month, Due soon and Upcoming.
type BillSeed = {
  key: string; name: string; payeeName: string; accountId: string; category: string; rupees: number;
  cadence: schema.RecurrenceCadence; due: string; paid: boolean; history?: number; remindDaysBefore?: number;
  autopay?: boolean; amount?: () => number; notes?: string;
};
const { startDate: windowStart, endDate: windowEnd } = monthWindow(currentMonth, startDay);
const dueSoon = addDays(today, 2) > windowEnd ? windowEnd : addDays(today, 2);
const notBefore = (date: string, floor: string) => (date < floor ? floor : date);
const BILLS: BillSeed[] = [
  { key: "sip", name: "Index fund SIP", payeeName: "UTI Nifty 50 Index Fund", accountId: ACCOUNT.savings, category: "sip",
    rupees: 25_000, cadence: "monthly", due: windowStart, paid: true, autopay: true },
  { key: "rent", name: "Rent", payeeName: "Landlord", accountId: ACCOUNT.savings, category: "rent", rupees: 32_000, cadence: "monthly",
    due: notBefore(addDays(today, -3), windowStart), paid: true, remindDaysBefore: 3, notes: "Monthly rent" },
  { key: "icloud", name: "Apple iCloud+", payeeName: "Apple iCloud+", accountId: ACCOUNT.coral, category: "subscriptions", rupees: 219,
    cadence: "monthly", due: notBefore(addDays(today, -1), windowStart), paid: true, autopay: true },
  { key: "act", name: "ACT Fibernet", payeeName: "ACT Fibernet", accountId: ACCOUNT.millennia, category: "internet", rupees: 1_179,
    cadence: "monthly", due: dueSoon, paid: false },
  { key: "bescom", name: "Bescom", payeeName: "BESCOM", accountId: ACCOUNT.savings, category: "electricity", rupees: 2_000,
    cadence: "monthly", due: addDays(today, 5), paid: false, amount: () => int(1_400, 2_600) },
  { key: "netflix", name: "Netflix", payeeName: "Netflix", accountId: ACCOUNT.millennia, category: "subscriptions", rupees: 649,
    cadence: "monthly", due: addDays(today, 12), paid: false, autopay: true },
  { key: "cult", name: "Cult.fit", payeeName: "Cult.fit", accountId: ACCOUNT.coral, category: "fitness", rupees: 1_499,
    cadence: "monthly", due: addDays(today, 19), paid: false, history: 4 },
  { key: "insurance", name: "Health insurance", payeeName: "HDFC Ergo", accountId: ACCOUNT.savings, category: "insurance", rupees: 24_000,
    cadence: "yearly", due: addDays(today, 40), paid: false, remindDaysBefore: 7, notes: "Family floater renewal" },
];

const recurrenceRows: (typeof schema.recurrences.$inferInsert)[] = BILLS.map((bill) => {
  const schedule = { cadence: bill.cadence, anchorDay: anchorFor(bill.cadence, bill.due, undefined) };
  const billId = id(`bill:${bill.key}`);
  // Earlier payments were marked paid, so they carry the bill's id.
  for (let back = bill.paid ? 0 : 1; back <= (bill.history ?? MONTHS); back++) {
    const date = stepDue(schedule, bill.due, -back);
    if (date < ledgerStart || date > today) continue;
    createdAt += 1000;
    rows.push({
      id: id(`tx:${rows.length}`), accountId: bill.accountId, categoryId: cat(bill.category), payeeName: bill.payeeName,
      amountCents: -rs(bill.amount?.() ?? bill.rupees), date, notes: bill.notes ?? null, cleared: true, origin: "recurrence",
      recurrenceId: billId, createdAt, updatedAt: createdAt,
    });
  }
  return {
    id: billId, name: bill.name, payeeName: bill.payeeName, accountId: bill.accountId, categoryId: cat(bill.category),
    amountCents: -rs(bill.rupees), cadence: bill.cadence, nextDueDate: bill.paid ? stepDue(schedule, bill.due) : bill.due,
    anchorDay: schedule.anchorDay, autopay: bill.autopay ?? false, remindDaysBefore: bill.remindDaysBefore ?? 2, notes: bill.notes ?? null,
  };
});

// Close past months at actual cost. Pay off last month's purchases and replenish cash
// so changing the seed date never turns a credit card into a savings account.
const budgetRows: (typeof schema.budgets.$inferInsert)[] = [];
const spending = new Map<string, number>();
for (const row of rows) {
  if (row.amountCents >= 0) continue;
  const month = monthContaining(row.date, startDay);
  for (const key of [row.categoryId, row.accountId]) {
    const bucket = month + key;
    spending.set(bucket, (spending.get(bucket) ?? 0) - row.amountCents);
  }
}
for (const [index, month] of months.entries()) {
  const previous = months[index - 1];
  if (previous) {
    for (const account of [ACCOUNT.millennia, ACCOUNT.coral, ACCOUNT.cash]) {
      const amount = spending.get(previous + account);
      if (amount) transfer(ACCOUNT.savings, account, day(month, 1), amount / 100, account === ACCOUNT.cash ? "ATM withdrawal" : "Card payment");
    }
  }
  for (const c of CATEGORY_SEEDS) {
    if (!c.assign) continue;
    const spent = spending.get(month + cat(c.key)) ?? 0;
    let assignedCents = spent;
    if (month === currentMonth) {
      assignedCents = c.key === "dining" ? spent + rs(c.assign) : Math.max(spent, rs(c.assign));
    }
    if (c.key === "vacation") {
      // Spread ₹53,000 over the history, then add this month's ₹7,000.
      const prior = Math.max(1, MONTHS - 1);
      const contribution = Math.floor(53_000 / prior);
      assignedCents = rs(month === currentMonth ? c.assign : contribution);
      if (!index) assignedCents += rs(53_000 - contribution * (MONTHS - 1));
    }
    if (assignedCents) budgetRows.push({ categoryId: cat(c.key), month, assignedCents });
  }
}

db.transaction((tx) => {
  for (const table of LEDGER_TABLES) tx.delete(table).run();
  if (force) tx.delete(schema.sessions).run();
  tx.insert(schema.accounts).values([
    { id: ACCOUNT.savings, name: "HDFC Savings", kind: "savings", last4: "4821", openingBalanceCents: rs(80_000), sortOrder: 0, createdAt: Date.parse(`${ledgerStart}T00:00:00Z`) },
    { id: ACCOUNT.millennia, name: "HDFC Millennia", kind: "credit_card", last4: "7730", openingBalanceCents: -rs(2_500), statementDay: 5, paymentDueDay: Number(dueSoon.slice(8)), sortOrder: 1 },
    { id: ACCOUNT.coral, name: "ICICI Coral", kind: "credit_card", last4: "3391", openingBalanceCents: 0, statementDay: 28, paymentDueDay: 15, sortOrder: 2 },
    { id: ACCOUNT.cash, name: "Cash", kind: "cash", openingBalanceCents: rs(8_000), sortOrder: 3 },
  ]).run();
  for (const account of tx.select().from(schema.accounts).all()) {
    if (account.kind === "credit_card") saveCardEnvelope(tx, account);
  }
  tx.insert(schema.categoryGroups).values([
    { id: GROUP.income, name: "Income", isIncome: true, sortOrder: 0 },
    { id: GROUP.bills, name: "Bills", sortOrder: 1 },
    { id: GROUP.everyday, name: "Everyday", sortOrder: 2 },
    { id: GROUP.lifestyle, name: "Lifestyle", sortOrder: 3 },
    { id: GROUP.investing, name: "Investing", isInvesting: true, sortOrder: 4 },
    { id: GROUP.goals, name: "Goals", sortOrder: 5 },
  ]).run();
  tx.insert(schema.categories).values(CATEGORY_SEEDS.map((c, sortOrder) => ({
    id: cat(c.key), groupId: GROUP[c.group], name: c.name, sortOrder,
  }))).run();
  tx.insert(schema.categoryTargets).values([
    { categoryId: cat("rent"), kind: "monthly", behavior: "set_aside", amountCents: rs(32_000), dueDay: 3 },
    { categoryId: cat("groceries"), kind: "monthly", behavior: "refill", amountCents: rs(9_000) },
    { categoryId: cat("insurance"), kind: "monthly", behavior: "refill", amountCents: rs(24_000) },
    { categoryId: cat("emergency"), kind: "by_date", amountCents: rs(4_00_000), dueDate: day(addMonths(currentMonth, 18), 1) },
    { categoryId: cat("vacation"), kind: "by_date", behavior: "spend", amountCents: rs(1_02_000), dueDate: day(addMonths(currentMonth, 6), 15), repeatMonths: 12 },
  ]).run();
  tx.insert(schema.budgets).values(budgetRows).run();
  tx.insert(schema.recurrences).values(recurrenceRows).run();
  tx.insert(schema.recurrences).values({
    id: id("income:salary"), name: "Salary", payeeName: "Infosys payroll", accountId: ACCOUNT.savings,
    categoryId: cat("salary"), amountCents: rs(salary), cadence: "monthly", anchorDay: startDay,
    nextDueDate: day(addMonths(currentMonth, 1), 1),
  }).run();
  for (let start = 0; start < rows.length; start += 500) tx.insert(schema.transactions).values(rows.slice(start, start + 500)).run();
  for (const row of rows) if (row.categoryId) learnPayeeCategory(tx, row.payeeName, row.categoryId);
  const savings = computeBudgetPlan(db, currentMonth, today).readyToAssign - rs(12_500);
  const monthly = Math.floor(savings / rs(1_000) / MONTHS) * rs(1_000);
  tx.insert(schema.budgets).values(months.map((month, i) => ({
    categoryId: cat("emergency"), month, assignedCents: monthly + (i === 0 ? savings - monthly * MONTHS : 0),
  }))).run();
  validateProjectedState(tx);
});

if (demoLogin && db.select().from(schema.users).get() === undefined) {
  const input = signup.parse({ ...demoLogin, name: "Dev Rao" });
  const hash = await hashPassword(input.password);
  db.transaction(tx => {
    if (tx.select().from(schema.users).get()) return;
    createUser(tx, input, hash, "owner");
    tx.insert(schema.users).values({
      id: id("member"), name: "Mira Rao", username: input.username === "mira" ? "mira.rao" : "mira", role: "member",
    }).run();
  }, { behavior: "immediate" });
}

const { flows } = periodFlows(db, monthWindow(currentMonth, startDay).startDate, today);
const money = (paise: number) => new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 }).format(paise / 100);
console.log(`Seeded ${config.dbPath}`);
console.log(`  window        ${ledgerStart} .. ${today} (${MONTHS} months)`);
console.log(`  transactions  ${rows.length}, budgets ${budgetRows.length + MONTHS}, scheduled items ${recurrenceRows.length + 1}`);
console.log(`  ${currentMonth}       income ${money(flows.incomeCents)}  spending ${money(flows.spendingCents)}  refunds ${money(flows.refundsCents)}`);
