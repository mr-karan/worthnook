import type { AccountKind } from "../db/schema.ts";

/** A made-up year in the columns of YNAB's register export: four accounts, 36 transfers, split entries, pay, interest and refunds. */
export function ynabYear({ adjustment = false } = {}) {
  const rows: [account: string, date: string, payee: string, group: string, category: string, memo: string, cents: number][] = [];
  const add = (account: string, date: string, payee: string, place: string, cents: number, memo = "") => {
    const [group = "", category = ""] = place ? place.split(": ") : [];
    rows.push([account, date, payee, group, category, memo, cents]);
  };
  const move = (from: string, to: string, date: string, cents: number, memo = "") => {
    add(from, date, "Transfer : " + to, "", -cents, memo);
    add(to, date, "Transfer : " + from, "", cents);
  };
  const ready = "Inflow: Ready to Assign";
  add("Checking", "2025-01-01", "Starting Balance", ready, 300000);
  add("Savings", "2025-01-01", "Starting Balance", ready, 1000000);
  add("Visa", "2025-01-01", "Starting Balance", "", -80000);
  for (let month = 1; month <= 12; month++) {
    const on = (day: string) => `2025-${String(month).padStart(2, "0")}-${day}`;
    add("Checking", on("01"), "Employer", ready, 500000);
    add("Checking", on("02"), "Landlord", "Housing: Rent", -150000);
    move("Checking", "Savings", on("03"), 50000);
    for (const day of ["05", "11", "17", "22"]) add("Visa", on(day), "Grocer", "Food: Groceries", -8000 - month * 100 - Number(day));
    add("Visa", on("09"), "Corner Store", "Food: Groceries", -2150, "Split (1/2) ");
    add("Visa", on("09"), "Corner Store", "Housing: Household", -1499, "Split (2/2) soap");
    add("Visa", on("14"), "Cafe", "Food: Other", -650);
    add("Checking", on("15"), "Barber", "Personal: Other", -3000);
    add("Checking", on("18"), "ATM", "Personal: Fees", -300, "Split (1/2) fee");
    move("Checking", "Cash", on("18"), 10000, "Split (2/2) ");
    move("Checking", "Visa", on("25"), 30000 + month * 500);
    if (month % 3 === 0) {
      add("Savings", on("26"), "Interest", ready, 1234);
      add("Visa", on("20"), "Grocer", "Food: Groceries", 900, "refund");
    }
  }
  if (adjustment) add("Checking", "2025-06-30", "Reconciliation Balance Adjustment", ready, -1234);
  const money = (cents: number) => "$" + (cents / 100).toFixed(2).replace(/\B(?=(\d{3})+\.)/g, ",");
  const line = (fields: string[]) => fields.map(f => `"${f}"`).join(",") + "\r\n";
  const status = (date: string) => date < "2025-11-01" ? "Reconciled" : date < "2025-12-20" ? "Cleared" : "Uncleared";
  const file = "\ufeff" + line(["Account", "Flag", "Date", "Payee", "Category Group/Category", "Category Group", "Category", "Memo", "Outflow", "Inflow", "Cleared"]) +
    rows.toSorted((a, b) => b[1].localeCompare(a[1])).map(([account, date, payee, group, category, memo, cents]) =>
      line([account, "", date.replace(/(\d+)-(\d+)-(\d+)/, "$2/$3/$1"), payee, group && `${group}: ${category}`, group, category, memo,
        money(Math.max(-cents, 0)), money(Math.max(cents, 0)), status(date)])).join("");
  const kinds: Record<string, AccountKind> = { Checking: "checking", Savings: "savings", Visa: "credit_card", Cash: "cash" };
  const sum = (wanted: (row: typeof rows[number]) => boolean) => rows.filter(wanted).reduce((total, r) => total + r[6], 0);
  return { file, accounts: Object.entries(kinds).map(([name, kind]) => ({ name, action: "new", kind })),
    csv: { currency: "USD", dateOrder: "MDY", grouping: ",", columns: { account: 0, date: 2, payee: 3, categoryGroup: 5, category: 6, note: 7, out: 8, in: 9, cleared: 10 } },
    balance: (account: string) => sum(r => r[0] === account),
    uncleared: (account: string) => sum(r => r[0] === account && status(r[1]) === "Uncleared"),
    /** What came in under Ready to Assign, starting balances included. */
    readyCents: sum(r => r[4] === "Ready to Assign"), spentCents: -sum(r => r[4] !== "Ready to Assign" && !r[2].startsWith("Transfer : ")) };
}
