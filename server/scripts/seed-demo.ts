/**
 * Seed a local database with a realistic household ledger. DEV DATA only.
 *
 *   bun run db:seed              # refuses a database that already holds rows
 *   bun run db:seed -- --force   # wipes the domain tables, then seeds
 *   bun run db:seed -- --dev-passwords
 *                                # also sets dev passwords on users dev and dev2;
 *                                # refused unless the database is under data/dev/ or temp
 *
 * Point WORTHNOOK_DB_PATH at a throwaway file. Writes go through `recordCommand`,
 * so an invalid ledger rolls back instead of committing.
 */

import { fileURLToPath } from "node:url";

import { eq } from "drizzle-orm";

import { DEV_LOGIN_LINE, ensureDevUsers, isThrowawayDatabase, type FixtureCredentials } from "../src/auth/dev_passwords.ts";
import { loadOrCreateSessionSecret } from "../src/auth/secret.ts";
import { createWebAuth } from "../src/auth/sessions.ts";
import { loadConfig } from "../src/config.ts";
import { uuidv5, WORTHNOOK_ID_NAMESPACE } from "../src/canonical_ids.ts";
import { getDb, getSqliteConnection } from "../src/db/index.ts";
import { migrateAndLog } from "../src/db/migrate.ts";
import { periodFlows } from "../src/repos/overview.ts";
import * as schema from "../src/db/schema.ts";
import { ensureLedgerCurrency, SETTINGS_ID } from "../src/ledger/currency.ts";
import { recordCommand } from "../src/repos/command.ts";
import { todayInTimezone } from "../src/time.ts";

// mulberry32, stable across runtimes. Math.random would break reproducible seeds.

let rngState = 0x5eed_2026;
function rand(): number {
  rngState = (rngState + 0x6d2b79f5) >>> 0;
  let t = rngState;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const int = (min: number, max: number): number => min + Math.floor(rand() * (max - min + 1));
const pick = <T>(items: readonly T[]): T => items[int(0, items.length - 1)]!;
const chance = (p: number): boolean => rand() < p;

/** Rupees as written on a statement -> integer minor units (paise). */
const rs = (rupees: number): number => Math.round(rupees * 100);

const id = (name: string): string => uuidv5(WORTHNOOK_ID_NAMESPACE, `demo:${name}`);

const ACCOUNT = {
  hdfc: id("acct:hdfc-savings"),
  salary: id("acct:icici-salary"),
  card: id("acct:axis-card"),
  card2: id("acct:hdfc-millennia"),
  cash: id("acct:cash"),
  wallet: id("acct:phonepe-wallet"),
  invest: id("acct:zerodha"),
} as const;
type AccountKey = keyof typeof ACCOUNT;

const GROUP = {
  income: id("group:income"),
  essentials: id("group:essentials"),
  lifestyle: id("group:lifestyle"),
  financial: id("group:financial"),
} as const;

const CATEGORY = {
  salary: id("cat:salary"),
  interest: id("cat:interest"),
  rent: id("cat:rent"),
  groceries: id("cat:groceries"),
  utilities: id("cat:utilities"),
  mobile: id("cat:mobile-internet"),
  transport: id("cat:transport"),
  healthcare: id("cat:healthcare"),
  insurance: id("cat:insurance"),
  dining: id("cat:dining-out"),
  coffee: id("cat:coffee-snacks"),
  shopping: id("cat:shopping"),
  entertainment: id("cat:entertainment"),
  subscriptions: id("cat:subscriptions"),
  fitness: id("cat:fitness"),
  travel: id("cat:travel"),
  investments: id("cat:investments"),
  bankFees: id("cat:bank-fees"),
  help: id("cat:household-help"),
  gifts: id("cat:gifts-festivals"),
} as const;
type CategoryKey = keyof typeof CATEGORY;

interface Draft {
  date: string;
  /** Signed minor units: money leaving an account is negative. */
  amount: number;
  account: AccountKey;
  category?: CategoryKey | null;
  payee?: string | null;
  notes?: string | null;
  origin?: schema.TransactionOrigin;
  originRef?: string | null;
  /** Local wall-clock hour in the household timezone; null means the time is unknown. */
  hour?: number | null;
  /** Defaults to cleared, except a hand-logged card charge from today. */
  cleared?: boolean;
  /** Provider booking reference, such as a PNR. Annotation only. */
  bookingReference?: string | null;
  tags?: string[];
  transferGroup?: string | null;
  transferAccount?: AccountKey | null;
}

const drafts: Draft[] = [];

function add(draft: Draft): number {
  drafts.push({ category: null, payee: null, notes: null, origin: "manual", tags: [], transferGroup: null, transferAccount: null, ...draft });
  return drafts.length - 1;
}

/** Both legs of a transfer, mirrored. `validateProjectedState` rejects a lone leg. */
function addTransfer(date: string, amount: number, from: AccountKey, to: AccountKey, notes: string): void {
  const group = id(`transfer:${from}:${to}:${date}:${drafts.length}`);
  add({ date, amount: -Math.abs(amount), account: from, transferGroup: group, transferAccount: to, notes, origin: "manual" });
  add({ date, amount: Math.abs(amount), account: to, transferGroup: group, transferAccount: from, notes, origin: "manual" });
}

const config = loadConfig();
// ../../ from this file is the repo root.
const DEV_LEDGER_DIR = fileURLToPath(new URL("../../data/dev", import.meta.url));

const force = process.argv.includes("--force");
const credentials: FixtureCredentials = process.argv.includes("--dev-passwords")
  ? { kind: "dev_password", devDir: DEV_LEDGER_DIR }
  : { kind: "passwordless" };
if (credentials.kind === "dev_password" && !isThrowawayDatabase(config.dbPath, DEV_LEDGER_DIR)) {
  console.error(
    `Refusing --dev-passwords: ${config.dbPath} is not under ${DEV_LEDGER_DIR} or the system temp directory.\n` +
      "A known password belongs only on a throwaway ledger. Use bun run user:passwd for a real one.",
  );
  process.exit(1);
}
const db = getDb(config.dbPath);
migrateAndLog(db, getSqliteConnection());
ensureLedgerCurrency(db, config);

const existing = db.select({ id: schema.accounts.id }).from(schema.accounts).limit(1).all();
if (existing.length > 0 && !force) {
  console.error(
    `Refusing to seed: ${config.dbPath} already holds accounts.\n` +
      `Re-run with --force to wipe the domain tables and reseed.`,
  );
  process.exit(1);
}

// Stored rows name the earners by user id, which the database picks, so read them back.
const web = createWebAuth({ db, policy: config.webSession, secret: loadOrCreateSessionSecret(config.dataDir) });
const devUsers = await ensureDevUsers(web, db, credentials);
const [firstUser, secondUser] = devUsers;
const today = todayInTimezone(config.timezone);
const [todayYear, todayMonth, todayDay] = today.split("-").map(Number) as [number, number, number];

const MONTHS_BACK = 18;

function ymd(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}
function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}
/** Earlier of that day and today, so the current month never invents future dates. */
function clampToToday(day: number): number {
  return Math.min(day, todayDay);
}
function daysAgo(n: number): string {
  const d = new Date(Date.UTC(todayYear, todayMonth - 1, todayDay - n));
  return ymd(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}
/** The same calendar day `delta` months later, clamped to that month's length. */
function shiftMonth(date: string, delta: number, day: number): string {
  const [year, month] = date.split("-").map(Number) as [number, number];
  const d = new Date(Date.UTC(year, month - 1 + delta, 1));
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth() + 1;
  return ymd(y, m, Math.min(day, daysInMonth(y, m)));
}

const LOCAL_PARTS = new Intl.DateTimeFormat("en-CA", {
  timeZone: config.timezone, hourCycle: "h23",
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
});
/** Epoch ms of a wall-clock time in the household timezone. */
function localEpoch(date: string, hour: number, minute: number): number {
  const guess = Date.parse(`${date}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00Z`);
  const part = (type: string): number => Number(LOCAL_PARTS.formatToParts(new Date(guess)).find((entry) => entry.type === type)?.value);
  const asLocal = Date.UTC(part("year"), part("month") - 1, part("day"), part("hour"), part("minute"));
  return guess - (asLocal - guess);
}

const months: Array<{ year: number; month: number }> = [];
for (let back = MONTHS_BACK - 1; back >= 0; back--) {
  const d = new Date(Date.UTC(todayYear, todayMonth - 1 - back, 1));
  months.push({ year: d.getUTCFullYear(), month: d.getUTCMonth() + 1 });
}
const firstMonth = months[0]!;

/** April appraisals compound: each April inside the window lifts pay again. */
function appraisals(year: number, month: number): number {
  let count = 0;
  for (let y = firstMonth.year; y <= year; y++) {
    const april = y * 12 + 4;
    if (april > firstMonth.year * 12 + firstMonth.month && april <= year * 12 + month) count++;
  }
  return count;
}

const GROCERY = ["Blinkit", "Zepto", "Swiggy Instamart", "BigBasket", "Namdhari's Fresh", "DMart"] as const;
const DINING = ["Swiggy", "Zomato", "Meghana Foods", "Truffles", "Toit", "Empire Restaurant", "Chianti", "Vidyarthi Bhavan"] as const;
const COFFEE = ["Third Wave Coffee", "Blue Tokai", "Starbucks", "Matteo Coffea", "Rameshwaram Cafe"] as const;
const TRANSPORT = ["Uber", "Ola", "Rapido", "Namma Yatri", "Namma Metro"] as const;
const SHOPPING = ["Amazon", "Flipkart", "Myntra", "Nykaa", "Decathlon", "Croma", "IKEA"] as const;
const ENTERTAINMENT = ["BookMyShow", "PVR Cinemas"] as const;
const HEALTHCARE = ["Apollo Pharmacy", "Practo", "Manipal Hospital", "Tata 1mg"] as const;

/** Typical wall-clock hours for each kind of spend, so the punchcard has a shape. */
const HOURS: Partial<Record<CategoryKey, readonly number[]>> = {
  groceries: [7, 8, 9, 18, 19, 20, 21],
  dining: [12, 13, 13, 14, 19, 20, 20, 21, 21, 22, 23],
  coffee: [8, 9, 10, 10, 11, 16, 17],
  transport: [8, 9, 9, 10, 18, 19, 19, 20, 23],
  shopping: [11, 15, 20, 21, 22, 23, 23],
  entertainment: [18, 19, 21],
  healthcare: [10, 11, 17, 19],
};

/** Cards carry most discretionary spend, split between the two earners. */
function spendAccount(): AccountKey {
  const roll = rand();
  if (roll < 0.32) return "card";
  if (roll < 0.6) return "card2";
  return roll < 0.86 ? "hdfc" : "salary";
}

function spend(date: string, category: CategoryKey, rupees: number, payee: string, extra: Partial<Draft> = {}): void {
  const account = extra.account ?? spendAccount();
  const viaSms = account !== "cash" && account !== "wallet" && chance(0.35);
  add({
    date, amount: -rs(rupees), account, category, payee,
    origin: viaSms ? "sms" : "manual",
    originRef: viaSms ? `sms:${id(`${category}:${date}:${payee}:${drafts.length}`)}` : null,
    hour: account === "cash" ? null : pick(HOURS[category] ?? [12]),
    ...extra,
  });
}

for (const { year, month } of months) {
  const round = (day: number): string => ymd(year, month, clampToToday(day));
  const isCurrentMonth = year === todayYear && month === todayMonth;
  const lastDay = isCurrentMonth ? todayDay : daysInMonth(year, month);
  const randomDate = (): string => ymd(year, month, int(1, lastDay));
  const raise = appraisals(year, month);
  const summer = month >= 3 && month <= 5;

  add({ date: round(1), amount: rs(Math.round(92_000 * 1.09 ** raise)), account: "hdfc", category: "salary", payee: "Meridian Software India", notes: "Salary", origin: "recurrence", hour: 9 });
  add({ date: round(1), amount: rs(Math.round(58_000 * 1.07 ** raise)), account: "salary", category: "salary", payee: "Kadamba Design Studio", notes: "Salary", origin: "recurrence", hour: 10 });
  add({ date: round(28), amount: rs(int(380, 940)), account: "hdfc", category: "interest", payee: "HDFC Bank", notes: "Savings interest", origin: "recurrence", hour: 2 });
  if (month === 3) add({ date: round(25), amount: rs(1_40_000), account: "hdfc", category: "salary", payee: "Meridian Software India", notes: "Annual performance bonus", hour: 11 });

  // The lease renews every June at 5%, the usual Bangalore escalation clause.
  const leaseYears = year - firstMonth.year - (month < 6 ? 1 : 0) + (firstMonth.month < 6 ? 1 : 0);
  add({ date: round(1), amount: -rs(Math.round(32_000 * 1.05 ** Math.max(0, leaseYears))), account: "hdfc", category: "rent", payee: "Suresh Rao (landlord)", notes: "2BHK rent, HSR Layout", origin: "recurrence", hour: 10 });
  add({ date: round(11), amount: -rs(1_450), account: "hdfc", category: "insurance", payee: "HDFC Life", notes: "Term insurance premium", origin: "recurrence", hour: 6 });
  add({ date: round(11), amount: -rs(1_850), account: "hdfc", category: "insurance", payee: "Star Health", notes: "Family health cover", origin: "recurrence", hour: 6 });
  add({ date: round(8), amount: -rs(summer ? int(4_600, 6_900) : int(2_580, 3_900)), account: "hdfc", category: "utilities", payee: "BESCOM", notes: summer ? "Electricity, AC months" : "Electricity", origin: "recurrence", hour: 20 });
  add({ date: round(8), amount: -rs(int(620, 980)), account: "hdfc", category: "utilities", payee: "BWSSB", notes: "Water bill", origin: "recurrence", hour: 20 });
  add({ date: round(12), amount: -rs(1_199), account: "hdfc", category: "mobile", payee: "Airtel Fibernet", notes: "Home broadband", origin: "recurrence", hour: 7 });
  add({ date: round(12), amount: -rs(599), account: "salary", category: "mobile", payee: "Jio", notes: "Mobile plan", origin: "recurrence", hour: 7 });
  add({ date: round(5), amount: -rs(int(1_020, 1_320)), account: "hdfc", category: "groceries", payee: "Country Delight", notes: "Milk subscription", origin: "recurrence", hour: 6 });
  add({ date: round(1), amount: -rs(6_500), account: "cash", category: "help", payee: "Lakshmi (cook)", notes: "Monthly salary", hour: null });
  add({ date: round(1), amount: -rs(3_500), account: "cash", category: "help", payee: "Manjula (housekeeping)", notes: "Monthly salary", hour: null });

  // Spotify's schedule still says Rs 119 after its Rs 139 rise, so the recurring report should flag drift.
  const monthsAgo = (todayYear - year) * 12 + (todayMonth - month);
  add({ date: round(6), amount: -rs(649), account: "card", category: "subscriptions", payee: "Netflix", origin: "recurrence", hour: 4 });
  add({ date: round(7), amount: -rs(monthsAgo <= 2 ? 139 : 119), account: "card2", category: "subscriptions", payee: "Spotify", origin: "recurrence", hour: 4 });
  add({ date: round(9), amount: -rs(299), account: "card", category: "subscriptions", payee: "Amazon Prime", origin: "recurrence", hour: 4 });
  add({ date: round(10), amount: -rs(1_499), account: "card", category: "fitness", payee: "Cult.fit", origin: "recurrence", hour: 4 });
  // JioHotstar stopped charging four months ago, but its schedule was never deleted.
  if (monthsAgo >= 4) add({ date: round(14), amount: -rs(299), account: "card2", category: "subscriptions", payee: "JioHotstar", origin: "recurrence", hour: 4 });

  for (let i = int(6, 9); i > 0; i--) spend(randomDate(), "groceries", int(620, 4_240), pick(GROCERY));
  for (let i = int(6, 10); i > 0; i--) spend(randomDate(), "dining", int(240, 2_180), pick(DINING));
  for (let i = int(4, 8); i > 0; i--) {
    spend(randomDate(), "coffee", int(150, 520), pick(COFFEE), { account: chance(0.5) ? "card" : pick(["cash", "wallet"] as const) });
  }
  for (let i = int(12, 18); i > 0; i--) {
    spend(randomDate(), "transport", int(60, 680), pick(TRANSPORT), { account: chance(0.5) ? "card" : "wallet" });
  }
  if (chance(0.6)) spend(randomDate(), "transport", int(1_800, 3_600), "HP Petrol Pump", { account: "card", notes: "Fuel" });
  for (let i = int(2, 4); i > 0; i--) spend(randomDate(), "shopping", int(480, 7_800), pick(SHOPPING));
  for (let i = int(1, 2); i > 0; i--) spend(randomDate(), "entertainment", int(300, 1_180), pick(ENTERTAINMENT), { account: "card" });
  if (chance(0.5)) spend(randomDate(), "healthcare", int(210, 2_450), pick(HEALTHCARE), { account: chance(0.6) ? "card" : "hdfc" });
  if (chance(0.35)) add({ date: randomDate(), amount: -rs(int(90, 420)), account: "hdfc", category: "bankFees", payee: "HDFC Bank", notes: "Charges and fees", hour: 3 });

  // Refunds stay in their spend category, lower spending, and are never income.
  if (chance(0.35)) {
    const merchant = pick(["Myntra", "Amazon", "Flipkart"] as const);
    add({ date: randomDate(), amount: rs(int(899, 3_499)), account: pick(["card", "card2"] as const), category: "shopping", payee: merchant, notes: "Return refund", hour: 15 });
  }

  if (month === 10 || month === 11) {
    if (month === 10) {
      spend(round(18), "gifts", int(24_000, 32_000), "Tanishq", { account: "card", notes: "Dhanteras gold coin", tags: ["diwali"] });
      spend(round(20), "gifts", int(2_400, 4_200), "Anand Sweets", { notes: "Diwali sweet boxes", tags: ["diwali"] });
      spend(round(21), "gifts", int(6_000, 11_000), "Amazon", { account: "card", notes: "Diwali gifts", tags: ["diwali", "gift"] });
      spend(round(22), "shopping", int(7_000, 14_000), "Fabindia", { account: "card2", notes: "Festive clothes", tags: ["diwali"] });
      spend(round(12), "travel", int(11_000, 16_000), "IndiGo", { account: "card", notes: "BLR-LKO, Diwali at home", tags: ["diwali"], bookingReference: `PNR${int(10_000, 99_999)}` });
    }
    if (month === 11) add({ date: round(3), amount: -rs(int(3_000, 5_000)), account: "cash", category: "gifts", payee: "Diwali bonus, house help", notes: "Festival bonus", hour: null, tags: ["diwali"] });
  }
  if (month === 12) {
    spend(round(22), "travel", int(14_000, 19_000), "MakeMyTrip", { account: "card", notes: "Goa flights, 4 nights", tags: ["trip-goa"], bookingReference: `MMT${int(100_000, 999_999)}` });
    spend(round(26), "travel", int(22_000, 28_000), "Taj Holiday Village", { account: "card", notes: "Goa stay", tags: ["trip-goa"] });
    spend(round(27), "dining", int(2_800, 4_600), "Thalassa", { account: "card", notes: "Goa", tags: ["trip-goa"] });
    spend(round(28), "transport", int(2_000, 3_200), "GoaMiles", { account: "card2", notes: "Goa cabs", tags: ["trip-goa"] });
  }
  if (month === 8) spend(round(14), "insurance", int(11_800, 13_400), "Acko", { account: "hdfc", notes: "Car insurance renewal" });

  // The second earner tops up the fixed-cost account, which would otherwise drain.
  addTransfer(round(2), rs(40_000), "salary", "hdfc", "Household contribution");
  addTransfer(round(5), rs(25_000), "hdfc", "invest", "Index SIP");
  // A prepaid wallet cannot go negative, so the top-up lands before its spend.
  const monthPrefix = ymd(year, month, 1).slice(0, 7);
  const walletSpend = -drafts
    .filter((draft) => draft.account === "wallet" && draft.transferGroup == null && draft.date.startsWith(monthPrefix))
    .reduce((sum, draft) => sum + draft.amount, 0);
  if (walletSpend > 0) addTransfer(round(1), Math.ceil(walletSpend / rs(500)) * rs(500), "hdfc", "wallet", "Wallet top-up");
  addTransfer(round(1), rs(11_000), "hdfc", "cash", "ATM withdrawal");
  if (month === 11) addTransfer(round(2), rs(5_000), "hdfc", "cash", "ATM withdrawal");
}

const tripMonth = months[Math.max(0, months.length - 4)]!;
const tripDay = (d: number): string => ymd(tripMonth.year, tripMonth.month, d);

add({ date: tripDay(19), amount: -rs(9_200), account: "card", category: "travel", payee: "Coorg Homestay", notes: "Coorg, 2 nights", tags: ["trip-coorg"], bookingReference: "CNG-88214", hour: 14 });
add({ date: tripDay(19), amount: -rs(4_480), account: "hdfc", category: "travel", payee: "HP Petrol Pump", notes: "Fuel, BLR-Coorg", tags: ["trip-coorg"], hour: 7 });
add({ date: tripDay(20), amount: -rs(2_760), account: "card", category: "dining", payee: "Coorg Cuisine", notes: "Coorg", tags: ["trip-coorg"], hour: 20 });

add({ date: ymd(todayYear, todayMonth, Math.min(9, todayDay)), amount: -rs(34_990), account: "card", category: "shopping", payee: "Croma", notes: "OnePlus 12R", tags: ["big-ticket"], hour: 18 });

// Cards are paid in full each cycle. The latest Axis payment stays a plain debit, so its detail offers the card payment conversion.

const CARDS: Array<{ card: AccountKey; payFrom: AccountKey; statementDay: number; dueDay: number; payee: string }> = [
  { card: "card", payFrom: "hdfc", statementDay: 18, dueDay: 7, payee: "Axis Credit Card Payment" },
  { card: "card2", payFrom: "salary", statementDay: 3, dueDay: 23, payee: "HDFC Credit Card Payment" },
];

for (const plan of CARDS) {
  const charges = drafts.filter((draft) => draft.account === plan.card && draft.transferGroup == null);
  let closed = shiftMonth(`${firstMonth.year}-${String(firstMonth.month).padStart(2, "0")}-01`, -1, plan.statementDay);
  for (;;) {
    const statement = shiftMonth(closed, 1, plan.statementDay);
    if (statement > today) break;
    const bill = -charges
      .filter((draft) => draft.date > closed && draft.date <= statement)
      .reduce((sum, draft) => sum + draft.amount, 0);
    const due = statement.slice(8) < String(plan.dueDay).padStart(2, "0")
      ? shiftMonth(statement, 0, plan.dueDay)
      : shiftMonth(statement, 1, plan.dueDay);
    const paid = shiftMonth(due, 0, Math.max(1, Number(due.slice(8)) - int(0, 3)));
    closed = statement;
    if (bill <= 0 || paid > today) continue;
    if (plan.card === "card" && paid >= daysAgo(5)) {
      add({ date: paid, amount: -bill, account: plan.payFrom, category: null, payee: plan.payee, notes: "Card bill", cleared: false, hour: 21 });
    } else {
      addTransfer(paid, bill, plan.payFrom, plan.card, "Card bill");
    }
  }
}

// One statement row the matching SMS linked to, and one bank message the server could not read.

add({
  date: daysAgo(26),
  amount: -rs(1_240),
  account: "hdfc",
  category: "dining",
  payee: "Zomato",
  origin: "statement",
  originRef: "stmt:2026-zomato-1240",
});
add({
  date: daysAgo(2),
  amount: -rs(680),
  account: "hdfc",
  category: "dining",
  payee: "Swiggy",
  origin: "sms",
  originRef: "sms:swiggy-680",
  cleared: true,
});

const TAG_NAMES = ["trip-coorg", "trip-goa", "diwali", "big-ticket", "reimbursable", "gift"] as const;

// Owner ids come from the seeded users, read back from the database, never assumed.
const byCard = new Map(CARDS.map((plan) => [plan.card, plan]));
const accountRows: Array<typeof schema.accounts.$inferInsert> = [
  { id: ACCOUNT.hdfc, name: "HDFC Savings", kind: "checking", openingBalanceCents: rs(145_000), onBudget: true, sortOrder: 1, ownerUserId: firstUser.id },
  { id: ACCOUNT.salary, name: "ICICI Salary", kind: "savings", openingBalanceCents: rs(62_000), onBudget: true, sortOrder: 2, ownerUserId: secondUser.id },
  { id: ACCOUNT.card, name: "Axis Credit Card", kind: "credit_card", openingBalanceCents: 0, onBudget: true, sortOrder: 3, ownerUserId: firstUser.id, statementDay: byCard.get("card")?.statementDay, paymentDueDay: byCard.get("card")?.dueDay },
  { id: ACCOUNT.card2, name: "HDFC Millennia", kind: "credit_card", openingBalanceCents: 0, onBudget: true, sortOrder: 4, ownerUserId: secondUser.id, statementDay: byCard.get("card2")?.statementDay, paymentDueDay: byCard.get("card2")?.dueDay },
  { id: ACCOUNT.cash, name: "Cash", kind: "cash", openingBalanceCents: rs(3_500), onBudget: true, sortOrder: 5 },
  { id: ACCOUNT.wallet, name: "PhonePe Wallet", kind: "wallet", openingBalanceCents: rs(2_000), onBudget: true, sortOrder: 6 },
  { id: ACCOUNT.invest, name: "Zerodha Coin", kind: "savings", openingBalanceCents: 0, onBudget: false, sortOrder: 7 },
];

const groupRows: Array<typeof schema.categoryGroups.$inferInsert> = [
  { id: GROUP.income, name: "Income", isIncome: true, sortOrder: 1 },
  { id: GROUP.essentials, name: "Essentials", isIncome: false, sortOrder: 2 },
  { id: GROUP.lifestyle, name: "Lifestyle", isIncome: false, sortOrder: 3 },
  { id: GROUP.financial, name: "Financial", isIncome: false, sortOrder: 4 },
];

const CATEGORY_DEFS: Array<{ key: CategoryKey; name: string; group: string; sort: number }> = [
  { key: "salary", name: "Salary", group: GROUP.income, sort: 1 },
  { key: "interest", name: "Interest", group: GROUP.income, sort: 2 },
  { key: "rent", name: "Rent", group: GROUP.essentials, sort: 1 },
  { key: "groceries", name: "Groceries", group: GROUP.essentials, sort: 2 },
  { key: "utilities", name: "Utilities", group: GROUP.essentials, sort: 3 },
  { key: "mobile", name: "Mobile & Internet", group: GROUP.essentials, sort: 4 },
  { key: "transport", name: "Transport", group: GROUP.essentials, sort: 5 },
  { key: "healthcare", name: "Healthcare", group: GROUP.essentials, sort: 6 },
  { key: "insurance", name: "Insurance", group: GROUP.essentials, sort: 7 },
  { key: "help", name: "Household Help", group: GROUP.essentials, sort: 8 },
  { key: "dining", name: "Dining Out", group: GROUP.lifestyle, sort: 1 },
  { key: "coffee", name: "Coffee & Snacks", group: GROUP.lifestyle, sort: 2 },
  { key: "shopping", name: "Shopping", group: GROUP.lifestyle, sort: 3 },
  { key: "entertainment", name: "Entertainment", group: GROUP.lifestyle, sort: 4 },
  { key: "subscriptions", name: "Subscriptions", group: GROUP.lifestyle, sort: 5 },
  { key: "fitness", name: "Fitness", group: GROUP.lifestyle, sort: 6 },
  { key: "travel", name: "Travel", group: GROUP.lifestyle, sort: 7 },
  { key: "gifts", name: "Gifts & Festivals", group: GROUP.lifestyle, sort: 8 },
  { key: "investments", name: "Investments", group: GROUP.financial, sort: 1 },
  { key: "bankFees", name: "Bank Fees", group: GROUP.financial, sort: 2 },
];

const categoryRows: Array<typeof schema.categories.$inferInsert> = CATEGORY_DEFS.map((def) => ({
  id: CATEGORY[def.key],
  name: def.name,
  groupId: def.group,
  color: null,
  icon: null,
  sortOrder: def.sort,
}));

const payeeNames = new Set<string>();
for (const draft of drafts) if (draft.payee) payeeNames.add(draft.payee);

const transactionRows: Array<typeof schema.transactions.$inferInsert> = [];
const transactionIds: string[] = drafts.map((_, index) => id(`tx:${index}`));

for (const [index, draft] of drafts.entries()) {
  const ageDays = Math.round(
    (Date.UTC(todayYear, todayMonth - 1, todayDay) - Date.parse(`${draft.date}T00:00:00Z`)) / 86_400_000,
  );
  // Only a card charge logged today waits for the bank; a confirmed SMS is already evidence.
  const cleared = draft.cleared ?? !(ageDays === 0 && (draft.account === "card" || draft.account === "card2") && draft.origin !== "sms");

  transactionRows.push({
    id: transactionIds[index]!,
    accountId: ACCOUNT[draft.account],
    categoryId: draft.category ? CATEGORY[draft.category] : null,
    payeeName: draft.payee ?? null,
    amountCents: draft.amount,
    date: draft.date,
    // Cash has no time because it is written later. Other rows get a deterministic minute.
    occurredAt: draft.hour == null ? null : localEpoch(draft.date, draft.hour, (index * 37) % 60),
    notes: draft.notes ?? null,
    cleared,
    reconciled: false,
    origin: draft.origin ?? "manual",
    originRef: draft.originRef ?? null,
    transferAccountId: draft.transferAccount ? ACCOUNT[draft.transferAccount] : null,
    transferGroupId: draft.transferGroup ?? null,
    bookingReference: draft.bookingReference ?? null,
  });
}

const tagRows: Array<typeof schema.tags.$inferInsert> = TAG_NAMES.map((name) => ({
  id: id(`tag:${name}`),
  name,
  color: null,
}));

const tagIdByName = new Map(tagRows.map((row) => [row.name, row.id]));
const transactionTagRows: Array<typeof schema.transactionTags.$inferInsert> = [];
for (const [index, draft] of drafts.entries()) {
  for (const tag of draft.tags ?? []) {
    const tagId = tagIdByName.get(tag as (typeof TAG_NAMES)[number]);
    if (!tagId) continue;
    const transactionId = transactionIds[index]!;
    transactionTagRows.push({ transactionId, tagId });
  }
}

// Each envelope funds its spend plus 10%, so rollover never builds a deficit.
// The SIP moves cash to an off-budget account, so it gets no envelope.

const BUDGET_TARGETS: Array<[CategoryKey, number]> = [
  ["rent", 32_000],
  ["groceries", 17_000],
  ["utilities", 4_500],
  ["mobile", 1_800],
  ["transport", 6_000],
  ["healthcare", 3_000],
  ["insurance", 3_500],
  ["help", 10_000],
  ["dining", 10_000],
  ["coffee", 2_500],
  ["shopping", 12_000],
  ["entertainment", 2_000],
  ["subscriptions", 1_200],
  ["fitness", 1_500],
  ["travel", 8_000],
  ["gifts", 3_000],
  ["bankFees", 500],
];

const VARIABLE_CATEGORIES: ReadonlySet<CategoryKey> = new Set(["groceries", "dining", "coffee", "shopping", "transport", "entertainment", "healthcare", "utilities", "travel"]);
const BUDGET_BUFFER = 1.1;

const spentByCategoryMonth = new Map<string, number>();
for (const draft of drafts) {
  if (draft.category == null || draft.transferGroup != null) continue;
  const key = `${draft.category}:${draft.date.slice(0, 7)}`;
  spentByCategoryMonth.set(key, (spentByCategoryMonth.get(key) ?? 0) - draft.amount);
}
const monthKeys = months.map(({ year, month }) => `${year}-${String(month).padStart(2, "0")}`);
const spentRupees = (category: CategoryKey, key: string): number =>
  Math.max(0, (spentByCategoryMonth.get(`${category}:${key}`) ?? 0) / rs(1));
const roundUpTo500 = (rupees: number): number => Math.ceil(rupees / 500) * 500;

function budgetRupees(category: CategoryKey, key: string, fallback: number): number {
  const average = monthKeys.reduce((sum, monthKey) => sum + spentRupees(category, monthKey), 0) / monthKeys.length;
  if (average === 0) return fallback;
  const basis = VARIABLE_CATEGORIES.has(category) ? average : spentRupees(category, key);
  return Math.max(roundUpTo500(basis * BUDGET_BUFFER), 1_000);
}

const budgetRows: Array<typeof schema.budgets.$inferInsert> = [];
for (const key of monthKeys) {
  for (const [category, fallback] of BUDGET_TARGETS) {
    // Diwali outruns the usual festival envelope this month, so Plan shows one overspent category.
    const rupees = category === "gifts" && key === monthKeys.at(-1) ? fallback : budgetRupees(category, key, fallback);
    const categoryId = CATEGORY[category];
    budgetRows.push({ categoryId, month: key, assignedCents: rs(rupees) });
  }
}

const targetRows: Array<typeof schema.categoryTargets.$inferInsert> = [
  { categoryId: CATEGORY.rent, kind: "monthly", behavior: "set_aside", amountCents: rs(35_280), dueDay: 1 },
  { categoryId: CATEGORY.groceries, kind: "monthly", behavior: "refill", amountCents: rs(17_000), dueDay: null },
];

const nextMonth = new Date(Date.UTC(todayYear, todayMonth, 1));
const nextMonthYmd = (day: number): string =>
  ymd(nextMonth.getUTCFullYear(), nextMonth.getUTCMonth() + 1, day);

/** The most recent booked amount for a payee, so a schedule matches today's pay and rent. */
function latestAmount(payee: string, notes?: string): number {
  const rows = drafts.filter((draft) => draft.payee === payee && (notes === undefined || draft.notes === notes));
  return rows.reduce((latest, draft) => (draft.date >= latest.date ? draft : latest)).amount;
}

// Signed like transactions: negative is money out.
const recurrenceDefs: Array<{
  key: string;
  account: AccountKey;
  category?: CategoryKey | null;
  payee?: string | null;
  amount: number;
  cadence: string;
  day: number;
  notes?: string;
}> = [
  { key: "rent", account: "hdfc", category: "rent", payee: "Suresh Rao (landlord)", amount: latestAmount("Suresh Rao (landlord)"), cadence: "monthly", day: 1, notes: "2BHK rent, HSR Layout" },
  { key: "salary-a", account: "hdfc", category: "salary", payee: "Meridian Software India", amount: latestAmount("Meridian Software India", "Salary"), cadence: "monthly", day: 1 },
  { key: "salary-b", account: "salary", category: "salary", payee: "Kadamba Design Studio", amount: latestAmount("Kadamba Design Studio"), cadence: "monthly", day: 1 },
  { key: "sip", account: "hdfc", category: null, payee: null, amount: -rs(25_000), cadence: "monthly", day: 5, notes: "Index SIP" },
  { key: "broadband", account: "hdfc", category: "mobile", payee: "Airtel Fibernet", amount: -rs(1_199), cadence: "monthly", day: 12 },
  { key: "term-insurance", account: "hdfc", category: "insurance", payee: "HDFC Life", amount: -rs(1_450), cadence: "monthly", day: 11 },
  { key: "netflix", account: "card", category: "subscriptions", payee: "Netflix", amount: -rs(649), cadence: "monthly", day: 6 },
  { key: "spotify", account: "card2", category: "subscriptions", payee: "Spotify", amount: -rs(119), cadence: "monthly", day: 7 },
  { key: "hotstar", account: "card2", category: "subscriptions", payee: "JioHotstar", amount: -rs(299), cadence: "monthly", day: 14 },
  { key: "cultfit", account: "card", category: "fitness", payee: "Cult.fit", amount: -rs(1_499), cadence: "monthly", day: 10 },
  { key: "bescom", account: "hdfc", category: "utilities", payee: "BESCOM", amount: -rs(3_400), cadence: "monthly", day: 8 },
];

const recurrenceRows: Array<typeof schema.recurrences.$inferInsert> = recurrenceDefs.map((def) => {
  const nextDate = nextMonthYmd(def.day);
  return {
    id: id(`recurrence:${def.key}`),
    accountId: ACCOUNT[def.account],
    categoryId: def.category ? CATEGORY[def.category] : null,
    payeeName: def.payee ?? null,
    amountCents: def.amount,
    notes: def.notes ?? null,
    cadence: def.cadence,
    interval: 1,
    nextDate,
    anchorDay: def.day,
  } satisfies typeof schema.recurrences.$inferInsert;
});

const ruleDefs: Array<{ key: string; name: string; conditions: unknown[]; actions: unknown[] }> = [
  {
    key: "grocery",
    name: "Quick-commerce → Groceries",
    conditions: [{ field: "payee", op: "oneOf", value: ["Blinkit", "Zepto", "Swiggy Instamart", "BigBasket", "Namdhari's Fresh"] }],
    actions: [{ type: "set_category", value: CATEGORY.groceries }],
  },
  {
    key: "food-delivery",
    name: "Food delivery → Dining Out",
    conditions: [{ field: "payee", op: "oneOf", value: ["Swiggy", "Zomato"] }],
    actions: [{ type: "set_category", value: CATEGORY.dining }],
  },
  {
    key: "streaming",
    name: "Streaming → Subscriptions",
    conditions: [{ field: "payee", op: "oneOf", value: ["Netflix", "Spotify", "Amazon Prime"] }],
    actions: [{ type: "set_category", value: CATEGORY.subscriptions }],
  },
  {
    key: "cabs",
    name: "Cabs → Transport",
    conditions: [{ field: "payee", op: "oneOf", value: ["Uber", "Ola", "Rapido", "Namma Yatri"] }],
    actions: [{ type: "set_category", value: CATEGORY.transport }],
  },
];

const ruleRows: Array<typeof schema.rules.$inferInsert> = ruleDefs.map((def, index) => ({
  id: id(`rule:${def.key}`),
  name: def.name,
  enabled: true,
  stage: "main",
  priority: 100 + index,
  triggerType: "learned",
  triggerPayload: JSON.stringify({ match: "all", conditions: def.conditions }),
  actionPayload: JSON.stringify({ actions: def.actions }),
}));

const swiggyIndex = drafts.findIndex((draft) => draft.originRef === "sms:swiggy-680");
const capturedAt = Date.parse(`${daysAgo(2)}T13:05:00Z`);
// The Swiggy alert booked its row; the wallet alert named no account, so it waits for a person.
const captureRows: Array<typeof schema.smsCaptures.$inferInsert> = [
  { id: id("capture:swiggy"), sender: "VM-HDFCBK", body: "Rs.680.00 debited from a/c **4521 to SWIGGY on " + daysAgo(2) + ". Not you? Call 18002586161",
    receivedAt: capturedAt, capturedBy: firstUser.id, sourceRef: "sms:seed-swiggy", status: "confirmed",
    transactionId: transactionIds[swiggyIndex]!, createdAt: capturedAt, updatedAt: capturedAt },
  { id: id("capture:wallet"), sender: "VK-PAYTMB", body: "Paid Rs.240 to Chai Point from Paytm Wallet. Txn ID 88231904512",
    receivedAt: capturedAt + 3_600_000, capturedBy: secondUser.id, sourceRef: "sms:seed-wallet", status: "unreadable",
    parseError: "No matching account", createdAt: capturedAt + 3_600_000, updatedAt: capturedAt + 3_600_000 },
];

recordCommand(db, (tx) => {
  if (force) {
    // Children first, though the schema declares no foreign keys.
    tx.delete(schema.transactionTags).run();
    tx.delete(schema.smsCaptures).run();
    tx.delete(schema.transactions).run();
    tx.delete(schema.budgets).run();
    tx.delete(schema.categoryTargets).run();
    tx.delete(schema.recurrences).run();
    tx.delete(schema.rules).run();
    tx.delete(schema.tags).run();
    tx.delete(schema.categories).run();
    tx.delete(schema.categoryGroups).run();
    tx.delete(schema.accounts).run();
  }

  tx.insert(schema.accounts).values(accountRows).run();
  tx.insert(schema.categoryGroups).values(groupRows).run();
  tx.insert(schema.categories).values(categoryRows).run();
  tx.insert(schema.transactions).values(transactionRows).run();
  tx.insert(schema.tags).values(tagRows).run();
  if (transactionTagRows.length > 0) tx.insert(schema.transactionTags).values(transactionTagRows).run();
  tx.insert(schema.budgets).values(budgetRows).run();
  tx.insert(schema.categoryTargets).values(targetRows).run();
  tx.insert(schema.recurrences).values(recurrenceRows).run();
  tx.insert(schema.rules).values(ruleRows).run();
  tx.insert(schema.smsCaptures).values(captureRows).run();
  tx.update(schema.settings).set({ salaryDay: 1 }).where(eq(schema.settings.id, SETTINGS_ID)).run();
});

// Same periodFlows Overview reads, so these figures match the app.
const currentMonthPrefix = `${todayYear}-${String(todayMonth).padStart(2, "0")}`;
const { flows } = periodFlows(db, `${currentMonthPrefix}-01`, today);

const money = (minorUnits: number): string =>
  new Intl.NumberFormat("en-IN", { style: "currency", currency: config.defaultCurrency, maximumFractionDigits: 0 }).format(minorUnits / 100);

console.log(`\nSeeded ${config.dbPath}`);
console.log(`  users          ${devUsers.map((user) => `${user.name} (${user.username})`).join(", ")}`);
console.log(`  window         ${months[0]!.year}-${String(months[0]!.month).padStart(2, "0")} .. ${today}`);
console.log(`  accounts       ${accountRows.length}`);
console.log(`  categories     ${categoryRows.length} in ${groupRows.length} groups`);
console.log(`  payees         ${payeeNames.size}`);
console.log(`  transactions   ${transactionRows.length}`);
console.log(`  budgets        ${budgetRows.length}`);
console.log(`  recurrences    ${recurrenceRows.length}`);
console.log(`  rules          ${ruleRows.length}`);
if (credentials.kind === "dev_password") console.log(`  login          ${DEV_LOGIN_LINE}`);
console.log(`\n  ${currentMonthPrefix} income ${money(flows.incomeCents)}  spending ${money(flows.spendingCents)}  refunds ${money(flows.refundsCents)}`);
console.log(`\nStart the preview:\n  just dev\n`);
