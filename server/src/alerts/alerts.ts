import { planAndBills } from "../bills/summary.ts";
import type { Db } from "../db/index.ts";
import { householdToday, readSettings, salaryDay } from "../ledger/settings.ts";
import { monthContaining } from "../month.ts";
import { cashFlow } from "../repos/cash_flow.ts";
import { addDays } from "../time.ts";

/** `id` names the problem, not its amount, so a problem that grows is still the same alert. */
export interface Alert { id: string; text: string }

const LOOK_AHEAD_DAYS = 14;

/** Everything that needs the household's attention now, most urgent first. */
export function currentAlerts(db: Db): Alert[] {
  const today = householdToday(db);
  const month = monthContaining(today, salaryDay(db));
  const { currencyCode, minorDigits } = readSettings(db);
  const format = new Intl.NumberFormat(currencyCode === "INR" ? "en-IN" : "en", { style: "currency", currency: currencyCode, trailingZeroDisplay: "stripIfInteger" });
  const money = (cents: number) => format.format(cents / 10 ** minorDigits);
  const day = (ymd: string) => ymd === today ? "today" : "on " + new Date(ymd + "T00:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
  const { budget, bills } = planAndBills(db, month, today);
  const alerts: Alert[] = [];

  for (const { bill, dueDate, amountCents } of bills.dueSoon.filter(row => row.status === "overdue")) {
    alerts.push({ id: `overdue:${bill.id}:${dueDate}`, text: `${bill.name}, ${money(amountCents)}, was due ${day(dueDate)}.` });
  }
  const flow = cashFlow(db, today, addDays(today, LOOK_AHEAD_DAYS));
  for (const account of flow.accounts) {
    if (account.kind === "credit_card") continue;
    if (account.balanceCents < 0) {
      alerts.push({ id: `low:${account.id}:now`, text: `${account.name} is ${money(-account.balanceCents)} below zero.` });
      continue;
    }
    const short = flow.events.find(event => event.accountId === account.id && event.projectedBalanceCents < 0);
    if (short) alerts.push({ id: `low:${account.id}:${short.date}`, text: `${account.name} will be ${money(-short.projectedBalanceCents)} short ${day(short.date < today ? today : short.date)}, for ${short.name}.` });
  }
  for (const { id, title, dueDate, amountCents, shortCents } of bills.reminders.filter(row => row.remindDate <= today)) {
    alerts.push({ id, text: `${title}, ${money(amountCents)}, is due ${day(dueDate)}.${shortCents ? ` Its envelope is ${money(shortCents)} short.` : ""}` });
  }
  if (budget.readyToAssign < 0) {
    alerts.push({ id: `overassigned:${month}`, text: `You have assigned ${money(-budget.readyToAssign)} more than you have.` });
  }
  for (const row of budget.groups.flatMap(group => group.categories)) {
    if (row.availableCents < 0) alerts.push({ id: `overspent:${row.categoryId}:${month}`, text: `${row.categoryName} is overspent by ${money(-row.availableCents)}.` });
  }
  return alerts;
}
