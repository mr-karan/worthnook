import { planAndBills } from "../bills/summary.ts";
import type { Db } from "../db/index.ts";
import { householdToday, moneyFormat, readSettings, salaryDay } from "../ledger/settings.ts";
import { monthContaining } from "../month.ts";
import { shortAccounts } from "../reports/outlook.ts";

/** `id` names the problem, not its amount, so a problem that grows is still the same alert. */
export interface Alert { id: string; text: string }

/** Everything that needs the household's attention now, most urgent first. */
export function currentAlerts(db: Db): Alert[] {
  const today = householdToday(db);
  const month = monthContaining(today, salaryDay(db));
  const money = moneyFormat(readSettings(db));
  const day = (ymd: string) => ymd === today ? "today" : "on " + new Date(ymd + "T00:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
  const { budget, bills } = planAndBills(db, month, today);
  const alerts: Alert[] = [];

  for (const { bill, dueDate, amountCents } of bills.dueSoon.filter(row => row.status === "overdue")) {
    alerts.push({ id: `overdue:${bill.id}:${dueDate}`, text: `${bill.name}, ${money(amountCents)}, was due ${day(dueDate)}.` });
  }
  for (const { accountId, name, date, shortCents, cause } of shortAccounts(db, today)) {
    alerts.push({ id: `low:${accountId}:${date ?? "now"}`, text: date === null ? `${name} is ${money(shortCents)} below zero.`
      : `${name} will be ${money(shortCents)} short ${day(date)}, for ${cause}.` });
  }
  for (const { id, title, dueDate, amountCents, shortCents } of bills.reminders.filter(row => row.remindDate <= today)) {
    alerts.push({ id, text: `${title}, ${money(amountCents)}, is due ${day(dueDate)}.${shortCents ? ` Its envelope is ${money(shortCents)} short.` : ""}` });
  }
  if (budget.readyToAssign < 0) {
    alerts.push({ id: `overassigned:${month}`, text: `You have assigned ${money(-budget.readyToAssign)} more than you have.` });
  }
  const overspent = budget.groups.flatMap(group => group.categories).filter(row => row.availableCents < 0);
  const canCover = overspent.reduce((sum, row) => sum + row.availableCents, budget.readyToAssign) >= 0;
  for (const row of overspent) {
    alerts.push({ id: `overspent:${row.categoryId}:${month}`, text: canCover ? `${row.categoryName} needs ${money(-row.availableCents)} from Ready to Assign.`
      : `${row.categoryName} is overspent by ${money(-row.availableCents)}.` });
  }
  return alerts;
}
