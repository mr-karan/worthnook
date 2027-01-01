import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { send, testApp } from "../test_support.ts";
import type { Reminder } from "./reminders.ts";

// A Saturday.
beforeEach(() => { vi.useFakeTimers({ now: new Date("2026-12-26T06:00:00Z"), toFake: ["Date"] }); });
afterEach(() => { vi.useRealTimers(); });

async function ledger() {
  const { app } = testApp();
  const post = async (path: string, body: unknown) => {
    const response = await send(app, "POST", "/api/v1/" + path, body);
    expect(response.status, JSON.stringify(response.body)).toBeLessThan(300);
    return response.body;
  };
  const reminders = async () => (await send(app, "GET", "/api/v1/reminders")).body.reminders
    .map(({ date, time, title, text }: Reminder) => `${date} ${time} ${title} | ${text}`);
  const accountId = (await post("accounts", { name: "HDFC", kind: "checking", openingBalanceCents: 10_000_00 })).account.id;
  const groupId = (await post("category-groups", { name: "Needs" })).group.id;
  const categoryId = (await post("categories", { name: "Rent", groupId })).category.id;
  return { post, reminders, accountId, categoryId };
}

const JANUARY = "2027-01-01 09:00 January starts today | See how last month went, then give this month’s money a job.";

test("an empty ledger is reminded only of the new month", async () => {
  expect(await (await ledger()).reminders()).toEqual([JANUARY]);
});

test("a bill is announced, due, and asked about if nobody paid it", async () => {
  const { post, reminders, accountId, categoryId } = await ledger();
  const { bill } = await post("bills", { accountId, categoryId, cadence: "monthly", remindDaysBefore: 2, name: "Rent", amountCents: -8_000_00, nextDueDate: "2026-12-29" });
  expect(await reminders()).toEqual([
    "2026-12-27 09:00 Rent is due on Tue 29 Dec | ₹8,000. Rent is ₹8,000 short.",
    "2026-12-29 09:00 Rent is due today | ₹8,000. Rent is ₹8,000 short.",
    "2026-12-30 09:00 Did you pay Rent? | ₹8,000 was due yesterday. Mark it as paid so your budget stays right.",
    JANUARY,
  ]);
  await post(`bills/${bill.id}/mark-paid`, { dueDate: "2026-12-29", id: "3c1d6f6c-9a43-4c56-8a53-0b6f4f7cf0aa", date: "2026-12-26" });
  expect((await reminders()).filter((line: string) => /Rent (is due|\?)/.test(line) && line < "2027-01-20")).toEqual([]);
});

test("a bill due next month is not called short before that month has its money", async () => {
  const { post, reminders, accountId, categoryId } = await ledger();
  await post("bills", { accountId, categoryId, cadence: "yearly", remindDaysBefore: 1, name: "Rent", amountCents: -8_000_00, nextDueDate: "2027-01-03" });
  expect(await reminders()).toContain("2027-01-03 09:00 Rent is due today | ₹8,000.");
});

test("a bill that pays itself is mentioned once before and checked after", async () => {
  const { post, reminders, accountId, categoryId } = await ledger();
  await post("budget/assign", { month: "2026-12", categoryId, assignedCents: 1_000_00 });
  await post("bills", { accountId, categoryId, cadence: "yearly", remindDaysBefore: 1, autopay: true, name: "Netflix", amountCents: -649_00, nextDueDate: "2026-12-28" });
  expect(await reminders()).toEqual([
    "2026-12-27 09:00 Netflix is paid automatically tomorrow | ₹649.",
    "2026-12-29 09:00 Did Netflix go through? | ₹649 was due yesterday. Mark it as paid so your budget stays right.",
    JANUARY,
  ]);
});

test("an account that will run short is warned about two days ahead", async () => {
  const { post, reminders, accountId } = await ledger();
  await post("bills", { accountId, categoryId: null, cadence: "yearly", remindDaysBefore: 0, name: "School", amountCents: -12_000_00, nextDueDate: "2027-01-04" });
  expect(await reminders()).toContain("2027-01-02 09:00 HDFC will run short on Mon 4 Jan | It needs ₹2,000 more for School.");
});

test("Sunday gathers what the week left undone", async () => {
  const { post, reminders, accountId, categoryId } = await ledger();
  await post("transactions", { accountId, amountCents: -200_00, date: "2026-12-26", payeeName: "Kirana" });
  await post("transactions", { accountId, categoryId, amountCents: -300_00, date: "2026-12-26", payeeName: "Landlord" });
  expect((await reminders())[0]).toBe("2026-12-27 10:30 Two minutes for your budget | 1 expense has no category. Rent is over by ₹300.");
});
