import { and, count, gte, lte } from "drizzle-orm";

import { type BillReminder, planAndBills } from "../bills/summary.ts";
import { listBills } from "../bills/bills.ts";
import type { Db } from "../db/index.ts";
import { transactions } from "../db/schema.ts";
import { householdToday, moneyFormat, readSettings, salaryDay } from "../ledger/settings.ts";
import { monthContaining, monthWindow } from "../month.ts";
import { shortAccounts } from "../reports/outlook.ts";
import { addDays, addMonths } from "../time.ts";
import { uncategorisedPredicate } from "../transactions/search.ts";

/** Something a phone should say at a time on a day, in the phone's own time zone, if nothing changes before then. */
export interface Reminder {
  /** The same for the same thing, so a newer list replaces an older one. */
  id: string;
  date: string;
  time: string;
  title: string;
  text: string;
  /** The screen that deals with it. */
  page: "overview" | "plan" | "activity" | "bills";
}

const MORNING = "09:00";
/** People have time to tidy up on a Sunday. */
const SUNDAY = "10:30";
const WARN_DAYS_BEFORE = 2;

const weekday = (ymd: string) => new Date(ymd + "T00:00:00Z").getUTCDay();
const names = (list: string[]) => list.length < 3 ? list.join(" and ") : `${list[0]} and ${list.length - 1} more`;

/**
 * What a person would otherwise forget, for the next 30 days: bills, card payments, an account about to run short, the
 * week's loose ends and a new month. Alerts say what is wrong now. These are written ahead, so a phone can show them
 * without asking the server again.
 */
export function upcomingReminders(db: Db): Reminder[] {
  const today = householdToday(db), startDay = salaryDay(db);
  const month = monthContaining(today, startDay);
  const money = moneyFormat(readSettings(db));
  const { budget, bills } = planAndBills(db, month, today);
  const autopay = new Set(listBills(db).filter(bill => bill.autopay).map(bill => bill.id));
  const on = (ymd: string) => "on " + new Date(ymd + "T00:00:00Z").toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).replace(",", "");
  const from = (day: string, ymd: string) => ymd === day ? "today" : ymd === addDays(day, 1) ? "tomorrow" : on(ymd);
  const reminders: Reminder[] = [];
  const { endDate } = monthWindow(month, startDay);

  const about = (row: BillReminder) => {
    const paysItself = autopay.has(row.sourceId);
    // Next month's money has no job yet, so a bill due then is not short.
    const shortCents = row.dueDate <= endDate ? row.shortCents : 0;
    const short = shortCents ? ` ${row.categoryName ?? "Its category"} is ${money(shortCents)} short.` : "";
    const due = (day: string) => ({
      date: day, time: MORNING, page: "bills" as const,
      title: paysItself ? `${row.title} is paid automatically ${from(day, row.dueDate)}` : `${row.title} is due ${from(day, row.dueDate)}`,
      text: `${money(row.amountCents)}.${short}`,
    });
    if (row.remindDate < row.dueDate) reminders.push({ id: `${row.id}:before`, ...due(row.remindDate) });
    // An autopay needs no second look unless the money is missing.
    if (!paysItself || shortCents) reminders.push({ id: `${row.id}:day`, ...due(row.dueDate) });
    if (row.kind === "bill") {
      reminders.push({
        id: `${row.id}:after`, date: addDays(row.dueDate, 1), time: MORNING, page: "bills",
        title: paysItself ? `Did ${row.title} go through?` : `Did you pay ${row.title}?`,
        text: `${money(row.amountCents)} was due yesterday. Mark it as paid so your budget stays right.`,
      });
    }
  };
  bills.reminders.forEach(about);

  for (const { accountId, name, date, shortCents, cause } of shortAccounts(db, today)) {
    const warn = date === null ? today : addDays(date, -WARN_DAYS_BEFORE);
    const day = warn <= today ? addDays(today, 1) : warn;
    if (date !== null && date < day) continue;
    reminders.push({
      id: `low:${accountId}`, date: day, time: MORNING, page: "overview",
      title: date === null ? `${name} is below zero` : `${name} will run short ${from(day, date)}`,
      text: date === null ? `It is short by ${money(shortCents)}.` : `It needs ${money(shortCents)} more for ${cause}.`,
    });
  }

  const weekAgo = addDays(today, -6);
  const unfiled = db.select({ count: count() }).from(transactions)
    .where(and(gte(transactions.date, weekAgo), lte(transactions.date, today), uncategorisedPredicate())).get()!.count;
  const overspent = budget.groups.flatMap(group => group.categories).filter(row => row.availableCents < 0);
  const loose = [
    ...unfiled ? [`${unfiled} ${unfiled === 1 ? "expense has" : "expenses have"} no category.`] : [],
    ...overspent.length ? [`${names(overspent.map(row => row.categoryName))} ${overspent.length === 1 ? "is" : "are"} over by ${money(-overspent.reduce((sum, row) => sum + row.availableCents, 0))}.`] : [],
  ];
  const sunday = addDays(today, (7 - weekday(today)) % 7);
  // A new month starts every category afresh, and has its own reminder.
  if (loose.length && sunday <= endDate) {
    reminders.push({ id: `week:${sunday}`, date: sunday, time: SUNDAY, page: unfiled ? "activity" : "plan", title: "Two minutes for your budget", text: loose.join(" ") });
  }

  const next = addMonths(month, 1);
  const monthName = new Date(next + "-01T00:00:00Z").toLocaleDateString("en-GB", { month: "long", timeZone: "UTC" });
  reminders.push({ id: `month:${next}`, date: addDays(endDate, 1), time: MORNING, page: "plan", title: `${monthName} starts today`, text: "See how last month went, then give this month’s money a job." });

  return reminders.filter(reminder => reminder.date >= today)
    .sort((a, b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time) || a.id.localeCompare(b.id));
}
